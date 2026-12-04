/**
 * 失败路径自检：助手不存在时，插件必须报错而不是显示「已生效」。
 *
 * 只跑服务层，不启动任何常驻进程：把 helperScript 指向一个不存在的文件，
 * 期望 applied=false 且 error 有明确原因。
 */
import { KeepAwakeService } from '../index.js'

function line(ok, name, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
  return ok
}

const results = []

// 1. 助手脚本不存在 -> 必须报错，不能乐观地报成功。
{
  const service = new KeepAwakeService({
    log: () => {},
    helperScript: 'D:\\definitely-not-here\\missing-helper.ps1',
  })
  service.config = { mode: 'away', autoWhileTasks: false, idleGraceMinutes: 5, notifyOnWake: true }
  await service.sync()
  results.push(line(service.applied === false, 'missing helper is reported as not applied', `applied=${service.applied}`))
  results.push(line(typeof service.error === 'string' && service.error.length > 0, 'missing helper produces an error message', service.error))
}

// 2. 非 Windows 平台 -> 明确不支持，不申请任何请求。
{
  const service = new KeepAwakeService({ log: () => {} })
  service.platform = 'darwin'
  service.supported = false
  service.config = { mode: 'awake', autoWhileTasks: false, idleGraceMinutes: 5, notifyOnWake: true }
  await service.sync()
  results.push(line(service.applied === false, 'unsupported platform stays unapplied', `applied=${service.applied}`))
  results.push(line(/Windows|windows/u.test(service.error ?? ''), 'unsupported platform explains itself', service.error))
}

// 3. 卸载后不再拉起助手。
{
  const service = new KeepAwakeService({ log: () => {} })
  service.config = { mode: 'away', autoWhileTasks: false, idleGraceMinutes: 5, notifyOnWake: true }
  service.isDisposed = () => true
  await service.sync()
  results.push(line(service.child === null, 'a disposed plugin never starts a helper', `child=${service.child}`))
}

// 4. 文档形状：页面依赖的字段都在。
{
  const service = new KeepAwakeService({ log: () => {} })
  const doc = service.document()
  const required = ['nowMs', 'platform', 'supported', 'mode', 'desiredMode', 'applied', 'error', 'osReturn', 'helperPid', 'uptimeSeconds', 'lastWakeAtMs', 'sleepCount', 'config', 'busy']
  const missing = required.filter((key) => !(key in doc))
  results.push(line(missing.length === 0, 'status document exposes every field the page reads', missing.join(',')))
}

const failed = results.filter((ok) => !ok).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed === 0 ? 0 : 1)
