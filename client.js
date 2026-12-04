/**
 * 浏览器侧：侧边栏「保持唤醒」入口 + 全页状态面板。
 *
 * 档位切换走 Host 的 loopback 路由（`/plugins/dsh-keepawake/*`），由 Host 落到
 * Win32 电源请求，并把真实结果回显到这里；页面不做乐观展示。
 */

window.__ModuleLoader__.load({
  id: 'dsh-keepawake',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const ROUTE = '/plugins/dsh-keepawake'
    const PANEL_ID = 'dsh-keepawake'
    const NS = 'dsh-keepawake'
    const { useState, useEffect, useCallback, useRef } = React

    const POLL_MS = 20_000

    // ------------------------------------------------------------ 文案

    const zh = {
      'nav.panel': '保持唤醒',
      'page.title': '锁屏后的运行方式',
      'page.desc': '熄屏和系统休眠是两回事：锁屏与熄屏都不会打断 DSH，真正让任务停下来的是系统睡眠。这里阻止的是后者。',
      'page.mode': '运行方式',
      'page.state': '当前状态',
      'page.back': '返回对话',
      'page.refresh': '刷新',
      'page.refreshing': '刷新中…',
      'page.loading': '正在读取电源状态…',
      'page.loadFailed': '读取失败',
      'page.retry': '重试',
      'page.applyFailed': '切换失败',

      'mode.off': '关闭',
      'mode.off.desc': '不申请电源请求，系统按原有策略睡眠。',
      'mode.away': '熄屏后保持唤醒',
      'mode.away.desc': '允许显示器关闭，但阻止系统睡眠；后台任务与远程访问继续。',
      'mode.awake': '保持屏幕常亮',
      'mode.awake.desc': '同时阻止系统睡眠与显示器关闭。',
      'mode.recommended': '推荐',

      'state.effective': '电源请求已生效',
      'state.inactive': '未申请电源请求（当前为关闭）',
      'state.pending': '正在申请…',
      'state.failed': '申请失败',
      'state.helper': '电源助手',
      'state.helperNone': '未运行',
      'state.result': 'OS 返回值',
      'state.diagnostics': '诊断信息',
      'state.diagnosticsHint': '给排查用的原始读数，平时不用看。',
      'state.lastWake': '最近一次唤醒',
      'state.never': '本次运行期间没有检测到睡眠',
      'state.sleeps': '检测到 {n} 次睡眠',
      'state.web': 'Web 地址',
      'state.loopbackOnly': '只监听本机回环，远程设备需要 DSH 的 --public-url / --trusted-host 配置才能访问。',
      'state.busy': '任务状态',
      'state.busyAgents': '{n} 个 Agent 在跑',
      'state.busyJobs': '{n} 个后台任务在跑',
      'state.busySchedule': '定时任务 {n} 分钟后到期',
      'state.busyNo': '空闲',
      'state.nextSchedule': '下一个定时任务',
      'state.autoMode': '仅在有任务时保持唤醒',
      'state.autoModeOn': '已开启：空闲 {n} 分钟后释放',
      'state.autoModeOff': '未开启',
      'state.autoModeHint': '在插件的 config 里打开 autoWhileTasks 即可：有 Agent 任务、后台任务或 5 分钟内到期的定时任务时才保持唤醒，空闲后延迟释放。',
      'state.autoHolding': '自动模式正在代为保持唤醒（手动档位仍是“关闭”）。',

      'action.applyHint': '切换后立即生效，无需保存。',
      'action.applying': '正在申请电源请求…',
      'action.retry': '重新申请',
      'action.back': '返回对话',

      'error.unsupported-platform': '当前系统还没有实现电源请求的调用路径，插件只在 Windows 上生效。',
      'error.powershell-missing': '找不到 powershell.exe，无法申请电源请求。',
      'error.helper-spawn-failed': '电源助手启动失败。',
      'error.helper-exited': '电源助手启动后立刻退出。',
      'error.helper-rejected': '系统拒绝了这次电源请求。',
      'error.helper-timeout': '电源助手没有在规定时间内确认请求。',
      'error.helper-unresponsive': '电源助手失去响应，正在重新申请。',
      'error.helper-restart-exhausted': '电源助手连续异常退出，已停止自动重试。',
      'error.save-failed': '档位没有保存成功。',
      'error.unavailable': '插件配置暂时不可用。',
      'error.unknown': '出现了未预期的错误。',

      'unit.daysHours': '{d} 天 {h} 小时',
      'unit.hoursMinutes': '{h} 小时 {m} 分',
      'unit.minutesSeconds': '{m} 分 {s} 秒',
      'unit.seconds': '{s} 秒',

      'hint.title': '注意',
      'hint.sleep': '只能阻止系统发起的空闲睡眠，无法阻止你主动睡眠、断电或强制休眠。',
      'hint.s0': 'Windows 现代待机（S0）下若系统自行断网，远程访问仍可能中断。',
      'hint.remote': '插件不提供手机 App 或云端中继；远程能力取决于你已有的远程手段。',
      'hint.wake': '硬件休眠期间任务不会实时执行，唤醒后由 DSH 的定时任务追赶机制补做。',
    }

    const en = {
      'nav.panel': 'Keep awake',
      'page.title': 'Running mode after lock screen',
      'page.desc': 'Screen off and system sleep are different things: locking and turning the display off do not interrupt DSH; system sleep does. This setting prevents the latter.',
      'page.mode': 'Running mode',
      'page.state': 'Current state',
      'page.back': 'Back to conversation',
      'page.refresh': 'Refresh',
      'page.refreshing': 'Refreshing…',
      'page.loading': 'Reading power state…',
      'page.loadFailed': 'Could not read the power state',
      'page.retry': 'Retry',
      'page.applyFailed': 'Could not switch',

      'mode.off': 'Off',
      'mode.off.desc': 'Request nothing; the system follows its normal sleep policy.',
      'mode.away': 'Stay awake with screen off',
      'mode.away.desc': 'Lets the display turn off but blocks system sleep; background tasks and remote access keep running.',
      'mode.awake': 'Keep the screen on',
      'mode.awake.desc': 'Blocks both system sleep and display power-off.',
      'mode.recommended': 'Recommended',

      'state.effective': 'Power request is in effect',
      'state.inactive': 'No power request (mode is off)',
      'state.pending': 'Applying…',
      'state.failed': 'Request failed',
      'state.helper': 'Power helper',
      'state.helperNone': 'Not running',
      'state.result': 'OS return value',
      'state.diagnostics': 'Diagnostics',
      'state.diagnosticsHint': 'Raw readings for troubleshooting; you normally never need these.',
      'state.lastWake': 'Most recent wake',
      'state.never': 'No sleep detected in this run',
      'state.sleeps': '{n} sleeps detected',
      'state.web': 'Web address',
      'state.loopbackOnly': 'Listening on loopback only; remote devices need DSH --public-url / --trusted-host to reach it.',
      'state.busy': 'Task activity',
      'state.busyAgents': '{n} agents running',
      'state.busyJobs': '{n} background jobs running',
      'state.busySchedule': 'Scheduled task due in {n} min',
      'state.busyNo': 'Idle',
      'state.nextSchedule': 'Next scheduled task',
      'state.autoMode': 'Stay awake only while tasks run',
      'state.autoModeOn': 'On: released {n} min after the last task',
      'state.autoModeOff': 'Off',
      'state.autoModeHint': 'Turn on autoWhileTasks in the plugin config: it holds the request only while agents or jobs run or a scheduled task is due within 5 minutes, and releases it after the idle grace period.',
      'state.autoHolding': 'Automatic mode is holding the request while the manual mode stays off.',

      'action.applyHint': 'Changes apply immediately; there is nothing to save.',
      'action.applying': 'Applying the power request…',
      'action.retry': 'Try again',
      'action.back': 'Back to conversation',

      'error.unsupported-platform': 'Power requests are not implemented for this system yet; the plugin only acts on Windows.',
      'error.powershell-missing': 'powershell.exe was not found, so no power request can be made.',
      'error.helper-spawn-failed': 'The power helper could not be started.',
      'error.helper-exited': 'The power helper exited right after starting.',
      'error.helper-rejected': 'The system refused this power request.',
      'error.helper-timeout': 'The power helper did not confirm the request in time.',
      'error.helper-unresponsive': 'The power helper stopped responding; re-applying the request.',
      'error.helper-restart-exhausted': 'The power helper kept failing; automatic retry has stopped.',
      'error.save-failed': 'The mode could not be saved.',
      'error.unavailable': 'The plugin configuration is not ready yet.',
      'error.unknown': 'Something unexpected happened.',

      'unit.daysHours': '{d}d {h}h',
      'unit.hoursMinutes': '{h}h {m}m',
      'unit.minutesSeconds': '{m}m {s}s',
      'unit.seconds': '{s}s',

      'hint.title': 'Notes',
      'hint.sleep': 'Only idle system sleep is blocked; manual sleep, power loss, and forced hibernation still apply.',
      'hint.s0': 'Under Windows Modern Standby (S0) the machine may still drop its network on its own.',
      'hint.remote': 'This plugin provides no phone app or cloud relay; remote access depends on means you already have.',
      'hint.wake': 'Tasks do not run while the machine hibernates; DSH catches up on the next wake.',
    }

    const message = (text, values) => {
      if (values === undefined) return text
      return text.replace(/\{(\w+)\}/gu, (match, key) => (key in values ? String(values[key]) : match))
    }

    // ------------------------------------------------------------ 样式

    const CSS = `
.kaw-page{box-sizing:border-box;height:100%;overflow-y:auto;padding:28px clamp(20px,4vw,48px) 48px;color:var(--dsw-alias-label-primary);font-family:inherit;background:var(--dsw-alias-bg-base)}
.kaw-inner{width:100%;max-width:860px;margin:0 auto;display:flex;flex-direction:column;gap:18px}
.kaw-head{display:flex;flex-direction:column;gap:6px}
.kaw-title{font-size:20px;font-weight:650;line-height:28px;margin:0}
.kaw-desc{font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);margin:0}
.kaw-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.kaw-spacer{flex:1 1 auto}
.kaw-btn{box-sizing:border-box;font:inherit;font-size:13px;line-height:20px;padding:5px 14px;min-height:32px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);cursor:pointer;display:inline-flex;align-items:center;gap:6px;transition:background-color .15s ease,border-color .15s ease}
.kaw-btn:hover:enabled{border-color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2)}
.kaw-btn:disabled{opacity:.55;cursor:default}
.kaw-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.kaw-btn-ghost{background:transparent;border-color:transparent;color:var(--dsw-alias-label-secondary);padding:4px 8px;min-height:26px;font-size:12px}
.kaw-btn-ghost:hover:enabled{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border-color:transparent}
.kaw-card{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:14px 16px;display:flex;flex-direction:column;gap:12px;min-width:0}
.kaw-section-title{font-size:12px;font-weight:650;color:var(--dsw-alias-label-secondary);margin:0;letter-spacing:.02em}
.kaw-modes{display:flex;flex-direction:column;gap:8px}
.kaw-mode{display:flex;align-items:flex-start;gap:10px;padding:11px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);cursor:pointer;transition:border-color .15s ease,background-color .15s ease}
.kaw-mode:hover{border-color:var(--dsw-alias-border-l2)}
.kaw-mode[data-checked="true"]{border-color:var(--dsw-alias-brand-primary);background:color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent)}
.kaw-mode[data-disabled="true"]{cursor:default;opacity:.6}
.kaw-mode input{box-sizing:border-box;appearance:none;width:16px;height:16px;margin:2px 0 0;border-radius:999px;border:1.5px solid var(--dsw-alias-border-l2);background:transparent;cursor:pointer;flex:none;transition:border-color .15s ease,background-color .15s ease}
.kaw-mode input:checked{border-color:var(--dsw-alias-brand-primary);background:radial-gradient(circle,var(--dsw-alias-brand-primary) 0 3.5px,transparent 4px)}
.kaw-mode input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.kaw-mode-body{display:flex;flex-direction:column;gap:3px;min-width:0}
.kaw-mode-name{font-size:13px;line-height:20px;font-weight:550;display:flex;align-items:center;gap:8px}
.kaw-mode-desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);margin:0}
.kaw-badge{display:inline-flex;align-items:center;font-size:11px;line-height:16px;padding:0 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);white-space:normal;font-weight:500}
.kaw-badge-ok{color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 45%, transparent)}
.kaw-badge-warn{color:var(--dsw-alias-state-warn-primary);border-color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent)}
.kaw-badge-brand{color:var(--dsw-alias-brand-primary);border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, transparent)}
.kaw-status{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.kaw-dot{width:8px;height:8px;border-radius:999px;flex:none;background:var(--dsw-alias-state-idle-primary)}
.kaw-dot-ok{background:var(--dsw-alias-state-success-primary)}
.kaw-dot-bad{background:var(--dsw-alias-state-error-primary)}
.kaw-dot-warn{background:var(--dsw-alias-state-warn-primary)}
.kaw-status-text{font-size:13px;font-weight:550}
.kaw-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px 18px}
.kaw-field{display:flex;flex-direction:column;gap:2px;min-width:0}
.kaw-field-label{font-size:11px;color:var(--dsw-alias-label-secondary)}
.kaw-field-value{font-size:12px;line-height:18px;overflow-wrap:anywhere}
.kaw-note{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);margin:0}
.kaw-error{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);margin:0;overflow-wrap:anywhere}
.kaw-toast{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:8px 14px;font-size:12px;line-height:18px;background:var(--dsw-alias-bg-layer-2);overflow-wrap:anywhere}
.kaw-toast-bad{border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent);color:var(--dsw-alias-state-error-primary)}
.kaw-toast-warn{border-color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent);color:var(--dsw-alias-state-warn-primary)}
.kaw-list{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:5px}
.kaw-list li{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.kaw-switch{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.kaw-switch-label{font-size:13px;line-height:20px}
.kaw-modes-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.kaw-details{border-top:1px solid var(--dsw-alias-border-l1);padding-top:10px;display:flex;flex-direction:column;gap:8px}
.kaw-summary{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:pointer;user-select:none}
.kaw-summary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;border-radius:4px}
@media (max-width:720px){.kaw-grid{grid-template-columns:minmax(0,1fr)}.kaw-switch{align-items:flex-start;flex-direction:column;gap:6px}}
`

    const styleDisposers = new WeakMap()
    function ensureStyles(ctx) {
      if (styleDisposers.has(ctx)) return
      styleDisposers.set(
        ctx,
        ctx.effect(() => {
          if (typeof document === 'undefined') return () => {}
          const element = document.createElement('style')
          element.dataset.plugin = 'dsh-keepawake'
          element.dataset.pluginCss = 'page'
          element.textContent = CSS
          document.head.append(element)
          return () => element.remove()
        }, 'dsh-keepawake: styles'),
      )
    }

    // ------------------------------------------------------------ 工具

    async function request(path, options = {}) {
      const init = { credentials: 'same-origin', ...options }
      if (init.body !== undefined && typeof init.body !== 'string') {
        init.headers = { 'content-type': 'application/json', ...(init.headers ?? {}) }
        init.body = JSON.stringify(init.body)
      }
      const response = await fetch(`${ROUTE}${path}`, init)
      const payload = await response.json().catch(() => undefined)
      if (!response.ok) {
        const reason = payload !== undefined && typeof payload.error === 'string' ? payload.error : `HTTP ${response.status}`
        throw new Error(reason)
      }
      return payload
    }

    function pad(value) {
      return String(value).padStart(2, '0')
    }

    function formatDateTime(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
      const date = new Date(ms)
      if (Number.isNaN(date.getTime())) return '—'
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }

    /** 时长按当前语言格式化；单位不能写死成英文，否则中文界面里会出现「2h 5m」。 */
    function formatDuration(t, seconds) {
      if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—'
      const total = Math.floor(seconds)
      const days = Math.floor(total / 86400)
      const hours = Math.floor((total % 86400) / 3600)
      const minutes = Math.floor((total % 3600) / 60)
      if (days > 0) return message(t('unit.daysHours'), { d: days, h: hours })
      if (hours > 0) return message(t('unit.hoursMinutes'), { h: hours, m: minutes })
      if (minutes > 0) return message(t('unit.minutesSeconds'), { m: minutes, s: total % 60 })
      return message(t('unit.seconds'), { s: total })
    }

    // ------------------------------------------------------------ 组件

    const MODE_ORDER = ['off', 'away', 'awake']

    function ModeRow({ t, mode, current, disabled, onSelect }) {
      const checked = mode === current
      return h(
        'label',
        {
          className: 'kaw-mode',
          'data-checked': checked ? 'true' : 'false',
          'data-disabled': disabled ? 'true' : 'false',
        },
        h('input', {
          type: 'radio',
          name: 'kaw-mode',
          value: mode,
          checked,
          disabled,
          onChange: () => onSelect(mode),
        }),
        h(
          'span',
          { className: 'kaw-mode-body' },
          h(
            'span',
            { className: 'kaw-mode-name' },
            t(`mode.${mode}`),
            mode === 'away' ? h('span', { className: 'kaw-badge kaw-badge-brand' }, t('mode.recommended')) : null,
          ),
          h('p', { className: 'kaw-mode-desc' }, t(`mode.${mode}.desc`)),
        ),
      )
    }

    /**
     * 把 Host 给的错误码翻成当前语言的文案。
     *
     * Host 侧只回代码，界面语言由浏览器决定；码不认识时退回一句通用说明，
     * 绝不把 Host 的原始中文塞进英文界面。
     */
    function errorText(t, code) {
      const key = `error.${code ?? 'unknown'}`
      const text = t(key)
      // 认不出的码（例如新版本 Host 带来的）退回通用说明，而不是把键名显示给用户。
      return text === key ? t('error.unknown') : text
    }

    function StatusSection({ t, doc, pending }) {
      const supported = doc.supported === true
      const applied = doc.applied === true
      const live = doc.desiredMode !== 'off'

      // 四种互不相同的状态，各自一句自己的话：关闭 / 正在申请 / 已生效 / 失败。
      let tone = 'idle'
      let text = t('state.inactive')
      if (!supported) {
        tone = 'idle'
        text = t('error.unsupported-platform')
      } else if (pending === true) {
        tone = 'warn'
        text = message(t('action.applying'), {})
      } else if (doc.errorCode !== null && doc.errorCode !== undefined) {
        tone = 'bad'
        text = t('state.failed')
      } else if (applied) {
        tone = 'ok'
        text = t('state.effective')
      } else if (live) {
        tone = 'warn'
        text = t('state.pending')
      }

      const busy = doc.busy ?? { active: false, reason: 'idle', runningAgents: 0, runningJobs: 0 }
      const busyText = (() => {
        if (busy.reason === 'agents') return message(t('state.busyAgents'), { n: busy.runningAgents ?? 0 })
        if (busy.reason === 'jobs') return message(t('state.busyJobs'), { n: busy.runningJobs ?? 0 })
        if (busy.reason === 'schedule' && typeof busy.nextScheduleAtMs === 'number') {
          const minutes = Math.max(1, Math.round((busy.nextScheduleAtMs - Date.now()) / 60_000))
          return message(t('state.busySchedule'), { n: minutes })
        }
        return t('state.busyNo')
      })()

      return h(
        'section',
        { className: 'kaw-card' },
        h('h2', { className: 'kaw-section-title' }, t('page.state')),
        h(
          'div',
          { className: 'kaw-status' },
          h('span', { className: `kaw-dot kaw-dot-${tone}` }),
          h('span', { className: 'kaw-status-text', role: 'status', 'aria-live': 'polite' }, text),
          applied ? h('span', { className: 'kaw-badge kaw-badge-ok' }, t(`mode.${doc.desiredMode}`)) : null,
          doc.sleepCount > 0 ? h('span', { className: 'kaw-badge kaw-badge-warn' }, message(t('state.sleeps'), { n: doc.sleepCount })) : null,
        ),
        // 失败原因只在「真的失败」时出现；不支持的平台不是失败，由下面的提示条说明。
        supported && doc.errorCode !== null && doc.errorCode !== undefined
          ? h('p', { className: 'kaw-error', role: 'alert' }, errorText(t, doc.errorCode))
          : null,
        supported ? null : h('p', { className: 'kaw-toast kaw-toast-warn' }, t('error.unsupported-platform')),
        doc.mode === 'off' && live
          ? h('p', { className: 'kaw-note' }, t('state.autoHolding'))
          : null,
        h(
          'div',
          { className: 'kaw-grid' },
          h(
            'div',
            { className: 'kaw-field' },
            h('span', { className: 'kaw-field-label' }, t('state.busy')),
            h('span', { className: 'kaw-field-value' }, busyText),
          ),
          h(
            'div',
            { className: 'kaw-field' },
            h('span', { className: 'kaw-field-label' }, t('state.lastWake')),
            h(
              'span',
              { className: 'kaw-field-value' },
              doc.lastWakeAtMs === null || doc.lastWakeAtMs === undefined ? t('state.never') : formatDateTime(doc.lastWakeAtMs),
            ),
          ),
          h(
            'div',
            { className: 'kaw-field' },
            h('span', { className: 'kaw-field-label' }, t('state.web')),
            h(
              'span',
              { className: 'kaw-field-value' },
              doc.web === null || doc.web === undefined || typeof doc.web.origin !== 'string' ? '—' : doc.web.origin,
            ),
          ),
          h(
            'div',
            { className: 'kaw-field' },
            h('span', { className: 'kaw-field-label' }, t('state.nextSchedule')),
            h(
              'span',
              { className: 'kaw-field-value' },
              busy.nextScheduleAtMs === null || busy.nextScheduleAtMs === undefined ? '—' : formatDateTime(busy.nextScheduleAtMs),
            ),
          ),
        ),
        doc.web !== null && doc.web !== undefined && doc.web.loopbackOnly === true
          ? h('p', { className: 'kaw-note' }, t('state.loopbackOnly'))
          : null,
        // 诊断读数折叠起来：它们是给排查用的，不该和用户真正关心的三项并排。
        h(
          'details',
          { className: 'kaw-details' },
          h('summary', { className: 'kaw-summary' }, t('state.diagnostics')),
          h('p', { className: 'kaw-note' }, t('state.diagnosticsHint')),
          h(
            'div',
            { className: 'kaw-grid' },
            h(
              'div',
              { className: 'kaw-field' },
              h('span', { className: 'kaw-field-label' }, t('state.helper')),
              h(
                'span',
                { className: 'kaw-field-value' },
                doc.helperPid === null || doc.helperPid === undefined
                  ? t('state.helperNone')
                  : `PID ${doc.helperPid} · ${formatDuration(t, doc.uptimeSeconds)}`,
              ),
            ),
            h(
              'div',
              { className: 'kaw-field' },
              h('span', { className: 'kaw-field-label' }, t('state.result')),
              h('span', { className: 'kaw-field-value' }, doc.osReturn === null || doc.osReturn === undefined ? '—' : String(doc.osReturn)),
            ),
          ),
        ),
      )
    }

    function Page(props) {
      const { t, onBack } = props
      const [doc, setDoc] = useState(null)
      const [error, setError] = useState(null)
      const [loading, setLoading] = useState(true)
      const [pending, setPending] = useState(null)
      const alive = useRef(true)

      const load = useCallback(
        async ({ quiet = false } = {}) => {
          if (!quiet) setLoading(true)
          try {
            const next = await request('/state')
            if (!alive.current) return
            setDoc(next)
            setError(null)
          } catch (failure) {
            if (!alive.current) return
            setError(failure instanceof Error ? failure.message : String(failure))
          } finally {
            if (alive.current) setLoading(false)
          }
        },
        [],
      )

      useEffect(() => {
        alive.current = true
        void load()
        const timer = setInterval(() => {
          void load({ quiet: true })
        }, POLL_MS)
        return () => {
          alive.current = false
          clearInterval(timer)
        }
      }, [load])

      const selectMode = useCallback(
        async (mode) => {
          // 已经选了同一个档位也照样发一次：上次可能失败了，用户重选就是「再试一次」，
          // 不能把点击吞掉（否则失败状态对普通用户是死路）。
          setPending(mode)
          try {
            const result = mode === doc?.mode
              ? await request('/retry', { method: 'POST' })
              : await request('/mode', { method: 'POST', body: { mode } })
            if (!alive.current) return
            if (result.document !== undefined) setDoc((previous) => ({ ...(previous ?? {}), ...result.document }))
            setError(null)
          } catch (failure) {
            if (!alive.current) return
            const reason = failure instanceof Error ? failure.message : String(failure)
            setError(`${t('page.applyFailed')}: ${reason}`)
          } finally {
            if (alive.current) setPending(null)
          }
        },
        [doc, t],
      )

      /** 强制重新申请一次（失败后的恢复入口，和「刷新」区分开）。 */
      const retry = useCallback(async () => {
        setPending('*')
        try {
          const result = await request('/retry', { method: 'POST' })
          if (!alive.current) return
          if (result.document !== undefined) setDoc((previous) => ({ ...(previous ?? {}), ...result.document }))
          setError(null)
        } catch (failure) {
          if (!alive.current) return
          const reason = failure instanceof Error ? failure.message : String(failure)
          setError(`${t('page.applyFailed')}: ${reason}`)
        } finally {
          if (alive.current) setPending(null)
        }
      }, [t])

      if (error !== null && doc === null) {
        return h(
          'div',
          { className: 'kaw-page' },
          h(
            'div',
            { className: 'kaw-inner' },
            h('div', { className: 'kaw-toast kaw-toast-bad' }, `${t('page.loadFailed')}：${error}`),
            h(
              'div',
              { className: 'kaw-bar' },
              h('button', { type: 'button', className: 'kaw-btn', onClick: () => void load() }, t('page.retry')),
              h('button', { type: 'button', className: 'kaw-btn kaw-btn-ghost', onClick: onBack }, t('page.back')),
            ),
          ),
        )
      }

      if (doc === null) {
        return h('div', { className: 'kaw-page' }, h('div', { className: 'kaw-inner' }, h('p', { className: 'kaw-note' }, t('page.loading'))))
      }

      const disabled = pending !== null || doc.supported !== true

      return h(
        'div',
        { className: 'kaw-page' },
        h(
          'div',
          { className: 'kaw-inner' },
          h(
            'header',
            { className: 'kaw-head' },
            h('h1', { className: 'kaw-title' }, t('page.title')),
            h('p', { className: 'kaw-desc' }, t('page.desc')),
          ),
          h(
            'div',
            { className: 'kaw-bar' },
            h(
              'button',
              { type: 'button', className: 'kaw-btn', disabled: loading, onClick: () => void load() },
              loading ? t('page.refreshing') : t('page.refresh'),
            ),
            h('div', { className: 'kaw-spacer' }),
            h('button', { type: 'button', className: 'kaw-btn kaw-btn-ghost', onClick: onBack }, t('page.back')),
          ),
          error === null ? null : h('div', { className: 'kaw-toast kaw-toast-bad', role: 'alert' }, error),
          h(
            'section',
            { className: 'kaw-card' },
            h('h2', { className: 'kaw-section-title' }, t('page.mode')),
            h(
              'div',
              { className: 'kaw-modes', role: 'radiogroup', 'aria-label': t('page.mode'), 'aria-busy': pending !== null ? 'true' : 'false' },
              MODE_ORDER.map((mode) =>
                h(ModeRow, {
                  key: mode,
                  t,
                  mode,
                  current: doc.mode,
                  disabled,
                  onSelect: selectMode,
                }),
              ),
            ),
            h(
              'div',
              { className: 'kaw-modes-foot' },
              h('p', { className: 'kaw-note' }, pending === null ? t('action.applyHint') : t('action.applying')),
              doc.errorCode !== null && doc.errorCode !== undefined && doc.supported === true
                ? h(
                    'button',
                    { type: 'button', className: 'kaw-btn', disabled, onClick: () => void retry() },
                    t('action.retry'),
                  )
                : null,
            ),
            h(
              'div',
              { className: 'kaw-switch' },
              h('span', { className: 'kaw-switch-label' }, t('state.autoMode')),
              h(
                'span',
                { className: `kaw-badge${doc.config?.autoWhileTasks === true ? ' kaw-badge-brand' : ''}` },
                doc.config?.autoWhileTasks === true
                  ? message(t('state.autoModeOn'), { n: doc.config?.idleGraceMinutes ?? 5 })
                  : t('state.autoModeOff'),
              ),
            ),
            h('p', { className: 'kaw-note' }, t('state.autoModeHint')),
          ),
          h(StatusSection, { t, doc, pending: pending !== null }),
          h(
            'section',
            { className: 'kaw-card' },
            h('h2', { className: 'kaw-section-title' }, t('hint.title')),
            h(
              'ul',
              { className: 'kaw-list' },
              h('li', null, t('hint.sleep')),
              h('li', null, t('hint.s0')),
              h('li', null, t('hint.remote')),
              h('li', null, t('hint.wake')),
            ),
          ),
        ),
      )
    }

    // ------------------------------------------------------------ 侧边栏图标

    function PanelIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 20
      // 和包里的 icon.svg 同一个主体：一块屏幕里有一个太阳。
      // 侧边栏用 currentColor，跟随主题；包图标才用固定色。
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 36 36',
          fill: 'none',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        h('rect', {
          x: 4.8,
          y: 8.6,
          width: 26.4,
          height: 18.8,
          rx: 3.6,
          stroke: 'currentColor',
          strokeWidth: 2.6,
        }),
        h('circle', { cx: 18, cy: 18, r: 3.4, fill: 'currentColor' }),
        h('g', { stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round' },
          h('path', { d: 'M18 11.4v1.9M18 22.7v1.9M11.4 18h1.9M22.7 18h1.9M13.4 13.4l1.3 1.3M23.3 23.3l1.3 1.3M22.6 13.4l-1.3 1.3M14.7 23.3l-1.3 1.3' })),
      )
    }

    // ------------------------------------------------------------ 入口

    function apply(ctx) {
      ensureStyles(ctx)
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-keepawake: copy')
      const t = ctx.locale.bind(NS)
      const dictionary = { t }

      const backToConversation = () => {
        const layout = ctx.get('layout')
        if (layout !== undefined && typeof layout.selectPanel === 'function') layout.selectPanel(null)
      }

      const disposers = []
      try {
        disposers.push(
          ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register(
              { name: 'sidebar.panellist', id: PANEL_ID, order: 8, label: () => dictionary.t('nav.panel'), locale: NS },
              PanelIcon,
            ),
          ),
        )
      } catch (failure) {
        console.error('[dsh-keepawake] sidebar row failed to register:', failure)
      }
      try {
        disposers.push(
          ctx.slots.inject('main', () =>
            ctx.slots.register(
              {
                name: 'main',
                key: PANEL_ID,
                locale: NS,
                inject: () => ({ t: dictionary.t, onBack: backToConversation }),
              },
              Page,
            ),
          ),
        )
      } catch (failure) {
        console.error('[dsh-keepawake] panel page failed to register:', failure)
      }
    }

    return { name: 'dsh-keepawake', inject: ['slots', 'locale'], apply }
  },
})
