# Keep-awake power helper for Windows.
#
# Why a separate process:
#   SetThreadExecutionState is per-thread -- the request dies with the calling
#   thread. The DSH Host runs in Node and has no direct Win32 entry point
#   (Desktop runs it with ELECTRON_RUN_AS_NODE, so Electron's powerSaveBlocker
#   is unavailable). Node therefore starts this script and it holds the power
#   request; when Node goes away, the request disappears with it.
#
# Usage:
#   apply <mode> <parentPid>   mode = away | awake; hold until parent exits
#   release                    release the request and exit
#   probe                      one-shot environment probe, then exit
#
# Output contract (one line each, ASCII only, parsed by Node):
#   PROBE <json>
#   READY <result> <platform> <flags> <displayHeld>
#   FAIL <reason>
#   TICK <parentAlive> <uptimeSeconds>
#   BYE <reason>

[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [string]$Action = 'probe',

  [Parameter(Position = 1)]
  [string]$Mode = 'away',

  [Parameter(Position = 2)]
  [string]$ParentPid = '0',

  # Ownership token from the Host. Kept in the command line so a later instance
  # can tell its own helper apart from a stale one; the script itself ignores it.
  [Parameter(Position = 3)]
  [string]$OwnerToken = ''
)

$ErrorActionPreference = 'Stop'

Add-Type -Namespace KeepAwake -Name Native -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true)]
public static extern uint SetThreadExecutionState(uint esFlags);

[DllImport("kernel32.dll")]
public static extern ulong GetTickCount64();

[DllImport("user32.dll", SetLastError = true)]
public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

[StructLayout(LayoutKind.Sequential)]
public struct LASTINPUTINFO {
    public uint cbSize;
    public uint dwTime;
}
'@

# SetThreadExecutionState flag bits.
$ES_CONTINUOUS       = [uint32]2147483648  # 0x80000000
$ES_SYSTEM_REQUIRED  = [uint32]1           # ES_SYSTEM_REQUIRED
$ES_DISPLAY_REQUIRED = [uint32]2           # ES_DISPLAY_REQUIRED

function Write-Line([string]$Text) {
  [Console]::Out.WriteLine($Text)
  [Console]::Out.Flush()
}

function Get-PlatformText {
  try { return [System.Environment]::OSVersion.VersionString } catch { return 'unknown' }
}

function Get-IdleMs {
  try {
    $info = New-Object KeepAwake.Native+LASTINPUTINFO
    $info.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($info)
    if (-not [KeepAwake.Native]::GetLastInputInfo([ref]$info)) { return -1 }
    $now = [KeepAwake.Native]::GetTickCount64()
    # dwTime carries the low 32 bits of the tick count.
    $last = [int64]($now % 4294967296)
    $idle = $last - [int64]$info.dwTime
    if ($idle -lt 0) { $idle += 4294967296 }
    return $idle
  } catch {
    return -1
  }
}

function Test-ParentAlive([string]$PidText) {
  $parsed = 0
  if (-not [int]::TryParse($PidText, [ref]$parsed)) { return $true }
  if ($parsed -le 0) { return $true }
  $process = Get-Process -Id $parsed -ErrorAction SilentlyContinue
  return ($null -ne $process)
}

# ------------------------------------------------------------------ probe

if ($Action -eq 'probe') {
  $payload = [ordered]@{
    ok        = $true
    platform  = (Get-PlatformText)
    psVersion = $PSVersionTable.PSVersion.ToString()
    langMode  = $ExecutionContext.SessionState.LanguageMode.ToString()
    idleMs    = (Get-IdleMs)
    pid       = $PID
    nowMs     = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  }
  Write-Line ('PROBE ' + ($payload | ConvertTo-Json -Compress))
  exit 0
}

# ---------------------------------------------------------------- release

if ($Action -eq 'release') {
  # 0 means "reset to default behaviour" rather than an ES_CONTINUOUS request.
  [void][KeepAwake.Native]::SetThreadExecutionState([uint32]0)
  Write-Line 'BYE released'
  exit 0
}

# ------------------------------------------------------------------ apply

if ($Mode -eq 'away') {
  $wanted = $ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED
} elseif ($Mode -eq 'awake') {
  $wanted = $ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED -bor $ES_DISPLAY_REQUIRED
} else {
  Write-Line ('FAIL unknown-mode:' + $Mode)
  exit 2
}

# A non-zero return means the new state was set; 0 means the call failed and
# the previous request is still in force.
$result = [KeepAwake.Native]::SetThreadExecutionState($wanted)
if ($result -eq [uint32]0) {
  $code = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
  Write-Line ('FAIL set-thread-execution-state-failed:' + $code)
  exit 3
}

$displayHeld = (($wanted -band $ES_DISPLAY_REQUIRED) -ne 0)
Write-Line ('READY ' + $result + ' ' + (Get-PlatformText).Replace(' ', '_') + ' ' + $wanted + ' ' + $displayHeld)

$startedAt = [KeepAwake.Native]::GetTickCount64()

# The Host keeps our stdin pipe open for exactly as long as it owns this helper.
# When that pipe closes -- plugin unloaded, hot-reloaded, Host exited or crashed --
# the host end is gone, so we release and exit. This is the real ownership signal;
# the parent-pid check below only covers a re-parented/orphaned process.
$stdinOwnerGone = $false
try {
  $buffer = New-Object byte[] 64
  $state = [System.IAsyncResult]$null
  $stream = [Console]::OpenStandardInput()
  if ($null -ne $stream -and $stream.CanRead) {
    $state = $stream.BeginRead($buffer, 0, 1, $null, $null)
  }
} catch {
  $state = $null
  $stream = $null
}

# Stay resident: every 2 s confirm the Host is still there and re-assert the
# request (idempotent -- repeated calls do not stack). When the parent is gone
# the request is released, so a crashed DSH never pins the machine awake.
try {
  while ($true) {
    Start-Sleep -Seconds 2

    if ($null -ne $state) {
      try {
        # A completed read of 0 bytes is EOF: the Host closed its end of the pipe.
        if ($state.IsCompleted) {
          if ($stream.EndRead($state) -eq 0) {
            $stdinOwnerGone = $true
          } else {
            $state = $stream.BeginRead($buffer, 0, 1, $null, $null)
          }
        }
      } catch {
        $stdinOwnerGone = $true
      }
    }

    if ($stdinOwnerGone) {
      [void][KeepAwake.Native]::SetThreadExecutionState([uint32]0)
      Write-Line 'BYE stdin-closed'
      exit 0
    }

    if (-not (Test-ParentAlive $ParentPid)) {
      [void][KeepAwake.Native]::SetThreadExecutionState([uint32]0)
      Write-Line 'BYE parent-gone'
      exit 0
    }

    [void][KeepAwake.Native]::SetThreadExecutionState($wanted)
    $uptime = [int]([int64]([KeepAwake.Native]::GetTickCount64() - $startedAt) / 1000)
    Write-Line ('TICK 1 ' + $uptime)
  }
} catch {
  [void][KeepAwake.Native]::SetThreadExecutionState([uint32]0)
  Write-Line ('BYE ' + $_.Exception.Message.Replace(' ', '_'))
  exit 1
}
