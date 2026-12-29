# dsh-keepawake — running mode after the lock screen

Adds a WorkBuddy-style "running mode after the lock screen" switch to DeepSeek Harness: off, stay awake with the screen off, or keep the screen on. It holds a real Windows power request and shows in the panel whether that request **actually took effect**, rather than just echoing a saved setting.

## What it solves

Locking the screen and turning the display off do not interrupt DSH — the process keeps running. What stops background agents, scheduled tasks, and remote access is **system sleep**. This plugin does one thing: it keeps the system from sleeping on its own, and optionally keeps the display on too. It does not reimplement DSH's scheduling or catch-up behaviour.

| Mode | System behaviour |
|---|---|
| Off (default) | No power request; the system follows its normal sleep policy |
| Stay awake, screen off | The display may turn off, but system sleep is blocked |
| Keep the screen on | Both system sleep and display power-off are blocked |

## Install

```bash
dsh plugin add dsh-keepawake
```

Or directly from the repository:

```bash
dsh plugin add github:a88le/dsh-keepawake
```

## DSH version compatibility

- 0.2.x: remains supported.
- 0.4.0-rc.1 and later 0.4.x: newly supported. Automatic mode now follows the current `jobs.list(caller)` contract and collects jobs across every live Agent, so background jobs owned by a live Agent are not missed.

`engines.dsh` is declared as `>=0.2.0 <0.3.0 || >=0.4.0-rc.1 <0.5.0`.

## Usage

1. Enable the plugin on its plugin page.
2. Open the "Keep awake" icon in the sidebar, or the plugin's settings page.
3. Pick a mode. It applies immediately without restarting DSH and is saved to the plugin config, so it is restored on the next start.

The panel leads with the three things that matter: whether the request is really in effect, the most recent sleep it detected, and whether the DSH web address is reachable from other devices. The raw readings — the helper PID, its uptime, and the raw OS return value — are folded into a "Diagnostics" disclosure rather than competing with the main status. If a request fails, the panel says so and offers **Try again**, which re-applies it; picking the current mode again does the same.

## Configuration

In `cordis.patch.yml`, or through the plugin's own settings page:

| Field | Default | Meaning |
|---|---|---|
| `mode` | `off` | Running mode |
| `autoWhileTasks` | `false` | Hold the request only while agents or jobs run, or a scheduled task is due within 5 minutes |
| `idleGraceMinutes` | `5` | Grace period after the last task in automatic mode |
| `notifyOnWake` | `true` | Wake notice used by the panel |

```yaml
- id: dsh-keepawake
  config:
    mode: away
    autoWhileTasks: false
```

## How it works

`SetThreadExecutionState` is per-thread: the request dies with the calling thread, and the Host runs in Node with no direct Win32 entry point (Desktop runs it with `ELECTRON_RUN_AS_NODE`, so Electron's `powerSaveBlocker` is unavailable). The plugin therefore ships a small `helper.ps1`: the Host starts it, it holds the power request, and every two seconds it checks that the Host is still there. When DSH exits, crashes, disables the plugin, or hot-reloads it, the helper exits and the operating system reclaims the request — nothing is left behind.

"Power request is in effect" reflects the real return value of `SetThreadExecutionState`. A zero return shows the failure reason instead of being reported as success.

## Checks

```bash
npm test
```

Or run the files individually:

```bash
node --test test/rc-compat.test.mjs
node test/auto-mode.test.mjs
node test/failure-paths.test.mjs
```

The `rc-compat` tests cover DSH 0.4's caller-scoped job listing, cross-Agent de-duplication, and automatic-mode busy detection. The other files cover mode derivation, the idle grace period, upcoming schedule handling, and failure paths.

## Known limitations

- Only idle system sleep is blocked; manual sleep, power loss, forced hibernation, and group-policy locks still apply.
- Under Windows Modern Standby (S0) the machine may still drop its network on its own; the plugin does not change NIC power saving.
- No phone app, cloud relay, or screen recording; remote access depends on means you already have, such as RDP or a tunnel.
- Tasks do not run while the machine hibernates; DSH catches up on the next wake.
- Windows only for now. On other systems the plugin opens read-only and says so.

## Privacy

The plugin reads and uploads no credentials and makes no network requests; it only calls the local `SetThreadExecutionState`. Everything the page shows comes from a `127.0.0.1` loopback route.

## License

MIT
