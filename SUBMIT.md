# 上架 dsh 插件市场 · 操作清单

本目录已按 [awesome-dsh-plugin 收录规则](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md) 准备好，可以直接推送。

**市场唯一入口是给 `awesome-dsh-plugin` 提一个 PR，新增一个 YAML 文件。** 没有上传接口，也没有提交表单；合并后 dshmarket 与网站通常一天内自动刷新。

## 1. 已完成（本目录内）

| 项目 | 状态 | 位置 |
|---|---|---|
| `dsh.bundle.patch` 声明 | ✅ | `package.json` → `dsh.bundle` |
| 可安装的 patch | ✅ | `cordis.patch.yml` |
| 中英文展示信息 | ✅ | `locale/en.json`、`locale/zh.json` |
| 详情页 + 配图 | ✅ | `docs/DETAIL*.md`、`docs/preview*.svg` |
| 市场卡片图标（位图） | ✅ | `icon-180.png`（180×180，由 `icon.svg` 同一套几何生成） |
| MIT 许可证 | ✅ | `LICENSE` |
| 中英文 README | ✅ | `README.md`、`README.zh.md` |
| 市场条目 | ✅ | `catalog-entry.yml`（category `usage`） |
| 仓库 / 主页 / issue 地址 | ✅ | `package.json`（`a88le/dsh-keepawake`） |
| npm 包文件白名单 | ✅ | `package.json` → `files` |
| 兼容性声明 | ✅ | `engines.dsh`: `>=0.2.0 <0.3.0` |
| 自检脚本 | ✅ | `test/`（15 项，全部通过） |
| 无硬编码凭据 | ✅ | 不读取任何凭据，不访问网络 |

已核对：`dsh-keepawake` 在 npm 上**未被占用**；`@deepseek-ai/schemastery`（唯一依赖）已发布，能正常解析。

## 2. 外部操作（需要你本人完成）

> 本机没有 `git` / `gh` / `npm`，且 npm registry 从这台机器连不通，所以下面这些我做不了。按顺序执行即可。

### 2.1 建仓库并推送

```bash
cd dsh-keepawake
git init -b main
git add -A
git commit -m "feat: keep-awake plugin for DeepSeek Harness"
git remote add origin https://github.com/a88le/dsh-keepawake.git
git push -u origin main
```

仓库必须是 **public**，并且**创建满 1 天**（CI 会自动检查，从建库那一刻开始算，所以今天就建）。

### 2.2 加 topic

仓库页 → About 齿轮 → Topics 添加 **`dsh-plugin`**（建议再加 `deepseek-harness`、`dsh`、`keep-awake`、`windows`）。

这一项是硬性要求，CI 会看；同时很多第三方市场靠 topic 自动收录。

再补一句仓库简介（description），直接从 `package.json` 的 `description` 复制即可。

### 2.3 发 npm

```bash
npm login
npm pack --dry-run      # 核对清单：应包含 index.js / client.js / helper.ps1 / icon-180.png / docs / locale
npm publish --access public
```

发布后确认：

```bash
npm view dsh-keepawake dsh.bundle
```

应当能看到 `{ patch: './cordis.patch.yml' }`。

> ⚠️ 发布前先确认 `dsh-keepawake` 仍未被占用。如果你在发布前的这段时间里这个名字被别人注册了，改包名（例如 `dsh-lock-awake`）并同步改 `package.json`、两个 README 的安装命令、`catalog-entry.yml`。

### 2.4 提 catalog PR

1. Fork [awesome-dsh-plugin/awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)，把 fork 的 `main` 与上游同步（否则 PR 会带上成百上千个无关 commit）。
2. 只新增一个文件：`data/plugins/a88le__dsh-keepawake.yml`，内容就是本目录的 `catalog-entry.yml`。
3. 一个 PR 最多 3 条；**只加自己那一条**，不要动别人的条目、不要手改两个 README（它们由脚本生成）。
4. CI 通过后维护者会读源码与描述再合并。

### 2.5 可选：Release 附带 tgz

打 `v0.1.0` tag，在 GitHub Release 附上 `npm pack` 产出的 tgz，然后给 catalog 条目加一行：

```yaml
tarball: https://github.com/a88le/dsh-keepawake/releases/download/v0.1.0/dsh-keepawake-0.1.0.tgz
```

对无法访问 npm 的用户有用。

## 3. 不要做的事

- 不要向 [dsh-market/dsh-market](https://github.com/dsh-market/dsh-market) 提插件条目 PR，它的 README 明确拒绝。
- 不要把 `icon-180.png` 换成 SVG：catalog 的 `icon` 只接受 GitHub 托管的位图。
- 不要手改 awesome-dsh-plugin 两个 README 或加注释（都是生成的）。
- 不要在描述里写营销词；只讲功能，并与代码一致（这是维护者的拒绝理由之一）。

## 4. 收录后怎么验证

- 网站：<https://awesome-dsh-plugin.com/>（分类 usage）、<https://dshmarket.com/>
- DSH 内：**插件 → 发现 → 索引源** 添加 `https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json`
- 直接安装自测：`dsh plugin add dsh-keepawake`

## 5. 发新版本的顺序

1. 改 `package.json` 的 `version`。
2. `npm publish`。
3. `git tag vX.Y.Z && git push --tags`。
4. catalog 条目通常不用动（它指向仓库而不是版本）；除非要更新 `icon` 或描述。
