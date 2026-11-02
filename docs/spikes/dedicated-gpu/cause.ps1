# Controlled on/off: the Field's frame rate and Intel load, with a scratch window beside it.
. "$PSScriptRoot\lib.ps1"
$Out = "$Job\cause.jsonl"
$love = 'C:\Program Files\LOVE\love.exe'
$p = $null
function One([string]$Tag, $tree) {
  Start-Sleep -Seconds 5
  $fps = 1..4 | ForEach-Object { (Invoke-Probe 'page').frames }
  $seg = Measure-Segment $Tag 12 $tree
  $rec = [ordered]@{ tag = $Tag; at = (Get-Date).ToString('HH:mm:ss'); fps = $fps; i3d = $seg.tree3dIntel; nv3d = $seg.tree3dNv; sysI = $seg.sys3dIntel; sysN = $seg.sys3dNv; pkg = $seg.pkg }
  ($rec | ConvertTo-Json -Compress) | Add-Content $Out
  $rec | ConvertTo-Json -Compress
}
try {
  $p = Start-Spike $Defaults
  Set-OnTop $p $true
  Start-Sleep -Seconds 6
  $tree = Get-Tree $p.Id
  foreach ($round in 1, 2) {
    One "r$round-alone" $tree
    foreach ($v in 0, 1) {
      $l = Start-Process $love -ArgumentList "`"$PSScriptRoot\lovetest`"", $v -PassThru
      try { One "r$round-love-vsync$v" $tree } finally { Stop-Process -Id $l.Id -Force -ErrorAction SilentlyContinue }
      Start-Sleep -Seconds 2
    }
  }
  One 'after-alone' $tree
} finally { Set-OnTop $p $false; Stop-Spike $p }
'done' | Add-Content $Out
