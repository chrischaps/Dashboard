# Does Signal on the RTX stop the card sleeping? Waits, touching nothing, until the card has gone to D3 on
# its own, then runs both arms without nvidia-smi (which would wake it) and logs the D-state once a second.
param([int]$WaitMin = 40)
. "$PSScriptRoot\lib.ps1"
$Out = "$Job\wake.jsonl"

function Watch-D([string]$Label, [int]$Seconds, [int[]]$Tree, [int]$Root = 0) {
  $series = New-Object System.Collections.ArrayList
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $firstD0 = $null; $firstD3 = $null; $i = @(); $n = @(); $others = @(); $bat = @(); $ac = @()
  while ($sw.Elapsed.TotalSeconds -lt $Seconds) {
    $d = Get-DState
    if ($d -eq 1 -and $null -eq $firstD0) { $firstD0 = [math]::Round($sw.Elapsed.TotalSeconds, 1) }
    if ($d -eq 4 -and $null -eq $firstD3) { $firstD3 = [math]::Round($sw.Elapsed.TotalSeconds, 1) }
    [void]$series.Add($d)
    $s = (Get-Counter '\GPU Engine(*engtype_3D)\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples
    $ti = 0.0; $tn = 0.0; $on = 0.0
    foreach ($c in $s) {
      if ($c.InstanceName -match '^pid_(\d+)_luid_0x[0-9a-f]+_0x0*([0-9a-f]+)_') {
        $id = [int]$Matches[1]; $luid = $Matches[2]
        if ($Tree -contains $id) { if ($luid -eq $Intel) { $ti += $c.CookedValue } elseif ($luid -eq $Nvidia) { $tn += $c.CookedValue } }
        elseif ($luid -eq $Nvidia) { $on += $c.CookedValue }
      }
    }
    $i += $ti; $n += $tn; $others += $on
    $b = Get-CimInstance -Namespace root\wmi BatteryStatus | Select-Object -First 1
    $bat += ($b.DischargeRate / 1000); $ac += [int][bool]$b.PowerOnline
  }
  $avg = { param($x) if ($x.Count) { [math]::Round(($x | Measure-Object -Average).Average, 2) } else { 0 } }
  $rec = [ordered]@{
    label = $Label; n = $series.Count; awakePct = [math]::Round(100 * (@($series | Where-Object { $_ -eq 1 }).Count) / $series.Count, 0)
    firstD0 = $firstD0; firstD3 = $firstD3; series = ($series -join ''); i3d = & $avg $i; nv3d = & $avg $n; othersRtx = & $avg $others
    batW = & $avg $bat; ac = & $avg $ac; at = (Get-Date).ToString('HH:mm:ss')
  }
  ($rec | ConvertTo-Json -Compress) | Add-Content $Out
}

# Wait for 20 quiet seconds of D3.
$start = Get-Date; $quiet = 0
while (((Get-Date) - $start).TotalMinutes -lt $WaitMin) {
  if ((Get-DState) -eq 4) { $quiet++ } else { $quiet = 0 }
  if ($quiet -ge 20) { break }
  Start-Sleep -Seconds 1
}
if ($quiet -lt 20) { 'never-slept' | Add-Content $Out; return }
"asleep-after-min $([math]::Round(((Get-Date) - $start).TotalMinutes, 1))" | Add-Content $Out

Watch-D 'none' 30 @(-1)

$p = $null
try {
  $p = Start-Spike $Defaults
  Set-OnTop $p $true
  Watch-D 'default-moving' 40 (Get-Tree $p.Id)
  Invoke-Probe 'still' | Out-Null
  Watch-D 'default-still' 30 (Get-Tree $p.Id)
} finally { Set-OnTop $p $false; Stop-Spike $p }

$slept = Wait-D3 120
"d3-after-default-s $slept" | Add-Content $Out

$p = $null
try {
  $p = Start-Spike "$Defaults --force_high_performance_gpu"
  Set-OnTop $p $true
  $tree = Get-Tree $p.Id
  Watch-D 'flag-moving' 40 $tree
  Invoke-Probe 'still' | Out-Null
  Watch-D 'flag-still' 60 $tree
  Invoke-Probe 'move' | Out-Null
  Set-OnTop $p $false
  $p.Refresh()
  [Win]::PostMessage($p.MainWindowHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
  Watch-D 'flag-hidden' 120 $tree
  # Is the card now awake with a loaded but hidden Signal, or does it sleep under it?
  Watch-D 'flag-hidden-later' 30 $tree
} finally { Stop-Spike $p }
$slept = Wait-D3 120
"d3-after-flag-s $slept" | Add-Content $Out
'done' | Add-Content $Out
