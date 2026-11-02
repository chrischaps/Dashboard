# How fast does the Field actually draw, and on what, with Fishbowl (or anything else) running?
param([string]$Tag = 'now', [string]$Extra = '')
. "$PSScriptRoot\lib.ps1"
$Out = "$Job\fps.jsonl"
$p = $null
try {
  $p = Start-Spike "$Defaults$Extra"
  Set-OnTop $p $true
  Start-Sleep -Seconds 6
  $tree = Get-Tree $p.Id
  $fps = 1..6 | ForEach-Object { (Invoke-Probe 'page').frames }
  $gpu = Invoke-Probe 'gpu'
  $seg = Measure-Segment 'moving' 14 $tree
  $fps2 = 1..3 | ForEach-Object { (Invoke-Probe 'page').frames }
  $love = @(Get-Process love -ErrorAction SilentlyContinue | ForEach-Object { "$($_.ProcessName):$($_.MainWindowTitle)" })
  $rec = [ordered]@{ tag = $Tag; at = (Get-Date).ToString('HH:mm:ss'); extra = $Extra; fps = $fps; fps2 = $fps2; gl = $gpu.glRenderer; i3d = $seg.tree3dIntel; nv3d = $seg.tree3dNv; sysI = $seg.sys3dIntel; sysN = $seg.sys3dNv; cardW = $seg.cardW; love = $love }
  ($rec | ConvertTo-Json -Depth 4 -Compress) | Add-Content $Out
  $rec | ConvertTo-Json -Depth 4 -Compress
} finally { Set-OnTop $p $false; Stop-Spike $p }
