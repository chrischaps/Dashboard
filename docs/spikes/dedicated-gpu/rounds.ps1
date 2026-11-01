# Alternating rounds: nothing running, Signal on Intel, Signal on the RTX, and (visible only) the
# bundle from before #233. Machine load swings, so only alternation makes the arms comparable.
param([int]$Rounds = 3, [int]$Sample = 24, [int]$Settle = 15)
. "$PSScriptRoot\lib.ps1"
$Out = "$Job\rounds.jsonl"
$Dist = "$Repo\apps\web\dist"
$Old = "$Job\dist-before-233"
$Cur = "$Job\dist-current"
if (-not (Test-Path $Cur)) { Copy-Item -Recurse $Dist $Cur }

function Set-Bundle([string]$From) {
  Remove-Item -Recurse -Force $Dist
  Copy-Item -Recurse $From $Dist
}

function Write-Seg($round, $arm, $seg, $extra) {
  $rec = [ordered]@{ round = $round; arm = $arm; at = (Get-Date).ToString('HH:mm:ss'); seg = $seg; extra = $extra }
  ($rec | ConvertTo-Json -Depth 6 -Compress) | Add-Content $Out
}

function Run-Shell($round, $arm, $browserArgs, [bool]$VisibleOnly) {
  $wait = Wait-D3 20
  $p = $null
  try {
    $p = Start-Spike $browserArgs
    Set-OnTop $p $true
    Start-Sleep -Seconds $Settle
    $tree = Get-Tree $p.Id
    $page = Invoke-Probe 'page'
    $gpu = Invoke-Probe 'gpu'
    Write-Seg $round $arm (Measure-Segment 'moving' $Sample $tree) @{ d3WaitS = $wait; page = $page; gl = $gpu.glRenderer; gpuPid = $gpu.gpuPid }
    if ($VisibleOnly) { return }

    $still = Invoke-Probe 'still'
    Start-Sleep -Seconds $Settle
    Write-Seg $round $arm (Measure-Segment 'still' $Sample $tree) @{ running = $still.running }
    Invoke-Probe 'move' | Out-Null

    Set-OnTop $p $false
    $p.Refresh()
    [Win]::PostMessage($p.MainWindowHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null  # WM_CLOSE: hide to tray
    Start-Sleep -Seconds $Settle
    $page2 = Invoke-Probe 'page'
    Write-Seg $round $arm (Measure-Segment 'hidden' $Sample $tree) @{ page = $page2 }
  } finally {
    Stop-Spike $p
  }
}

try {
  for ($i = 1; $i -le $Rounds; $i++) {
    $wait = Wait-D3 20
    Write-Seg $i 'none' (Measure-Segment 'none' $Sample @(-1)) @{ d3WaitS = $wait }
    $order = if ($i % 2) { 'default', 'flag' } else { 'flag', 'default' }
    foreach ($a in $order) {
      $extra = if ($a -eq 'flag') { ' --force_high_performance_gpu' } else { '' }
      Run-Shell $i $a "$Defaults$extra" $false
    }
    Set-Bundle $Old
    Run-Shell $i 'before233' $Defaults $true
    Set-Bundle $Cur
  }
} finally {
  Set-Bundle $Cur
}
'done' | Add-Content $Out
