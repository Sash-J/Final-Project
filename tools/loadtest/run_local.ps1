# Local capacity test: API pinned to ONE CPU core (simulates the 1-core host),
# load generator on the remaining cores. Uses the local DB from backend/.env.
# Usage (repo root):  powershell -File tools/loadtest/run_local.ps1 [-UserId 1] [-ProjectId 17] [-Levels "1,5,10,25,50,100"] [-Duration 15]
param(
  [int]$UserId = 1,
  [int]$ProjectId = 17,
  [string]$Levels = "1,5,10,25,50,100",
  [int]$Duration = 15,
  [int]$Port = 5055
)
$ErrorActionPreference = "Stop"
$root = Resolve-Path "$PSScriptRoot\..\.."
$py = Join-Path $root "backend\.venv\Scripts\python.exe"
$tmp = Join-Path $env:TEMP "vd_loadtest"; New-Item -ItemType Directory -Force $tmp | Out-Null
$env:LOADTEST_SECRET_KEY = "local-loadtest-only"

function Set-TreeAffinity($proc, [int64]$mask) {
  # venv python.exe is a launcher; pin it and the real interpreter child.
  $ids = @($proc.Id) + @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($proc.Id)" | ForEach-Object { $_.ProcessId })
  foreach ($id in $ids) { try { (Get-Process -Id $id).ProcessorAffinity = [IntPtr]$mask } catch {} }
  return $ids
}

$srv = Start-Process $py -ArgumentList "$root\tools\loadtest\run_server.py", $Port -PassThru -WindowStyle Hidden `
  -RedirectStandardOutput "$tmp\server.out" -RedirectStandardError "$tmp\server.err"
Start-Sleep 5
$srvIds = Set-TreeAffinity $srv 1
Write-Host "API server pids $($srvIds -join ',') pinned to core 0"

$cores = [Environment]::ProcessorCount
$genMask = [int64]([Math]::Pow(2, $cores) - 1) - 1
$gen = Start-Process $py -ArgumentList "$root\tools\loadtest\loadtest.py", "--base", "http://127.0.0.1:$Port", `
  "--user-id", $UserId, "--project-id", $ProjectId, "--levels", $Levels, "--duration", $Duration, "--out", "$tmp\results.json" `
  -PassThru -NoNewWindow -RedirectStandardOutput "$tmp\gen.out"
Start-Sleep 1
Set-TreeAffinity $gen $genMask | Out-Null

# Sample server CPU% (of one core) and memory while the test runs.
$real = Get-Process -Id ($srvIds | Select-Object -Last 1)
$samples = @(); $prevCpu = $real.TotalProcessorTime.TotalMilliseconds; $prevT = Get-Date
while (-not $gen.HasExited) {
  Start-Sleep 2
  $real.Refresh(); $now = Get-Date
  $cpu = ($real.TotalProcessorTime.TotalMilliseconds - $prevCpu) / ($now - $prevT).TotalMilliseconds * 100
  $samples += [pscustomobject]@{ cpu = [math]::Round($cpu); mb = [math]::Round($real.WorkingSet64 / 1MB) }
  $prevCpu = $real.TotalProcessorTime.TotalMilliseconds; $prevT = $now
}
Get-Content "$tmp\gen.out"
$real.Refresh()
Write-Host ("`nServer CPU (% of the single core): avg {0}  max {1}" -f [math]::Round(($samples.cpu | Measure-Object -Average).Average), ($samples.cpu | Measure-Object -Maximum).Maximum)
Write-Host ("Server memory: peak {0} MB, final {1} MB" -f [math]::Round($real.PeakWorkingSet64 / 1MB), [math]::Round($real.WorkingSet64 / 1MB))
$leaks = (Select-String -Path "$tmp\server.out" -Pattern "\[DB POOL\] Released" -ErrorAction SilentlyContinue | Measure-Object).Count
Write-Host "Leaked-connection releases during test: $leaks"
foreach ($id in $srvIds) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
