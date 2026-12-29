/**
 * Host side: the lock-screen running mode, the power request, and the data
 * behind the status panel.
 *
 * Split of work:
 *  - `helper.ps1`  a resident PowerShell process that actually holds the Win32
 *                  power request; it lets go as soon as DSH disappears
 *  - this file     starts/stops it for the configured mode, keeps the state, and
 *                  hands the readings to the page over a loopback route
 *
 * Key point: `SetThreadExecutionState` is per-thread -- the request dies with the
 * calling thread -- and the Host runs in Node with no direct Win32 entry point,
 * so the request has to be held by a separate resident process.
 */

import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Browser-side route prefix. */
const ROUTE_PREFIX = '/plugins/dsh-keepawake'

/** Plugin root directory (this file's directory). */
const HERE = path.dirname(fileURLToPath(import.meta.url))

/** The power helper script. */
const HELPER_SCRIPT = path.join(HERE, 'helper.ps1')

/** Accepted modes. */
const MODES = ['off', 'away', 'awake']

/** How long to wait for the helper's READY / FAIL line. */
const READY_TIMEOUT_MS = 12_000

/** No TICK for this long means the helper is wedged. */
const HEARTBEAT_TIMEOUT_MS = 30_000

/** Heartbeat interval. */
const WATCH_INTERVAL_MS = 15_000

/** Restart backoff after an unexpected helper exit, by attempt number. */
const RESTART_BACKOFF_MS = [3_000, 10_000, 30_000, 60_000, 120_000]

/** Give up auto-restarting after this many consecutive failures. */
const MAX_RESTARTS = 6

/** A wall-clock/uptime gap this large means the machine slept in between. */
const SLEEP_DETECT_EPSILON_MS = 15_000

/** A scheduled task due within this window counts as "busy". */
const UPCOMING_WINDOW_MS = 5 * 60_000

// ---------------------------------------------------------------- schema

/**
 * Load the schema library needed for the Config declaration.
 *
 * The plugin is installed into the profile as a link, so a bare import cannot
 * always resolve the profile's dependency, and the Host process does not
 * necessarily export DSH_PROFILE_DIR. Try the real candidate locations in turn.
 * With none of them, Config is simply not exported: the plugin still works, and
 * the mode is still persisted through the settings service.
 */
function loadSchemastery() {
  const requireFrom = (from) => {
    try {
      return createRequire(from)
    } catch {
      return null
    }
  }
  const accept = (mod) => {
    const factory = typeof mod === 'function' ? mod : mod?.default
    if (typeof factory === 'function' && typeof factory.object === 'function') return factory
    return null
  }

  const candidates = []
  // 1. Resolved as an ordinary dependency (true for a locally installed package).
  candidates.push(() => accept(requireFrom(path.join(HERE, 'package.json'))?.('@deepseek-ai/schemastery')))

  // 2. The tree the Host entry point lives in (the install dir inside app.asar on Desktop).
  const hostEntry = process.argv?.[1]
  if (typeof hostEntry === 'string' && hostEntry !== '') {
    candidates.push(() => accept(requireFrom(hostEntry)?.('@deepseek-ai/schemastery')))
  }

  // 3. The profile's own dependencies, when an environment variable names it.
  const profiles = []
  if (typeof process.env.DSH_PROFILE_DIR === 'string' && process.env.DSH_PROFILE_DIR !== '') {
    profiles.push(process.env.DSH_PROFILE_DIR)
  }
  if (typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== '') {
    profiles.push(path.join(process.env.DSH_HOME, 'profiles', 'desktop'))
  }
  for (const directory of profiles) {
    const target = path.join(directory, 'node_modules', '@deepseek-ai', 'schemastery')
    candidates.push(() => accept(requireFrom(target)))
  }

  // 4. Walk up from this file: the profile's node_modules can sit beside the checkout.
  let cursor = HERE
  for (let depth = 0; depth < 6; depth += 1) {
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    cursor = parent
    const target = path.join(cursor, 'node_modules', '@deepseek-ai', 'schemastery')
    candidates.push(() => accept(requireFrom(target)))
  }

  for (const attempt of candidates) {
    try {
      const found = attempt()
      if (found !== null && found !== undefined) return found
    } catch {
      // try the next candidate
    }
  }
  return null
}

const z = loadSchemastery()

export const Config = z === null
  ? undefined
  : z.object({
    // volatile: switching a mode applies in place without restarting the plugin,
    // which would otherwise let the old instance start a second helper mid-request.
    mode: z.union(['off', 'away', 'awake']).default('off').volatile()
      .description('Running mode after the lock screen (off / away / awake)'),
    autoWhileTasks: z.boolean().default(false).volatile()
      .description('Hold the request only while agents or jobs run, or a scheduled task is due'),
    idleGraceMinutes: z.number().min(0).max(240).default(5).volatile()
      .description('Minutes to keep holding the request after the last task in automatic mode'),
    notifyOnWake: z.boolean().default(true).volatile()
      .description('Mention detected sleeps in the status panel'),
  })

/** Read the current value of a field that may be declared `.volatile()`. */
function fieldValue(field, fallback) {
  if (field === undefined || field === null) return fallback
  if (typeof field.get === 'function') {
    try {
      return field.get()
    } catch {
      return fallback
    }
  }
  return field
}

/** Normalise config into a plain object (volatile fields and defaults included). */
function readConfig(config) {
  const source = config ?? {}
  const mode = fieldValue(source.mode, 'off')
  return {
    mode: MODES.includes(mode) ? mode : 'off',
    autoWhileTasks: fieldValue(source.autoWhileTasks, false) === true,
    idleGraceMinutes: clampNumber(fieldValue(source.idleGraceMinutes, 5), 0, 240, 5),
    notifyOnWake: fieldValue(source.notifyOnWake, true) !== false,
  }
}

function clampNumber(value, min, max, fallback) {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(Math.max(parsed, min), max)
}

function message(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * End one power helper process.
 *
 * First close its stdin: the helper sees EOF, calls `SetThreadExecutionState(0)`
 * itself and exits -- the only path that guarantees the request is really
 * released. Only if it is still there a moment later (stuck in Sleep, or it never
 * read EOF) do we escalate to killing the process tree; a hard kill does not
 * release a thread's request, so it has to come after the graceful path.
 */
function killProcess(child) {
  if (child === null || child === undefined) return
  const pid = child.pid
  let closed = false
  try {
    child.stdin?.end()
    closed = true
  } catch {
    closed = false
  }
  const escalate = () => {
    try {
      child.kill()
    } catch {
      // already gone
    }
    if (process.platform === 'win32' && typeof pid === 'number' && pid > 0) {
      try {
        const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        })
        killer.on('error', () => {})
        killer.unref?.()
      } catch {
        // no taskkill: closing stdin is already enough
      }
    }
  }
  // No stdin to close means there is no graceful path left.
  if (!closed) {
    escalate()
    return
  }
  // Give the helper 1.5 s to see EOF, release the request and exit.
  const timer = setTimeout(escalate, 1500)
  timer.unref?.()
  child.once?.('close', () => clearTimeout(timer))
}

/**
 * Remove helpers that do not belong to this instance, identified by the owner
 * token in their command line. A stale helper would otherwise hold its own power
 * request in parallel with ours.
 */
function sweepStaleHelpers(scriptPath, ownerToken) {
  if (process.platform !== 'win32') return
  try {
    const escaped = scriptPath.replace(/'/gu, "''")
    const token = String(ownerToken).replace(/'/gu, "''")
    const script = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `$me=$PID; Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.ProcessId -ne $me -and $_.CommandLine -like '*-File*${escaped}*apply*' -and $_.CommandLine -notlike '*${token}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ],
      { stdio: 'ignore', windowsHide: true },
    )
    script.on('error', () => {})
    script.unref?.()
  } catch {
    // A failed sweep does not matter: the new helper still starts.
  }
}

// ---------------------------------------------------------------- service

/**
 * Holds the power request and the state around it.
 *
 * Lifecycle is mode driven: every input that can change the wanted mode (config,
 * busy state, heartbeat timeout) funnels into `sync()`, which decides whether to
 * start, restart or release the helper.
 */
export class KeepAwakeService {
  constructor(options = {}) {
    /** Platform capability: only Windows is implemented. */
    this.platform = process.platform
    this.supported = this.platform === 'win32'
    /** Current config. */
    this.config = { mode: 'off', autoWhileTasks: false, idleGraceMinutes: 5, notifyOnWake: true }
    /** The helper process. */
    this.child = null
    /** Mode the helper is holding; null when none runs. */
    this.heldMode = null
    /** Whether the last OS call succeeded. */
    this.applied = false
    /** Failure reason; never reported as success. */
    this.error = null
    /**
     * Machine-readable code for the failure. The page renders localized copy from
     * it; `error` is only the fallback text, so the Host needs no UI language and
     * the English page never shows a Chinese sentence.
     */
    this.errorCode = null
    /** Raw return value from the helper, proving the call landed. */
    this.osReturn = null
    this.helperPid = null
    this.startedAtMs = null
    this.lastTickAtMs = null
    this.uptimeSeconds = null
    /** Unexpected-exit retry counter. */
    this.restarts = 0
    /** Sleep detection: last wall clock and helper uptime. */
    this.lastWallMs = null
    this.lastUptimeMs = null
    this.lastWakeAtMs = null
    this.sleepCount = 0
    /** Busy state. */
    this.busy = { active: false, runningAgents: 0, runningJobs: 0, nextScheduleAtMs: null }
    this.idleSinceMs = null
    /** Serialises sync so two heartbeats cannot each start a helper. */
    this.syncing = null
    /** Readings injected by apply. */
    this.probeBusy = options.probeBusy ?? (async () => ({ runningAgents: 0, runningJobs: 0, nextScheduleAtMs: null }))
    this.log = options.log ?? (() => {})
    this.helperScript = options.helperScript ?? HELPER_SCRIPT
    /** Whether the plugin has been unloaded; injected by apply. */
    this.isDisposed = options.isDisposed ?? (() => false)
    /** Owner token for this instance, written into the helper command line. */
    this.ownerToken = options.ownerToken ?? `kaw-${process.pid}`
  }

  // ------------------------------------------------------------ wanted mode

  /** The mode that should be held right now (manual first, then auto). */
  desiredMode() {
    if (this.config.mode !== 'off') return this.config.mode
    if (this.config.autoWhileTasks && this.isBusy()) return 'away'
    return 'off'
  }

  /** Delayed release: a short while after the last task still counts as busy. */
  isBusy() {
    if (this.busy.active) return true
    if (this.idleSinceMs === null) return false
    return Date.now() - this.idleSinceMs < this.config.idleGraceMinutes * 60_000
  }

  /** Refresh the busy reading. */
  async refreshBusy() {
    let reading
    try {
      reading = await this.probeBusy()
    } catch (error) {
      this.log('warn', `could not read task state: ${message(error)}`)
      reading = { runningAgents: 0, runningJobs: 0, nextScheduleAtMs: null }
    }
    const next = reading.nextScheduleAtMs ?? null
    const upcoming = next !== null && next - Date.now() <= UPCOMING_WINDOW_MS
    const active = (reading.runningAgents ?? 0) > 0 || (reading.runningJobs ?? 0) > 0 || upcoming
    this.busy = {
      active,
      // Which of the three reasons fired, so the page can say something precise
      // instead of "tasks are running" next to two zeros.
      reason:
        (reading.runningAgents ?? 0) > 0
          ? 'agents'
          : (reading.runningJobs ?? 0) > 0
            ? 'jobs'
            : upcoming
              ? 'schedule'
              : 'idle',
      runningAgents: reading.runningAgents ?? 0,
      runningJobs: reading.runningJobs ?? 0,
      nextScheduleAtMs: next,
    }
    if (active) this.idleSinceMs = null
    else if (this.idleSinceMs === null) this.idleSinceMs = Date.now()
  }

  // ------------------------------------------------------------ helper

  /** Apply the mode to the OS. */
  async sync() {
    if (this.syncing !== null) return this.syncing
    this.syncing = this.syncOnce().finally(() => {
      this.syncing = null
    })
    return this.syncing
  }

  async syncOnce() {
    if (this.isDisposed()) return
    if (!this.supported) {
      this.errorCode = 'unsupported-platform'
      this.error = `Power requests are not implemented for ${this.platform}; the plugin only acts on Windows.`
      this.applied = false
      return
    }
    const wanted = this.desiredMode()
    if (wanted === 'off') {
      await this.stop()
      return
    }
    if (this.heldMode === wanted && this.child !== null && this.applied) return
    await this.stop()
    await this.start(wanted)
  }

  /** Start the helper and wait for it to confirm the request took effect. */
  async start(mode) {
    if (this.isDisposed()) return
    this.error = null
    this.errorCode = null
    // Only one helper at a time: a leftover process would hold its own request.
    this.killChild()

    const shell = resolvePowerShell()
    if (shell === null) {
      this.errorCode = 'powershell-missing'
      this.error = 'powershell.exe was not found, so no power request can be made.'
      this.applied = false
      return
    }

    let child
    try {
      child = spawn(
        shell,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.helperScript, 'apply', mode, String(process.pid), this.ownerToken],
        // stdin is a "hold" pipe: while it stays open the helper believes the Host
        // still owns it; unloading or hot-reloading closes it and the helper
        // releases the request and exits.
        { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
      )
    } catch (error) {
      this.errorCode = 'helper-spawn-failed'
      this.error = `Could not start the power helper: ${message(error)}`
      this.applied = false
      return
    }

    this.child = child
    this.heldMode = mode
    this.applied = false
    this.osReturn = null
    this.helperPid = child.pid ?? null
    this.startedAtMs = Date.now()
    this.lastTickAtMs = null
    this.uptimeSeconds = null
    this.lastWallMs = Date.now()
    this.lastUptimeMs = 0

    const settled = new Promise((resolve) => {
      let buffer = ''
      let finished = false
      const finish = (ok, code, detail) => {
        if (finished) return
        finished = true
        if (!ok) {
          this.errorCode = code
          this.error = detail
          this.applied = false
        }
        resolve(ok)
      }

      const onLine = (line) => {
        const text = line.trim()
        if (text === '') return
        if (text.startsWith('READY')) {
          const parts = text.split(/\s+/u)
          this.applied = true
          this.error = null
          this.errorCode = null
          this.osReturn = parts[1] ?? null
          this.lastTickAtMs = Date.now()
          this.uptimeSeconds = 0
          finish(true)
          return
        }
        if (text.startsWith('FAIL')) {
          finish(false, 'helper-rejected', `The power request was refused (${text.slice(5).trim() || 'unknown reason'}).`)
          return
        }
        if (text.startsWith('TICK')) {
          const parts = text.split(/\s+/u)
          this.lastTickAtMs = Date.now()
          const uptime = Number(parts[2])
          if (Number.isFinite(uptime)) this.noteUptime(uptime)
          return
        }
        if (text.startsWith('BYE')) {
          this.log('info', `power helper exited: ${text.slice(3).trim()}`)
        }
      }

      child.stdout?.on('data', (chunk) => {
        buffer += chunk.toString('utf8')
        let index
        while ((index = buffer.indexOf('\n')) >= 0) {
          onLine(buffer.slice(0, index))
          buffer = buffer.slice(index + 1)
        }
        if (buffer.length > 4096) buffer = buffer.slice(-4096)
      })
      child.stderr?.on('data', (chunk) => {
        const text = chunk.toString('utf8').trim()
        if (text !== '') this.log('warn', `power helper stderr: ${text.slice(0, 400)}`)
      })
      child.on('error', (error) => {
        finish(false, 'helper-spawn-failed', `The power helper could not start: ${message(error)}`)
      })
      child.on('close', (code) => {
        // Only the *current* child may clear state: a late-exiting old child must
        // not wipe the handle of a newer helper.
        if (this.child === child) {
          this.applied = false
          this.heldMode = null
          this.child = null
          this.helperPid = null
        }
        if (!finished) finish(false, 'helper-exited', `The power helper exited right after starting (exit code ${code}).`)
        else if (this.child === null && this.desiredMode() !== 'off' && !this.isDisposed()) this.scheduleRestart()
      })

      setTimeout(() => {
        if (!finished) finish(false, 'helper-timeout', 'The power helper did not confirm the request in time; this attempt was abandoned.')
      }, READY_TIMEOUT_MS).unref?.()
    })

    const ok = await settled
    // While waiting for READY the plugin may have been unloaded, or the mode may
    // have changed and a newer helper started. Never leave this one behind.
    const superseded = this.child !== child
    if (this.isDisposed() || superseded) {
      killProcess(child)
      return
    }
    if (!ok) this.killChild()
  }

  /** Stop the helper: close the holding pipe and end the process. */
  async stop() {
    this.killChild()
    this.heldMode = null
    this.applied = false
    this.osReturn = null
    this.helperPid = null
    this.startedAtMs = null
    this.lastTickAtMs = null
    this.uptimeSeconds = null
    this.lastWallMs = null
    this.lastUptimeMs = null
  }

  killChild() {
    const child = this.child
    this.child = null
    if (child !== null) killProcess(child)
  }

  /** Restart the helper with backoff after an unexpected exit. */
  scheduleRestart() {
    if (this.restarts >= MAX_RESTARTS) {
      this.errorCode = 'helper-restart-exhausted'
      this.error = `The power helper failed ${this.restarts} times in a row; automatic retry has stopped.`
      return
    }
    const delay = RESTART_BACKOFF_MS[Math.min(this.restarts, RESTART_BACKOFF_MS.length - 1)]
    this.restarts += 1
    const timer = setTimeout(() => {
      void this.sync()
    }, delay)
    timer.unref?.()
  }

  /**
   * Detect "the machine slept" from the helper's own uptime.
   *
   * The wall clock follows sleep, `GetTickCount64` does not; a sudden gap between
   * the two means a sleep happened in between.
   */
  noteUptime(uptimeSeconds) {
    const wallNow = Date.now()
    const uptimeNow = uptimeSeconds * 1000
    if (this.lastWallMs !== null && this.lastUptimeMs !== null) {
      const wallDelta = wallNow - this.lastWallMs
      const uptimeDelta = uptimeNow - this.lastUptimeMs
      if (wallDelta - uptimeDelta > SLEEP_DETECT_EPSILON_MS) {
        this.lastWakeAtMs = wallNow
        this.sleepCount += 1
      }
    }
    this.lastWallMs = wallNow
    this.lastUptimeMs = uptimeNow
    this.uptimeSeconds = uptimeSeconds
  }

  /** Heartbeat: check the helper is alive and the wanted mode still holds. */
  async tick() {
    await this.refreshBusy()
    if (this.supported && this.desiredMode() !== 'off' && this.child !== null) {
      const lastTick = this.lastTickAtMs
      if (lastTick !== null && Date.now() - lastTick > HEARTBEAT_TIMEOUT_MS) {
        this.errorCode = 'helper-unresponsive'
        this.error = 'The power helper stopped responding; re-applying the request.'
        this.applied = false
        this.killChild()
        this.heldMode = null
      }
    }
    await this.sync()
  }

  /**
   * Force a fresh attempt (the page's "retry" action).
   *
   * Unlike `sync()`, this stops whatever is running and clears the retry counter,
   * so an instance that already failed can recover instead of staying stuck.
   */
  async reapply() {
    this.restarts = 0
    this.error = null
    this.errorCode = null
    await this.stop()
    await this.sync()
    return this.document()
  }

  /**
   * Commit a mode.
   *
   * Persist first (through DSH's settings write, never by rewriting the profile
   * file), then align the power request; on a write failure restore the previous
   * value so the page never shows a state that was not saved.
   */
  async setMode(mode, { save } = {}) {
    if (!MODES.includes(mode)) throw new Error(`Unknown running mode: ${String(mode)}`)
    const previous = this.config
    this.config = { ...this.config, mode }
    try {
      if (typeof save === 'function') await save({ mode })
    } catch (error) {
      this.config = previous
      throw error
    }
    await this.sync()
    return this.document()
  }

  /** The whole document the page reads. */
  document() {
    return {
      nowMs: Date.now(),
      platform: this.platform,
      supported: this.supported,
      mode: this.config.mode,
      desiredMode: this.desiredMode(),
      applied: this.applied,
      error: this.error,
      errorCode: this.errorCode,
      osReturn: this.osReturn,
      helperPid: this.helperPid,
      startedAtMs: this.startedAtMs,
      lastTickAtMs: this.lastTickAtMs,
      uptimeSeconds: this.uptimeSeconds,
      restarts: this.restarts,
      lastWakeAtMs: this.lastWakeAtMs,
      sleepCount: this.sleepCount,
      config: {
        autoWhileTasks: this.config.autoWhileTasks,
        idleGraceMinutes: this.config.idleGraceMinutes,
        notifyOnWake: this.config.notifyOnWake,
      },
      busy: this.busy,
      idleSinceMs: this.idleSinceMs,
    }
  }
}

/** Locate a usable PowerShell executable. */
function resolvePowerShell() {
  if (process.platform !== 'win32') return null
  const systemRoot = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows'
  return path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

// ---------------------------------------------------------------- routes

function json(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

/** Answer loopback requests only: this panel is not exposed to the network. */
function requireLoopback(req, res) {
  const address = req.socket?.remoteAddress ?? ''
  const normalized = address.startsWith('::ffff:') ? address.slice(7) : address
  if (normalized === '127.0.0.1' || normalized === '::1' || normalized === 'localhost') return true
  json(res, 403, { error: 'loopback requests only' })
  return false
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 16 * 1024) throw new Error('request body too large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  const parsed = JSON.parse(text)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('body must be a JSON object')
  return parsed
}

/**
 * Find this plugin's settings namespace in the profile.
 *
 * The write goes through `settings.update`, which needs the profile entry id (the
 * loader generates ids like `include:<row>`), so look it up by row name instead
 * of guessing. Falls back to the fiber's own entry id.
 */
function resolveNamespace(ctx) {
  try {
    const settings = ctx.get('settings')
    if (settings === undefined) return null
    const described = settings.describe?.() ?? []
    for (const entry of described) {
      const ns = String(entry?.ns ?? '')
      if (ns === 'dsh-keepawake' || ns.endsWith(':dsh-keepawake') || ns.endsWith('/dsh-keepawake')) return entry.ns
    }
  } catch {
    // no settings service: fall back to the fiber identity
  }
  const id = ctx.fiber?.entry?.id
  return typeof id === 'string' && id !== '' ? id : null
}

/**
 * Read the current background activity from DSH's services.
 *
 * `log` is optional so this can be exercised without a Host context.
 */
export async function probeTaskState(ctx, log = () => {}) {
  let runningAgents = 0
  let runningJobs = 0
  let nextScheduleAtMs = null
  const liveAgentIds = []
  try {
    const agents = ctx.get('agents')
    for (const agent of agents?.list?.() ?? []) {
      if (agent?.status === 'running') runningAgents += 1
      if (typeof agent?.id === 'string' && agent.id !== '') liveAgentIds.push(agent.id)
    }
  } catch (error) {
    log('warn', `could not read agent state: ${message(error)}`)
  }
  try {
    const jobs = ctx.get('jobs')
    if (typeof jobs?.list === 'function') {
      const activeJobs = new Set()
      const collect = (views) => {
        for (const job of views ?? []) {
          if (job?.status !== 'running' && job?.status !== 'stopping') continue
          activeJobs.add(job?.id ?? Symbol('job'))
        }
      }
      // DSH 0.4's list(caller) returns unowned jobs plus only that caller's
      // owned jobs. An idle agent can still own running background jobs, so
      // inspect every live agent's bucket and de-duplicate shared unowned jobs.
      collect(jobs.list())
      for (const agentId of liveAgentIds) collect(jobs.list(agentId))
      runningJobs = activeJobs.size
    }
  } catch (error) {
    log('warn', `could not read job state: ${message(error)}`)
  }
  try {
    const schedule = ctx.get('schedule')
    const catalog = (await schedule?.catalog?.()) ?? []
    for (const task of catalog) {
      if (task?.status !== 'active') continue
      const at = Date.parse(task.scheduledAt ?? '')
      if (Number.isNaN(at)) continue
      if (nextScheduleAtMs === null || at < nextScheduleAtMs) nextScheduleAtMs = at
    }
  } catch (error) {
    log('warn', `could not read scheduled tasks: ${message(error)}`)
  }
  return { runningAgents, runningJobs, nextScheduleAtMs }
}

/**
 * Host plugin entry point.
 *
 * The helper process, the heartbeat and the routes are all registered inside
 * `ctx.effect`, so unloading or hot-reloading the plugin releases the request.
 */
export function apply(ctx, config) {
  /** Whether the plugin has been unloaded: never start a helper after that. */
  let disposed = false
  const log = (level, text) => {
    try {
      const logger = ctx.logger ?? ctx.get?.('logger')
      if (logger === undefined || logger === null) return
      const sink = logger[level] ?? logger.info
      sink?.call(logger, `[dsh-keepawake] ${text}`)
    } catch {
      // logging is optional
    }
  }

  const service = new KeepAwakeService({
    log,
    probeBusy: () => probeTaskState(ctx, log),
  })

  service.config = readConfig(config)
  service.isDisposed = () => disposed
  /**
   * Owner token for this apply. It goes into the helper command line so a later
   * instance can tell its own helper from a stale one; with only a PID, a plugin
   * restart would make the two indistinguishable.
   */
  service.ownerToken = `kaw-${process.pid}-${Date.now().toString(36)}`

  // Lifecycle: apply on start, release on unload / disable / hot reload.
  ctx.effect(() => {
    // A previous process (or apply) may not have cleaned up; drop its helpers first.
    sweepStaleHelpers(HELPER_SCRIPT, service.ownerToken)
    void service.tick()
    const timer = setInterval(() => {
      void service.tick()
    }, WATCH_INTERVAL_MS)
    timer.unref?.()
    return () => {
      disposed = true
      clearInterval(timer)
      service.killChild()
      service.heldMode = null
      service.applied = false
    }
  }, 'dsh-keepawake: power helper')

  // Realign when the settings document changes (volatile fields apply in place).
  try {
    ctx.on('settings/document-updated', (ns) => {
      const mine = resolveNamespace(ctx)
      if (mine !== null && ns !== mine) return
      const live = ctx.get('settings')
      if (live === undefined) return
      const entry = live.describe?.()?.find((item) => item.ns === ns)
      if (entry === undefined) return
      service.config = { ...readConfig(entry.value), mode: service.config.mode }
      void service.sync()
    })
  } catch {
    // without the event the page can still refresh
  }

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => {
      const disposers = []
      /** This plugin's settings namespace (used to persist the mode). */
      const entryId = resolveNamespace(webCtx)
      /**
       * Persist the mode.
       *
       * Prefers `settings.update`: every field is volatile, so the write applies in
       * place without restarting the plugin and without churning the helper.
       * Falls back to the config editor when there is no settings service.
       */
      const saveConfig = async (patch) => {
        const settings = webCtx.get?.('settings') ?? ctx.get?.('settings')
        const ns = resolveNamespace(webCtx)
        if (settings !== undefined && settings !== null && typeof settings.update === 'function' && ns !== null) {
          await settings.update(ns, patch)
          return
        }
        const editor = webCtx.get?.('configEditor') ?? ctx.get?.('configEditor')
        const entry = webCtx.fiber?.entry ?? ctx.fiber?.entry
        if (editor === undefined || editor === null || entry === undefined || entry === null) {
          throw new Error('This profile provides no way to save configuration; the mode applies to this process only.')
        }
        await editor.edit(entry, (current) => ({ ...current, ...patch }))
      }
      /** Wiring self-check, so the page can show that saving really is available. */
      const capabilities = () => {
        const editor = webCtx.get?.('configEditor') ?? ctx.get?.('configEditor')
        const entry = webCtx.fiber?.entry ?? ctx.fiber?.entry
        return {
          entryId: entry?.id ?? null,
          configEditor: editor !== undefined && editor !== null,
          schemaLoaded: z !== null,
          helperScript: HELPER_SCRIPT,
        }
      }

      const route = (suffix, method, run) => {
        disposers.push(
          webCtx.effect(() =>
            webCtx.webServer.register({
              kind: 'exact',
              path: `${ROUTE_PREFIX}${suffix}`,
              handler: async (req, res) => {
                if (req.method !== method) {
                  json(res, 405, { error: 'method not allowed' })
                  return
                }
                if (!requireLoopback(req, res)) return
                try {
                  await run(req, res)
                } catch (error) {
                  json(res, 500, { error: message(error) })
                }
              },
            }),
          ),
        )
      }

      route('/state', 'GET', async (req, res) => {
        await service.refreshBusy()
        let web = null
        try {
          const origin = webCtx.webServer.getOrigin?.() ?? null
          if (typeof origin === 'string') {
            const loopbackOnly = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/u.test(origin)
            web = { origin, loopbackOnly }
          }
        } catch {
          // nothing to show
        }
        json(res, 200, { ...service.document(), ns: entryId, web, capabilities: capabilities() })
      })

      route('/mode', 'POST', async (req, res) => {
        const body = await readJsonBody(req)
        if (typeof body.mode !== 'string') {
          json(res, 400, { error: 'missing mode' })
          return
        }
        let document
        try {
          document = await service.setMode(body.mode, { save: saveConfig })
        } catch (error) {
          json(res, 409, { error: message(error), document: service.document() })
          return
        }
        json(res, 200, { document, ns: entryId, saved: true })
      })

      // Explicit retry: a failed request must be recoverable from the page.
      route('/retry', 'POST', async (req, res) => {
        await service.refreshBusy()
        json(res, 200, { document: await service.reapply(), ns: entryId })
      })

      route('/sync', 'POST', async (req, res) => {
        await service.refreshBusy()
        await service.sync()
        json(res, 200, { document: service.document(), ns: entryId })
      })

      return () => {
        for (const dispose of disposers) dispose()
      }
    }, 'dsh-keepawake: routes')
  })
}
