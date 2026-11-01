# Does any browser argument move Signal? Reads the renderer string, and the GPU process's own command line
# from Windows, so a flag that never reached that process can't look like a flag that did nothing.
. "$PSScriptRoot\lib.ps1"
$Out = "$Job\flags.jsonl"
$hex = '13397'; $dec = [Convert]::ToInt64($hex, 16)
$cands = @(
  @{ name = 'force_high_performance_gpu'; a = '--force_high_performance_gpu' },
  @{ name = 'force-high-performance-gpu'; a = '--force-high-performance-gpu' },
  @{ name = 'luid-hex';    a = "--use-adapter-luid=0,$hex" },
  @{ name = 'luid-0xhex';  a = "--use-adapter-luid=0,0x$hex" },
  @{ name = 'luid-dec';    a = "--use-adapter-luid=0,$dec" },
  @{ name = 'force_low_power_gpu'; a = '--force_low_power_gpu' }
)
foreach ($c in $cands) {
  $p = $null
  try {
    $p = Start-Spike "$Defaults $($c.a)"
    Start-Sleep -Seconds 4
    $gpu = Invoke-Probe 'gpu'
    $webgl = Invoke-Probe 'webgl'
    $page = Invoke-Probe 'page'
    $procs = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { (Get-Tree $p.Id) -contains [int]$_.ProcessId }
    $gp = $procs | Where-Object { $_.CommandLine -match '--type=gpu-process' } | Select-Object -First 1
    $br = $procs | Where-Object { $_.CommandLine -notmatch '--type=' } | Select-Object -First 1
    $flag = ($c.a -replace '=.*$', '')
    $rec = [ordered]@{
      name = $c.name; arg = $c.a; panes = $page.panes; fps = $page.frames; gl = $gpu.glRenderer; webgl = $webgl.renderer
      inBrowserCmd = [bool]($br.CommandLine -like "*$flag*"); inGpuCmd = [bool]($gp.CommandLine -like "*$flag*")
      gpuCmdTail = (($gp.CommandLine -split ' ' | Where-Object { $_ -match 'gpu|luid|angle|adapter' }) -join ' ')
      gpuPid = $gp.ProcessId; gpuExe = $gp.ExecutablePath
    }
    ($rec | ConvertTo-Json -Depth 5 -Compress) | Add-Content $Out
  } finally { Stop-Spike $p }
}
'done' | Add-Content $Out
