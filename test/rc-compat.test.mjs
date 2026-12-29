import test from 'node:test'
import assert from 'node:assert/strict'

import { KeepAwakeService, probeTaskState } from '../index.js'

test('probeTaskState counts unowned and owned jobs across live agents', async () => {
  const jobs = [
    { id: 'unowned-1', status: 'running' },
    { id: 'agent-1-run', owner: 'agent-1', status: 'running' },
    { id: 'agent-1-stop', owner: 'agent-1', status: 'stopping' },
    { id: 'agent-1-done', owner: 'agent-1', status: 'completed' },
    { id: 'agent-2-run', owner: 'agent-2', status: 'running' },
  ]
  const ctx = {
    get(name) {
      if (name === 'agents') {
        return {
          list: () => [
            { id: 'agent-1', status: 'running' },
            { id: 'agent-2', status: 'idle' },
          ],
        }
      }
      if (name === 'jobs') {
        // DSH 0.4 returns unowned jobs plus only the caller's owned jobs.
        return {
          list: (caller) => jobs.filter((job) => job.owner === undefined || job.owner === caller),
        }
      }
      if (name === 'schedule') {
        return {
          catalog: async () => [
            { status: 'active', scheduledAt: '2026-12-29T10:00:00.000Z' },
            { status: 'paused', scheduledAt: '2026-12-29T09:00:00.000Z' },
            { status: 'active', scheduledAt: '2026-12-29T11:00:00.000Z' },
          ],
        }
      }
      return undefined
    },
  }

  assert.deepEqual(await probeTaskState(ctx), {
    runningAgents: 1,
    runningJobs: 4,
    nextScheduleAtMs: Date.parse('2026-12-29T10:00:00.000Z'),
  })
})

test('a running job owned by an idle agent makes automatic mode busy', async () => {
  const service = new KeepAwakeService({ log: () => {} })
  service.config = { mode: 'off', autoWhileTasks: true, idleGraceMinutes: 5, notifyOnWake: true }
  service.probeBusy = () =>
    probeTaskState({
      get(name) {
        if (name === 'agents') return { list: () => [{ id: 'agent-1', status: 'idle' }] }
        if (name === 'jobs') {
          return {
            list: (caller) =>
              caller === 'agent-1'
                ? [{ id: 'job-1', owner: 'agent-1', status: 'running' }]
                : [],
          }
        }
        if (name === 'schedule') return { catalog: async () => [] }
        return undefined
      },
    })

  await service.refreshBusy()

  assert.equal(service.busy.runningJobs, 1)
  assert.equal(service.busy.reason, 'jobs')
  assert.equal(service.desiredMode(), 'away')
})
