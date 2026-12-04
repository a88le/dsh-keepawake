/**
 * 单元验证：自动模式的档位推导（不启动任何进程）。
 *
 * 只看纯逻辑：desiredMode() 在手动档位、自动模式与宽限期之间怎么选。
 */
import { KeepAwakeService } from '../index.js'

const results = []
function check(name, actual, expected) {
  const ok = actual === expected
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}  (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`)
}

// 手动优先：autoWhileTasks 开着也听手动档位。
{
  const service = new KeepAwakeService({ log: () => {} })
  service.config = { mode: 'awake', autoWhileTasks: true, idleGraceMinutes: 5, notifyOnWake: true }
  service.busy = { active: false, runningAgents: 0, runningJobs: 0, nextScheduleAtMs: null }
  check('manual awake wins over idle auto mode', service.desiredMode(), 'awake')
}

// 自动模式 + 忙 -> away
{
  const service = new KeepAwakeService({ log: () => {} })
  service.config = { mode: 'off', autoWhileTasks: true, idleGraceMinutes: 5, notifyOnWake: true }
  service.busy = { active: true, runningAgents: 1, runningJobs: 0, nextScheduleAtMs: null }
  check('auto mode while busy holds away', service.desiredMode(), 'away')
}

// 自动模式 + 空闲且超过宽限期 -> off
{
  const service = new KeepAwakeService({ log: () => {} })
  service.config = { mode: 'off', autoWhileTasks: true, idleGraceMinutes: 5, notifyOnWake: true }
  service.busy = { active: false, runningAgents: 0, runningJobs: 0, nextScheduleAtMs: null }
  service.idleSinceMs = Date.now() - 10 * 60_000
  check('auto mode releases after the grace period', service.desiredMode(), 'off')
}

// 自动模式 + 空闲但还在宽限期内 -> away
{
  const service = new KeepAwakeService({ log: () => {} })
  service.config = { mode: 'off', autoWhileTasks: true, idleGraceMinutes: 5, notifyOnWake: true }
  service.busy = { active: false, runningAgents: 0, runningJobs: 0, nextScheduleAtMs: null }
  service.idleSinceMs = Date.now() - 60_000
  check('auto mode keeps away inside the grace period', service.desiredMode(), 'away')
}

// 自动模式关着且手动是 off -> off
{
  const service = new KeepAwakeService({ log: () => {} })
  service.config = { mode: 'off', autoWhileTasks: false, idleGraceMinutes: 5, notifyOnWake: true }
  service.busy = { active: true, runningAgents: 3, runningJobs: 1, nextScheduleAtMs: null }
  check('auto mode disabled ignores busy state', service.desiredMode(), 'off')
}

// 忙碌判定：5 分钟内到期的定时任务也算忙。
{
  const service = new KeepAwakeService({ log: () => {} })
  service.config = { mode: 'off', autoWhileTasks: true, idleGraceMinutes: 5, notifyOnWake: true }
  service.probeBusy = async () => ({ runningAgents: 0, runningJobs: 0, nextScheduleAtMs: Date.now() + 60_000 })
  await service.refreshBusy()
  check('a schedule due within 5 minutes counts as busy', service.busy.active, true)
}

// 忙碌判定：2 小时后的定时任务不算忙。
{
  const service = new KeepAwakeService({ log: () => {} })
  service.config = { mode: 'off', autoWhileTasks: true, idleGraceMinutes: 5, notifyOnWake: true }
  service.probeBusy = async () => ({ runningAgents: 0, runningJobs: 0, nextScheduleAtMs: Date.now() + 2 * 3600_000 })
  await service.refreshBusy()
  check('a schedule two hours out is not busy', service.busy.active, false)
}

// 睡眠探测：墙钟跳了 10 分钟而助手运行时长只走了 20 秒 -> 记一次唤醒。
{
  const service = new KeepAwakeService({ log: () => {} })
  const baseWall = Date.now()
  service.lastWallMs = baseWall
  service.lastUptimeMs = 0
  service.noteUptime(20)
  check('a normal tick does not count as a sleep', service.sleepCount, 0)
  service.lastWallMs = baseWall
  service.lastUptimeMs = 0
  service.noteUptime(20) // 人为造出「墙钟走了很久、运行时长几乎没动」
  service.lastWallMs = Date.now() - 10 * 60_000
  service.lastUptimeMs = 20_000
  service.noteUptime(40)
  check('a wall-clock jump with flat uptime counts a sleep', service.sleepCount >= 1, true)
}

console.log(results.join('\n'))
const failed = results.filter((line) => line.startsWith('FAIL')).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed === 0 ? 0 : 1)
