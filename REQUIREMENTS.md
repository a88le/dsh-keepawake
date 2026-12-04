# DSH「锁屏后运行方式」插件 — 产品需求文档（PRD）

| 项 | 值 |
|---|---|
| 文档版本 | v1.0 |
| 编写日期 | 2026-12-03 |
| 目标平台 | DeepSeek Harness 0.2.2-rc.5（Desktop / web profile） |
| 适用系统 | Windows 11 优先；macOS、Linux 作为后续里程碑 |
| 文档性质 | 供实现方使用的详细文字需求；不含代码 |

---

## 0. 一句话目标

做一个 DSH 插件，在 DSH 的设置里提供类似 WorkBuddy 的「锁屏后的运行方式」开关（关闭 / 熄屏后保持唤醒 / 保持屏幕常亮），使 Windows 11 锁屏或熄屏后，DSH 进程与后台 Agent / 定时任务 / 远程访问保持运行，不因系统睡眠而中断。

---

## 1. 背景与问题定义

### 1.1 现状

- DSH 的定时任务（Schedule）由宿主定时器驱动，任务本身是**持久化**的，且有追赶策略（"只追赶最新一次"、"停机后合并错过的间隔，而非逐次重放"）。因此睡过去**不会丢任务，但睡着的时段不会实时执行**。
- DSH 0.2.2-rc.5 **没有**任何内置的电源管理 / 保持唤醒设置。已在安装目录中确认无 `powerSaveBlocker`、`SetThreadExecutionState`、`caffeinate` 等相关实现或配置项。
- 用户目前只能手动改 Windows 电源计划、网卡省电选项，或把 `dsh web` 注册为服务，门槛高且易遗漏。

### 1.2 根因

锁屏本身**不会**终止进程；真正导致任务停止的是：

1. 系统进入睡眠 / 休眠（含 Windows 11 的"现代待机 Modern Standby"），CPU 冻结、进程挂起；
2. 网卡被省电策略关闭，导致 web 服务不可达、远程连接断开；
3. DSH 进程被结束（注销、崩溃、更新重启）。

因此插件的核心职责只有一条：**阻止系统在非用户主动要求时进入睡眠，并在需要时维持网络可达**。它不需要、也不应该重做 DSH 已有的调度与追赶机制。

### 1.3 参考对象

WorkBuddy「允许锁屏运行」提供三档：关闭 / 熄屏后保持唤醒 / 保持屏幕常亮，并强调"锁屏 ≠ 系统休眠"。本插件以同样的用户心智为原型，但实现在 DSH 插件体系内。

---

## 2. 目标与非目标

### 2.1 目标（In Scope）

- G1 在 DSH 内提供清晰的三档运行方式设置，语义与 WorkBuddy 对齐。
- G2 Windows 11 上真实阻止系统睡眠，且两档行为可区分（熄屏 / 不熄屏）。
- G3 插件卸载、禁用、切换档位、DSH 退出时，正确释放电源请求，不残留系统状态。
- G4 提供状态面板：当前档位、电源请求是否生效、系统是否正在睡眠 / 刚唤醒、网络与 web 可达性、最近一次唤醒时间。
- G5 可选：网络保障（阻止网卡省电关闭）与"远程可达性自检"。
- G6 可选：自动模式——仅在有活跃 Agent 任务 / 后台 Job / 即将到期的定时任务时保持唤醒，空闲时释放。

### 2.2 非目标（Out of Scope）

- ❌ **不做手机 App / 云端中继远程中控**。WorkBuddy 的"手机远程操控"依赖服务端中继、设备绑定、消息推送与屏幕录制组件，单个 DSH 插件无法独立完成。本插件只保证"电脑不睡、网络在线、DSH web 在跑"，使已有的远程手段（RDP、内网穿透、DSH web 公网部署）可用。
- ❌ 不重做定时任务调度、持久化或追赶——直接用 DSH 的 `ctx.schedule` / `ctx.jobs`。
- ❌ 不修改全局电源计划作为默认手段（避免影响用户其他场景）；仅在用户显式选择且知情时提供。
- ❌ 不保证硬件级断电、强制休眠（如 `powercfg /hibernate` 被组策略锁定）下仍能运行。
- ❌ 不在插件内实现用户身份认证、跨设备配对。

---

## 3. 关键概念（用于 UI 文案与说明）

| 概念 | 含义 | 对任务的影响 |
|---|---|---|
| 锁屏 | 锁定会话、要求重新认证 | 无影响，进程继续跑 |
| 熄屏 | 关闭显示器输出 | 无影响，进程继续跑 |
| 睡眠 / 休眠 | 整机挂起或写盘断电 | **任务停止**，唤醒后由 DSH 追赶补做 |
| 现代待机 S0 | 低功耗联网待机 | 看似"没睡"，但仍可能降频 / 断网，需额外网络策略 |

UI 必须明确提示："熄屏和系统休眠是两回事；本插件阻止的是后者。"

---

## 4. 用户故事

1. 作为用户，我在工位启动一个长任务后锁屏去开会，回来时任务已完成——无需手动改电源设置。
2. 作为用户，我希望锁屏后手机仍能通过已有的远程方式连到 DSH web，查看任务状态。
3. 作为用户，我希望关闭这个开关后，电脑恢复原本的睡眠策略，不长期耗电。
4. 作为用户，我希望在设置里一眼看到"电源保护当前是否生效"，而不是盲猜。
5. 作为笔记本用户，我希望插电和用电池时可以有不同档位。
6. 作为用户，任务跑完后我希望系统能自动恢复睡眠，而不是一直亮着。

---

## 5. 功能需求

### FR-1 三档运行方式（核心）

在 DSH 设置中新增一项「锁屏后的运行方式」，单选：

| 档位 | 取值 | 系统行为 | 对应 Windows 机制 |
|---|---|---|---|
| 关闭 | `off`（默认） | 不申请任何电源请求，系统按原策略睡眠 | 不调用任何 API；释放既有请求 |
| 熄屏后保持唤醒 | `away`（推荐） | 允许显示器关闭，但阻止系统睡眠；后台任务与远程访问继续 | `SetThreadExecutionState(ES_CONTINUOUS \| ES_SYSTEM_REQUIRED)` |
| 保持屏幕常亮 | `awake` | 同时阻止系统睡眠与显示器关闭 | `SetThreadExecutionState(ES_CONTINUOUS \| ES_SYSTEM_REQUIRED \| ES_DISPLAY_REQUIRED)` |

要求：
- 档位可在运行中切换，**无需重启 DSH**，切换后立即生效。
- 从非 `off` 切到 `off` 时，必须显式释放之前的电源请求，恢复系统原策略。
- 档位通过插件 Config 持久化，DSH 重启后自动恢复上次档位（见 FR-6）。

### FR-2 电源请求的执行与管理（Windows）

- 采用 **进程级电源请求**（`SetThreadExecutionState`）而非直接改电源计划，理由：
  - 不污染用户的全局电源设置；
  - 进程退出/崩溃时由操作系统自动回收，不会永久留残留；
  - 能精确区分"只阻止系统睡眠"与"连屏幕也不关"。
- 实现建议（实现时确认可行性）：
  - 通过一个极小的 PowerShell 脚本或编译好的 helper 调用 Win32 `SetThreadExecutionState`；
  - 注意 DSH 的 PowerShell 执行可能运行在 ConstrainedLanguage 模式（该模式下 `Add-Type` 与 .NET 静态调用不可用）。因此**优先方案是随包携带一个已编译的轻量 helper**，或改用无需 `Add-Type` 的命令路径；实现阶段需实测确认。
  - 禁止使用需要管理员提权的命令作为常规路径（如 `powercfg /hibernate off`）；如确实需要，必须单独提示并由用户自行执行。
- 请求必须在插件 Host 侧（`apply()` 内）发起，并用 `ctx.effect` 管理生命周期，插件卸载 / HMR 重载时释放。
- 多次调用应幂等：重复申请不叠加，释放后仍可重新申请。

### FR-3 状态面板与可见性

- 在侧边栏增加一个「保持唤醒」入口（Client 半侧），展示：
  - 当前档位；
  - 电源请求是否**实际生效**（不是"配置写了"，而是 OS 调用返回成功）；
  - 系统是否刚从睡眠中唤醒、上次唤醒时间；
  - 网络可达性、DSH web 地址与端口是否监听；
  - 当前是否有活跃任务（Job / Agent / 即将到期的 Schedule）。
- 面板只读为主；档位切换复用 FR-6 的设置表单，不另造一套写入逻辑。
- 无任务、无异常时保持安静，不弹通知。

### FR-4 网络保障（可选，默认关闭）

- Windows：检测并提示用户关闭"允许计算机关闭此设备以节约电源"（无线与有线适配器）。
- 自动修复涉及系统设置，默认**只检测 + 给出操作指引**；若提供一键修复，必须明确告知影响范围并二次确认。
- 与 DSH web 的关系：插件可检测 web 是否只监听 `127.0.0.1`，若是则提示用户 DSH 的 `--public-url` / `--trusted-host` 配置入口（不擅自改动监听地址）。

### FR-5 自动模式（可选，里程碑二）

- 新增档位补充开关「仅在有任务时保持唤醒」（默认关）。
- 判定"有任务"的数据源：
  - `ctx.jobs` 中的活跃 Job；
  - `ctx.agents` 状态为 running 的 Agent；
  - `ctx.schedule` 中下一次触发在阈值内（如 5 分钟）的任务。
- 忙时申请电源请求，空闲后延迟释放（可配置宽限期，默认 5 分钟）。
- 该模式不得与手动档位冲突：手动 `awake` 优先于自动释放。

### FR-6 配置与设置 UI

- 使用 DSH 插件 Config schema（`@deepseek-ai/schemastery` 的 `z.object`）声明字段，支持 `.volatile()` 即时字段（切换档位无需重启插件）。
- 字段草案：

  | 字段 | 类型 | 默认 | 说明 |
  |---|---|---|---|
  | `mode` | `'off' \| 'away' \| 'awake'` | `'off'` | 运行方式档位 |
  | `autoWhileTasks` | boolean | `false` | 仅在有任务时保持唤醒（里程碑二） |
  | `idleGraceMinutes` | number | `5` | 自动模式空闲释放宽限期 |
  | `networkGuard` | boolean | `false` | 启用网卡省电检测与提示 |
  | `notifyOnWake` | boolean | `true` | 从睡眠唤醒后是否在面板提示 |

- 设置入口：通过 `ctx.configForms.whileServed` 注册到 `plugins.item`（插件自身设置卡片），或在插件详情页的 `plugins.detail.section` 贡献一个区块。实现时按 DSH 0.2.2 的 `adding-a-settings-card` 指南接入，读取 `form.state` / `form.mutate`。
- 配置写入走 DSH 的 ConfigEditor，不直接改写 profile 的 `cordis.patch.yml`。

### FR-7 生命周期与恢复

- DSH 启动：读取持久化配置 → 立即按档位申请电源请求 → 校验生效 → 写状态。
- DSH 正常退出 / 插件禁用 / HMR 重载：`ctx.effect` 清理函数释放电源请求。
- 系统唤醒事件：刷新状态面板的"上次唤醒时间"，可选提示。
- 申请失败（权限不足、命令不存在）：面板显示明确错误与原因，不静默降级为"已生效"。

---

## 6. 技术方案要点（供实现参考）

### 6.1 DSH 对接点（已核对 0.2.2-rc.5）

| 能力 | 接入方式 | 备注 |
|---|---|---|
| 执行命令 | `ctx.shell` / `ctx.subprocess`（Host 侧） | 具体签名读对应包 README 确认 |
| 配置 schema | `export const Config = z.object({...})`，支持 `.volatile()` | 见 `docs/cookbook/adding-a-settings-card.zh.md` |
| 设置 UI | `ctx.configForms.whileServed` + `plugins.item`，或 `plugins.detail.section` | 浏览器半侧由 `dsh.client` 加载 |
| 侧边栏 / 面板 | `ctx.slots.inject('sidebar.panellist')` + `ctx.slots.register`；`ctx.slots.inject('main')` | 参考已有 client 模块写法 |
| 生命周期 | `ctx.effect(...)` 返回清理函数 | 插件卸载 / HMR 自动释放 |
| 任务感知 | `ctx.jobs`、`ctx.agents`、`ctx.schedule` | 仅自动模式使用 |
| 本地化 | `locale/en.json`、`locale/zh.json` 的 `meta.title/description/detail` | 与上架要求一致 |
| bundle 结构 | `package.json`（`dsh.bundle.patch` + `dsh.client`）、`cordis.patch.yml`、`index.js`、`client.js` | 同现有插件规范 |

### 6.2 为什么不用 Electron 的 `powerSaveBlocker`

Desktop 中的 DSH CLI 以 `ELECTRON_RUN_AS_NODE=1` 运行，插件代码在 Node 侧而非 Electron 主进程，`require('electron').powerSaveBlocker` 通常不可用。故采用 OS 命令 / helper 路线，且该路线对 CLI、web、Desktop 三种宿主一致。

### 6.3 平台实现矩阵

| 平台 | 阻止系统睡眠 | 阻止熄屏 | 备注 |
|---|---|---|---|
| Windows | `SetThreadExecutionState(ES_SYSTEM_REQUIRED \| ES_CONTINUOUS)` | 追加 `ES_DISPLAY_REQUIRED` | 推荐 helper；避免 ConstrainedLanguage 限制 |
| macOS（后续） | `caffeinate -s` / `IOPMAssertion` | `caffeinate -d` 或 `pmset -a disablesleep 1` | 后者需 sudo |
| Linux（后续） | `systemd-inhibit --what=sleep ...` | DE 特定 gsettings | 依桌面环境而定 |

### 6.4 安全边界

- 插件只在用户显式开启时申请电源请求，不得默认开启。
- 所有 OS 命令用参数化 / 白名单方式构造，禁止拼接用户输入。
- 不读取、不上传凭据；不修改与保持唤醒无关的系统设置。
- 状态面板显示的是 OS 调用的真实结果，不做乐观展示。

---

## 7. 验收标准

1. 在 Windows 11 上选择「熄屏后保持唤醒」，锁屏并等待超过原睡眠超时时间，DSH 进程仍在运行，后台 Job 与定时任务按点执行；显示器可正常熄灭。
2. 选择「保持屏幕常亮」时，显示器在空闲超时后仍不熄灭。
3. 切换为「关闭」后，系统恢复原睡眠策略（在合理时间内进入睡眠）。
4. 禁用 / 卸载插件、退出 DSH 后，无残留电源请求（系统可正常睡眠）。
5. 插件配置在 DSH 重启后保持。
6. 状态面板的"电源请求生效"状态与 OS 实际状态一致；失败时显示原因。
7. 申请电源请求失败（如命令被安全策略拦截）时，插件稳定运行且不误报成功。
8. 无任务时插件不产生持续 CPU / 网络开销（心跳间隔 ≥ 30 秒）。
9. 中英文界面文案完整，档位语义清晰，不出现模板残留文案。
10. 若上架市场，满足既有清单：非空 `dsh.bundle.patch`、`cordis.patch.yml`、双语 locale、图标、详情页、README、MIT LICENSE、`engines.dsh`。

---

## 8. 已知限制（必须写在插件描述里）

- 只能阻止系统发起的空闲睡眠，无法阻止用户主动睡眠、断电、强制休眠或组策略锁定。
- Windows 现代待机（S0）下，若系统自行断网，需配合 FR-4 的网络保障。
- 不提供WorkBuddy 式的手机 App 中控 / 云端中继 / 屏幕录制；远程能力取决于用户已有的远程手段。
- 硬件休眠期间任务不会实时执行，唤醒后由 DSH 的 Schedule 追赶机制补做。

---

## 9. 里程碑建议

- **M1（核心）**：FR-1、FR-2、FR-6、FR-7、FR-3 的最小状态面板；Windows 单平台；完成验收 1–9。
- **M2（增强）**：FR-4 网络保障、FR-5 自动模式、唤醒事件提示。
- **M3（跨平台与上架）**：macOS / Linux 支持、双语详情页与图标、按市场要求提交 catalog PR。

---

## 10. 与已有插件的关系

本插件与工作目录中的 `minimax-checkin` 插件相互独立：签到插件依赖"进程持续运行"这一前提，本插件提供该前提。两者可在设置中各自独立启用，不必互相依赖。
