<#
.SYNOPSIS
  Proves Sweep lists every build folder, and deletes each by its own path (#349).

.DESCRIPTION
  A game repo builds in engine/target as well as target/. Against a throwaway repo laid out like
  one, a worktree's engine/target is an item of its own, its bytes are left out of the worktree's
  size, and the executor deletes it and nothing beside it. A link, there or in a folder above it,
  is never followed, a tracked folder called target is never offered, and a plan forged to name
  either, a main checkout's engine/target or a folder that is only inside a worktree deletes
  nothing. A worktree that is removed takes its engine/target with it. A file cargo didn't make
  (#348) keeps the one folder it is in, and its worktree, while the target/ beside it still goes.

  Clones a folder below the root (closeout-1/app) are listed with their build output and their
  worktrees. One inside a repo, inside a worktree, behind a link or two folders down isn't.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/nested-targets.test.ps1
#>
param([switch]$Keep)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib.ps1')
$failures = New-Object System.Collections.ArrayList
$passes = 0
function Check([bool]$Ok, [string]$What) {
    if ($Ok) { $script:passes++; Write-Host "  ok    $What" -ForegroundColor Green }
    else { [void]$script:failures.Add($What); Write-Host "  FAIL  $What" -ForegroundColor Red }
}
function G([string]$Dir) {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $out = & git -C $Dir @args 2>&1
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prev
    if ($code -ne 0) { throw "git -C $Dir $($args -join ' '): $out" }
}
function Invoke-Sweep([string]$Script, [string[]]$ScriptArgs) {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot $Script) @ScriptArgs 2>&1 | ForEach-Object { "$_" }
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prev
    if ($code -ne 0) { Write-Host ($out -join "`n") -ForegroundColor DarkGray }
    return [pscustomobject]@{ Code = $code; Out = ($out -join "`n") }
}
function Write-Utf8([string]$Path, [string]$Text) {
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
    [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding $false))
}
function Read-Json([string]$Path) { [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json }
function New-Junction([string]$Link, [string]$Target) { & cmd.exe /c mklink /J "$Link" "$Target" | Out-Null }
# Build output of a known size.
function New-Target([string]$Dir, [int]$Bytes) { Write-Utf8 "$Dir\debug\out.exe" ('x' * $Bytes) }
function New-Commit([string]$Dir, [string]$Name) {
    Write-Utf8 "$Dir\$Name.txt" "$Name`n"
    G $Dir add -A
    G $Dir commit --quiet -m $Name
}

$root = Join-Path ([IO.Path]::GetTempPath()) ('sweep-nested-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $root | Out-Null
$root = (Get-Item -LiteralPath $root).FullName
Write-Host "SWEEP nested targets test in $root" -ForegroundColor Cyan
try {
    $env:SWEEP_TEST_AGENTS = Join-Path $root 'agents.json'
    $env:SWEEP_TEST_ISSUES = Join-Path $root 'issues.json'
    Write-Utf8 $env:SWEEP_TEST_AGENTS '[]'
    Write-Utf8 $env:SWEEP_TEST_ISSUES '{ "1": "CLOSED", "2": "CLOSED", "3": "CLOSED", "4": "CLOSED", "5": "CLOSED", "6": "OPEN", "7": "CLOSED", "8": "CLOSED", "10": "CLOSED" }'

    # ------------------------------------------------------------ a repo with an engine in it

    $origin = Join-Path $root 'origin.git'
    $repo = Join-Path $root 'app'
    function Set-Me([string]$Dir) { G $Dir config user.email 'sweep-test@example.invalid'; G $Dir config user.name 'Sweep test'; G $Dir config commit.gpgsign false }
    G $root init --quiet --bare --initial-branch=main $origin
    G $root clone --quiet $origin $repo
    Set-Me $repo
    Write-Utf8 "$repo\Cargo.toml" "[workspace]`n"
    Write-Utf8 "$repo\.gitignore" "/target/`n"
    Write-Utf8 "$repo\engine\Cargo.toml" "[workspace]`n"
    Write-Utf8 "$repo\engine\.gitignore" "target/`n"
    # Source that only has the name.
    Write-Utf8 "$repo\tools\Cargo.toml" "[package]`n"
    Write-Utf8 "$repo\tools\target\triple.json" "{}`n"
    G $repo add -A
    G $repo commit --quiet -m 'start'
    G $repo push --quiet origin main
    G $repo remote set-head origin main
    New-Target "$repo\engine\target" 1500

    $outside = Join-Path $root 'outside'
    Write-Utf8 "$outside\target\precious.txt" "not the worktree's`n"

    $wt = @{}
    foreach ($n in 1, 2, 3, 4, 5, 6, 7, 10) { $wt[$n] = Join-Path $root "wt\app-$n"; G $repo worktree add --quiet -b "issue-$n" $wt[$n] main }
    # 1: an unmerged commit, and both kinds of target/.
    New-Commit $wt[1] 'work'
    New-Target "$($wt[1])\target" 1000
    New-Target "$($wt[1])\engine\target" 3000
    # 2: closed and clean, so it goes whole. 3: the same, but its project keeps worktrees.
    New-Target "$($wt[2])\engine\target" 3000
    New-Target "$($wt[3])\target" 1000
    New-Target "$($wt[3])\engine\target" 3000
    # 4: its engine/target is a link. 5: its engine is, with a target/ in what it points at.
    New-Commit $wt[4] 'work'
    New-Junction "$($wt[4])\engine\target" "$outside\target"
    New-Commit $wt[5] 'work'
    [IO.Directory]::Delete("$($wt[5])\engine", $true)
    New-Junction "$($wt[5])\engine" $outside
    # 6: an open issue.
    New-Target "$($wt[6])\engine\target" 3000
    # 7: a tracked file inside engine/target, so it's nobody's to delete.
    New-Target "$($wt[7])\engine\target" 3000
    Write-Utf8 "$($wt[7])\engine\target\kept.txt" "checked in on purpose`n"
    G $wt[7] add -f 'engine/target/kept.txt'
    G $wt[7] commit --quiet -m 'a tracked file in engine/target'
    # 10: closed and clean, but with a film in engine/target (#348). Its target/ is only cargo's.
    New-Target "$($wt[10])\target" 1000
    New-Target "$($wt[10])\engine\target" 3000
    $film = "$($wt[10])\engine\target\showcase\film.mkv"
    Write-Utf8 $film ('f' * 500)

    # ------------------------------------------------------------ clones a folder down

    $clone = Join-Path $root 'closeout-1\app'
    G $root clone --quiet $origin $clone
    Set-Me $clone
    New-Target "$clone\engine\target" 2500
    $wt[8] = Join-Path $root 'closeout-1\app-8'
    G $clone worktree add --quiet -b 'issue-8' $wt[8] main
    New-Commit $wt[8] 'work'
    New-Target "$($wt[8])\engine\target" 3000
    # And what isn't one: inside a repo, inside a worktree, two folders down, or behind a link.
    G $root clone --quiet $origin (Join-Path $repo 'vendored')
    $atRoot = Join-Path $root 'app-9'
    G $repo worktree add --quiet -b 'spike' $atRoot main
    G $root clone --quiet $origin (Join-Path $atRoot 'inner')
    G $root clone --quiet $origin (Join-Path $root 'closeout-1\deep\app')
    New-Junction (Join-Path $root 'shortcut') (Join-Path $root 'closeout-1')
    New-Junction (Join-Path $root 'closeout-1\linked') $repo

    $repos = @(Get-MainRepos $root | ForEach-Object { Get-RepoLabel $_ $root } | Sort-Object)
    Check (($repos -join ', ') -ceq 'app, closeout-1/app') "the repos under the root, and one folder down, are listed once each: $($repos -join ', ')"

    # ------------------------------------------------------------ the plan

    $planPath = Join-Path $root 'plan.json'
    $targetsFor = Join-Path $root 'targets-for.txt'
    Write-Utf8 $targetsFor $wt[3]
    $inv = Invoke-Sweep 'inventory.ps1' @('-Root', $root, '-Out', $planPath, '-SkipClaudeData', '-SkipBranches', '-TargetsForFile', $targetsFor)
    Check ($inv.Code -eq 0) 'the inventory writes a plan'
    $plan = Read-Json $planPath
    $items = @($plan.items | ForEach-Object { $_ })
    function Item([string]$Kind, [string]$Path) { $items | Where-Object { $_.id -ceq "${Kind}:$(ConvertTo-NormPath $Path)" } | Select-Object -First 1 }
    function TargetId([string]$Path) { "worktree-target:$(ConvertTo-NormPath $Path)" }

    $w = Item 'worktree' $wt[1]
    $r = Item 'worktree-target' "$($wt[1])\target"
    $e = Item 'worktree-target' "$($wt[1])\engine\target"
    Check ($e -and $e.verdict -eq 'safe' -and $e.sizeBytes -eq 3000 -and $e.label -ceq 'app-1/engine/target') "a worktree's engine/target is its own item: $($e.verdict), $($e.label), $($e.sizeBytes) bytes"
    Check ($r -and $r.verdict -eq 'safe' -and $r.sizeBytes -eq 1000 -and $r.label -ceq 'app-1/target') "  ...beside its target/: $($r.verdict), $($r.label), $($r.sizeBytes) bytes"
    Check ($w.verdict -eq 'review' -and $w.sizeBytes -lt 1000 -and $w.evidence.targetBytes -eq 4000) "  ...and the worktree's size leaves out both: $($w.sizeBytes) bytes, $($w.evidence.targetBytes) in targets"
    Check (-not (Item 'worktree-target' "$($wt[1])\tools\target")) '  ...and a tracked folder called target is no item'
    $w = Item 'worktree' $wt[2]
    Check ($w.verdict -eq 'safe' -and $w.sizeBytes -ge 3000 -and -not (Item 'worktree-target' "$($wt[2])\engine\target")) "a safe worktree keeps its engine/target in its own size: $($w.sizeBytes) bytes"
    Check ((Item 'worktree-target' "$($wt[3])\target").verdict -eq 'safe' -and (Item 'worktree-target' "$($wt[3])\engine\target").verdict -eq 'safe') 'a safe worktree asked for by its build output lists both'
    $o = Item 'worktree-target' "$($wt[4])\engine\target"
    Check (-not $o -or $o.verdict -eq 'keep') "an engine/target that is a link is never offered: $($o.verdict) $($o.reason)"
    Check ($o -and $o.evidence.foreignCount -eq 0) "  ...and what the link leads to isn't read as its own: $($o.evidence.foreignCount) file(s)"
    $o = Item 'worktree-target' "$($wt[5])\engine\target"
    Check (-not $o -or $o.verdict -eq 'keep') "nor one inside an engine that is a link: $($o.verdict) $($o.reason)"
    $o = Item 'worktree-target' "$($wt[6])\engine\target"
    Check ($o.verdict -eq 'review' -and $o.reason -match 'is open') "an open issue's engine/target waits for a yes: $($o.verdict), $($o.reason)"
    Check (-not (Item 'worktree-target' "$($wt[7])\engine\target") -and (Item 'worktree' $wt[7]).sizeBytes -ge 3000) "one holding a tracked file is no item, and stays in the worktree's size: $((Item 'worktree' $wt[7]).sizeBytes) bytes"

    $w = Item 'worktree' $wt[10]
    $r = Item 'worktree-target' "$($wt[10])\target"
    $o = Item 'worktree-target' "$($wt[10])\engine\target"
    Check ($w.verdict -eq 'review' -and $w.reason -match 'engine/target/showcase/film\.mkv') "a film in engine/target holds a finished worktree: $($w.verdict), $($w.reason)"
    Check ($o.verdict -eq 'keep' -and $o.reason -match 'showcase/film\.mkv') "  ...and that folder: $($o.verdict), $($o.reason)"
    Check ($r.verdict -eq 'safe') "  ...but not the target/ beside it: $($r.verdict), $($r.reason)"

    $o = Item 'repo-target' "$clone\engine\target"
    Check ($o -and $o.verdict -eq 'review' -and $o.sizeBytes -eq 2500 -and $o.label -ceq 'closeout-1/app/engine/target') "a clone one folder down is listed with its engine/target, by where it is: $($o.label), $($o.sizeBytes) bytes"
    Check ((Item 'repo-target' "$repo\engine\target").label -ceq 'app/engine/target') "  ...and a clone at the root is named as before: $((Item 'repo-target' "$repo\engine\target").label)"
    $o = Item 'worktree-target' "$($wt[8])\engine\target"
    Check ((Item 'worktree' $wt[8]).verdict -eq 'review' -and $o.verdict -eq 'safe') "  ...and its worktrees follow the same rules: $($o.verdict), $($o.reason)"
    Check (@($items.id | Sort-Object -Unique).Count -eq $items.Count) "no item is listed twice ($($items.Count) items)"

    # ------------------------------------------------------------ the forged plan

    # Every item marked safe, and six aimed where nothing may be deleted. The hash matches.
    $forged = Read-Json $planPath
    $aim = @{
        "$repo\engine\target" = "a main checkout's engine/target"
        "$($wt[1])\tools\target" = 'a tracked folder called target'
        "$($wt[7])\engine\target" = 'an engine/target holding a tracked file'
        "$($wt[1])\engine" = "a folder of a worktree that isn't a target/"
        "$($wt[4])\engine\target" = 'an engine/target that is a link'
        "$($wt[5])\engine\target" = 'an engine/target inside a link'
    }
    $forgedItems = @($forged.items | Where-Object { $_.id -notin @($aim.Keys | ForEach-Object { TargetId $_ }) })
    foreach ($p in $aim.Keys) {
        $f = $e | ConvertTo-Json -Depth 12 | ConvertFrom-Json
        $f.id = TargetId $p; $f.path = $p; $f.label = 'forged'
        $inWt = $wt.Values | Where-Object { Test-PathWithin $p $_ } | Select-Object -First 1
        if ($inWt) { $f.evidence.head = (& git -C $inWt rev-parse HEAD) }
        $forgedItems += $f
    }
    $forged.items = $forgedItems
    $forged.planHash = Get-PlanHash $forgedItems
    $forgedPath = Join-Path $root 'forged.json'
    Write-Utf8 $forgedPath (ConvertTo-Json -InputObject $forged -Depth 20)
    function Invoke-Named([string]$PlanPath, [string[]]$Ids) {
        $n = [guid]::NewGuid().ToString('N').Substring(0, 6)
        $idsFile = Join-Path $root "ids-$n.txt"; $rep = Join-Path $root "report-$n.json"
        Write-Utf8 $idsFile ($Ids -join "`n")
        [void](Invoke-Sweep 'execute.ps1' @('-Plan', $PlanPath, '-PlanHash', (Read-Json $PlanPath).planHash, '-IdsFile', $idsFile, '-Report', $rep))
        return @((Read-Json $rep).results | ForEach-Object { $_ })
    }
    $res = Invoke-Named $forgedPath @($aim.Keys | ForEach-Object { TargetId $_ })
    foreach ($p in $aim.Keys) {
        $o = $res | Where-Object { $_.id -eq (TargetId $p) } | Select-Object -First 1
        Check ($o.outcome -eq 'skipped' -and (Test-Path -LiteralPath $p)) "$($aim[$p]) is never deleted, even forged safe: $($o.outcome), $($o.reason)"
    }
    Check (Test-Path -LiteralPath "$outside\target\precious.txt") '  ...and what the links point at is untouched'

    # ------------------------------------------------------------ the honest one

    $both = @("$($wt[1])\target", "$($wt[1])\engine\target")
    $rest = @("$($wt[3])\target", "$($wt[3])\engine\target", "$($wt[6])\engine\target", "$($wt[8])\engine\target", "$($wt[10])\target")
    $gone = Join-Path $wt[2] 'engine\target'
    $res = Invoke-Named $planPath (@(@($both + $rest) | ForEach-Object { TargetId $_ }) + "worktree:$(ConvertTo-NormPath $wt[2])")
    foreach ($p in $both + $rest) {
        $o = $res | Where-Object { $_.id -eq (TargetId $p) } | Select-Object -First 1
        Check ($o.outcome -eq 'done' -and -not (Test-Path -LiteralPath $p)) "$($o.label) is deleted by its own path: $($o.outcome), $($o.reason)"
    }
    Check (Test-Path -LiteralPath $film) '  ...and the film in the engine/target beside one of them is still there'
    foreach ($n in 1, 3, 6, 8, 10) {
        Check ((Test-Path -LiteralPath "$($wt[$n])\engine\Cargo.toml") -and -not (& git -C $wt[$n] status --porcelain)) "  ...and worktree $n and its engine are as they were"
    }
    $o = $res | Where-Object { $_.kind -eq 'worktree' } | Select-Object -First 1
    Check ($o.outcome -eq 'done' -and -not (Test-Path -LiteralPath $wt[2])) "a removed worktree takes its engine/target with it: $($o.outcome), $($o.reason)"
    Check (Test-Path -LiteralPath "$clone\engine\target\debug\out.exe") "the clone's own engine/target is still there"
}
finally {
    Remove-Item Env:SWEEP_TEST_AGENTS, Env:SWEEP_TEST_ISSUES -ErrorAction SilentlyContinue
    if (-not $Keep) {
        # Links first, each alone, then the rest: git's objects are read-only.
        $links = New-Object System.Collections.ArrayList
        $stack = New-Object System.Collections.Stack
        $stack.Push((New-Object IO.DirectoryInfo $root))
        while ($stack.Count) {
            foreach ($f in $stack.Pop().GetFileSystemInfos()) {
                if ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) { [void]$links.Add($f.FullName) }
                elseif ($f -is [IO.DirectoryInfo]) { $stack.Push($f) }
                else { [IO.File]::SetAttributes($f.FullName, 'Normal') }
            }
        }
        foreach ($l in $links) { [IO.Directory]::Delete($l, $false) }
        [IO.Directory]::Delete($root, $true)
    }
}

Write-Host ''
if ($failures.Count) {
    Write-Host ("{0} passed, {1} FAILED" -f $passes, $failures.Count) -ForegroundColor Red
    exit 1
}
Write-Host ("{0} passed" -f $passes) -ForegroundColor Green
exit 0
