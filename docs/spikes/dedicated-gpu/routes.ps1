# Which route moves Signal's GPU process? One launch per route; every registry value it adds is removed.
. "$PSScriptRoot\lib.ps1"
$Out = "$Job\routes.jsonl"
$Key = 'HKCU:\Software\Microsoft\DirectX\UserGpuPreferences'
$WvExe = (Get-ChildItem 'C:\Program Files (x86)\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe' | Sort-Object LastWriteTime | Select-Object -Last 1).FullName

$routes = @(
  @{ name = 'default';               args = $Defaults; prefs = @() },
  @{ name = 'flag-high-performance'; args = "$Defaults --force_high_performance_gpu"; prefs = @() },
  @{ name = 'pref-signal-exe';       args = $Defaults; prefs = @($Exe) },
  @{ name = 'pref-webview2-exe';     args = $Defaults; prefs = @($WvExe) },
  @{ name = 'pref-webview2-low+flag'; args = "$Defaults --force_high_performance_gpu"; prefs = @(); prefLow = @($WvExe) }
)

$before = (Get-ItemProperty $Key | Out-String)
foreach ($r in $routes) {
  $added = @()
  $p = $null
  try {
    foreach ($e in $r.prefs) { New-ItemProperty -Path $Key -Name $e -Value 'GpuPreference=2;' -PropertyType String -Force | Out-Null; $added += $e }
    foreach ($e in $r.prefLow) { New-ItemProperty -Path $Key -Name $e -Value 'GpuPreference=1;' -PropertyType String -Force | Out-Null; $added += $e }
    $wait = Wait-D3 20
    $p = Start-Spike $r.args
    Set-OnTop $p $true
    Start-Sleep -Seconds 8
    $page = Invoke-Probe 'page'
    $gpu = Invoke-Probe 'gpu'
    $webgl = Invoke-Probe 'webgl'
    $tree = Get-Tree $p.Id
    $seg = Measure-Segment 'visible' 12 $tree
    $wv = Get-CimInstance Win32_Process -Filter "ProcessId=$($gpu.gpuPid)" -ErrorAction SilentlyContinue
    $rec = [ordered]@{ route = $r.name; d3WaitS = $wait; page = $page; gpu = $gpu; webgl = $webgl.renderer; gpuProcessExe = $wv.ExecutablePath; seg = $seg; prefs = $added }
    ($rec | ConvertTo-Json -Depth 6 -Compress) | Add-Content $Out
    Set-OnTop $p $false
  } finally {
    Stop-Spike $p
    foreach ($e in $added) { Remove-ItemProperty -Path $Key -Name $e -ErrorAction SilentlyContinue }
  }
}
$after = (Get-ItemProperty $Key | Out-String)
"registry unchanged: $($before -eq $after)" | Add-Content $Out
