<#
.SYNOPSIS
  Proves Sweep deletes only folders cargo made, and exactly the folder it names (#326).

.DESCRIPTION
  Under a temp root it makes week-old target-* folders of two sorts. Some are cargo caches:
  they hold cargo's CACHEDIR.TAG or its .rustc_info.json. The rest only have the name: a git
  repo with an unpushed commit and an uncommitted file, a repo and a worktree that also hold
  cargo's marker, plain notes, and a folder tagged as a cache by some other tool.

  What isn't cargo's: the inventory doesn't list it, and a plan forged to name it, hash and
  all, is refused by the live re-check, so every file in it is still there.

  The folder named, and no other: target-a&b goes and target-a stays, target-%OS% goes and
  target-Windows_NT stays, and a cache under a root called r&d goes while the folder r beside
  that root stays. cmd used to split the first at its & and expand the second, and so deleted
  the sibling. "target-dot.", which Windows reads as target-dot, is refused.

  How it deletes (#206): junctions inside, nested or at the top, are unlinked and what they
  point at survives, also when a file in use stops the delete part way, which used to hand it
  to a robocopy /MIR that went through them. A path past 260 characters and a read-only file
  go too. A cache with a file in use fails, but keeps cargo's marker, so the next inventory
  still offers it.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/cache-folders.test.ps1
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
# Every path here is made and looked for by its \\?\ form, so "target-dot." and a path past
# 260 characters are the folders they say they are.
function L([string]$Path) { '\\?\' + $Path }
function Write-Utf8([string]$Path, [string]$Text) {
    [void][IO.Directory]::CreateDirectory((L (Split-Path -Parent $Path)))
    [IO.File]::WriteAllText((L $Path), $Text, (New-Object System.Text.UTF8Encoding $false))
}
function Exists([string]$Path) { [IO.File]::Exists((L $Path)) -or [IO.Directory]::Exists((L $Path)) }
function Set-Old([string]$Dir) {
    $week = (Get-Date).AddDays(-7)
    # The two levels Get-LastWrite reads.
    foreach ($e in @((New-Object IO.DirectoryInfo (L $Dir)).GetFileSystemInfos())) {
        if ($e.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        if ($e -is [IO.DirectoryInfo]) { foreach ($ee in $e.GetFileSystemInfos()) { if (-not ($ee.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $ee.LastWriteTime = $week } } }
        $e.LastWriteTime = $week
    }
    [IO.Directory]::SetLastWriteTime((L $Dir), $week)
}
$cargoTag = "Signature: 8a477f597d28d172789f06886806bc55`n# This file is a cache directory tag created by cargo.`n# For information about cache directory tags see https://bford.info/cachedir/`n"
# A cache as cargo leaves it. -By: which of its two markers it holds.
function New-Cache([string]$Parent, [string]$Name, [string]$By = 'tag') {
    $c = "$Parent\$Name"
    Write-Utf8 "$c\debug\deps\lib.rlib" 'x'
    if ($By -eq 'tag') { Write-Utf8 "$c\CACHEDIR.TAG" $cargoTag } else { Write-Utf8 "$c\.rustc_info.json" '{}' }
    return $c
}
function Read-Json([string]$Path) { [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json }
function CacheId([string]$Path) { "cache:$(ConvertTo-NormPath $Path)" }
# Runs the plan's items named, and returns what became of each.
function Invoke-Named($PlanPath, [string[]]$Paths, [switch]$DryRun) {
    $n = [guid]::NewGuid().ToString('N').Substring(0, 6)
    $ids = Join-Path $root "ids-$n.txt"; $rep = Join-Path $root "report-$n.json"
    Write-Utf8 $ids (($Paths | ForEach-Object { CacheId $_ }) -join "`n")
    $a = @('-Plan', $PlanPath, '-PlanHash', (Read-Json $PlanPath).planHash, '-IdsFile', $ids, '-Report', $rep)
    if ($DryRun) { $a += '-DryRun' }
    [void](Invoke-Sweep 'execute.ps1' $a)
    return @((Read-Json $rep).results | ForEach-Object { $_ })
}
function Of($List, [string]$Path) { $List | Where-Object { $_.id -eq (CacheId $Path) } | Select-Object -First 1 }

$root = Join-Path ([IO.Path]::GetTempPath()) ('sweep-caches-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $root | Out-Null
Write-Host "SWEEP cache folders test in $root" -ForegroundColor Cyan
$held = $null
try {
    $env:SWEEP_TEST_AGENTS = Join-Path $root 'agents.json'
    $env:SWEEP_TEST_ISSUES = Join-Path $root 'issues.json'
    Write-Utf8 $env:SWEEP_TEST_AGENTS '[]'
    Write-Utf8 $env:SWEEP_TEST_ISSUES '{}'

    # ------------------------------------------------------------ folders that only have the name

    function New-Repo([string]$Name) {
        $r = Join-Path $root $Name
        G $root init --quiet --initial-branch=main $r
        G $r config user.email 'sweep-test@example.invalid'
        G $r config user.name 'Sweep test'
        G $r config commit.gpgsign false
        Write-Utf8 "$r\src.txt" "never pushed`n"
        G $r add -A
        G $r commit --quiet -m 'unpushed work'
        Write-Utf8 "$r\notes.txt" "not committed`n"
        return $r
    }
    $repo = New-Repo 'target-practice'
    # The marker doesn't outweigh a .git, be it a repo's folder or a worktree's file.
    $repoMarked = New-Repo 'target-marked-repo'
    Write-Utf8 "$repoMarked\CACHEDIR.TAG" $cargoTag
    $wtMarked = Join-Path $root 'target-marked-wt'
    G $repo worktree add --quiet -b 'other' $wtMarked
    Write-Utf8 "$wtMarked\notes.txt" "not committed`n"
    Write-Utf8 "$wtMarked\.rustc_info.json" '{}'
    $plain = Join-Path $root 'target-audience'
    Write-Utf8 "$plain\notes.txt" "who it is for`n"
    $otherTool = Join-Path $root 'target-other-tool'
    Write-Utf8 "$otherTool\CACHEDIR.TAG" "Signature: 8a477f597d28d172789f06886806bc55`n# This file is a cache directory tag created by another tool.`n"
    Write-Utf8 "$otherTool\notes.txt" "not cargo's`n"
    # A cargo cache, but every tool that isn't told otherwise reads its name as target-dot.
    $dot = New-Cache $root 'target-dot'
    $dotted = New-Cache $root 'target-dot.'
    Write-Utf8 "$dotted\notes.txt" 'x'
    $notCargo = @(
        @{ path = $repo; file = 'notes.txt'; why = 'holds a \.git'; what = 'a repo with unpushed work' },
        @{ path = $repoMarked; file = 'notes.txt'; why = 'holds a \.git'; what = "a repo that also holds cargo's tag" },
        @{ path = $wtMarked; file = 'notes.txt'; why = 'holds a \.git'; what = "a worktree that also holds cargo's marker" },
        @{ path = $plain; file = 'notes.txt'; why = 'no cargo marker'; what = 'a folder with no marker' },
        @{ path = $otherTool; file = 'notes.txt'; why = 'no cargo marker'; what = "a folder with another tool's tag" },
        @{ path = $dotted; file = 'notes.txt'; why = 'ends in a dot'; what = 'a folder whose name reads as its sibling' }
    )

    # ------------------------------------------------------------ cargo's, with awkward names

    $a = New-Cache $root 'target-a'
    $ab = New-Cache $root 'target-a&b'
    $os = New-Cache $root "target-$($env:OS)"
    $pct = New-Cache $root 'target-%OS%' 'rustc'
    $busy = New-Cache $root 'target-busy'
    Write-Utf8 "$busy\debug\in-use.exe" 'x'
    $outsideBusy = Join-Path $root 'outside-busy'
    Write-Utf8 "$outsideBusy\precious.txt" "not the cache's`n"
    # Beside the file in use, and at the top, where robocopy /MIR went through it.
    foreach ($link in 'debug\linked', 'linked') { [void](New-Item -ItemType Junction -Path "$busy\$link" -Target $outsideBusy) }
    # In target-a&b: junctions at two depths and at the top, a long path, a read-only file.
    $outside = Join-Path $root 'outside'
    Write-Utf8 "$outside\precious.txt" "not the cache's`n"
    foreach ($link in 'debug\deps\linked', 'debug\linked', 'linked') { [void](New-Item -ItemType Junction -Path "$ab\$link" -Target $outside) }
    $long = "$ab\debug\deps\" + (@('a-folder-name-forty-characters-long-xxxx') * 8 -join '\') + '\deep.o'
    Write-Utf8 $long 'x'
    Write-Utf8 "$ab\debug\build\pack.idx" 'x'
    [IO.File]::SetAttributes((L "$ab\debug\build\pack.idx"), 'ReadOnly')
    # A root with an & in its name, beside a folder that is its name up to there.
    $andRoot = Join-Path $root 'r&d'
    $andCache = New-Cache $andRoot 'target-x'
    Write-Utf8 "$root\r\notes.txt" "beside r&d`n"
    foreach ($d in @($notCargo | ForEach-Object { $_.path }) + $a, $ab, $os, $pct, $dot, $busy, $andCache) { Set-Old $d }

    # ------------------------------------------------------------ the inventory

    $planPath = Join-Path $root 'plan.json'
    $andPlan = Join-Path $root 'plan-and.json'
    $r1 = Invoke-Sweep 'inventory.ps1' @('-Root', $root, '-Out', $planPath, '-SkipClaudeData')
    $r2 = Invoke-Sweep 'inventory.ps1' @('-Root', $andRoot, '-Out', $andPlan, '-SkipClaudeData')
    Check ($r1.Code -eq 0 -and $r2.Code -eq 0) 'the inventory writes both plans'
    $plan = Read-Json $planPath
    $cacheItems = @($plan.items | ForEach-Object { $_ } | Where-Object { $_.kind -eq 'cargo-cache' })
    foreach ($c in $notCargo) { Check ($null -eq (Of $cacheItems $c.path)) "$($c.what) isn't offered as a cache" }
    foreach ($c in $a, $ab, $os, $pct, $dot, $busy) { Check ((Of $cacheItems $c).verdict -in 'safe', 'review') "a cache cargo marked is: $(Split-Path -Leaf $c), $((Of $cacheItems $c).verdict)" }
    Check (@($cacheItems | Where-Object { @($_.action.command).Count }).Count -eq 0) 'no cache carries a shell command to copy'

    # ------------------------------------------------------------ a plan forged to name the rest

    $forged = Read-Json $planPath
    $model = ConvertTo-Json -InputObject (Of $cacheItems $a) -Depth 12
    $forged.items = @($cacheItems) + @($notCargo | ForEach-Object {
            $i = $model | ConvertFrom-Json
            $i.id = CacheId $_.path; $i.path = $_.path; $i.label = Split-Path -Leaf $_.path
            $i
        })
    $forged.planHash = Get-PlanHash $forged.items
    $forgedPath = Join-Path $root 'forged.json'
    Write-Utf8 $forgedPath (ConvertTo-Json -InputObject $forged -Depth 12)

    $dry = @(Invoke-Named $forgedPath @($ab, $repo) -DryRun)
    Check ((Of $dry $ab).outcome -eq 'would-run' -and (Of $dry $ab).reason -eq "delete $ab" -and (Exists $ab)) "a dry run names the folder and deletes nothing: $((Of $dry $ab).reason)"

    $held = [IO.File]::Open("$busy\debug\in-use.exe", 'Open', 'Read', 'None')
    $res = @(Invoke-Named $forgedPath (@($ab, $pct, $busy) + @($notCargo | ForEach-Object { $_.path })))
    foreach ($c in $notCargo) {
        $o = Of $res $c.path
        Check ((Exists "$($c.path)\$($c.file)") -and $o.outcome -eq 'skipped' -and $o.reason -match $c.why -and $o.reason -match 'refusing') "$($c.what) is refused, even forged safe: $($o.outcome), $($o.reason)"
    }
    Check ((Exists "$repo\.git\HEAD") -and (Exists "$repo\src.txt")) '  ...and the repo is whole, its unpushed commit too'

    Check (Exists "$dot\debug\deps\lib.rlib") '  ...and target-dot is untouched'

    # ------------------------------------------------------------ the folder named, and no other

    foreach ($c in @(
            @{ gone = $ab; stays = $a }, @{ gone = $pct; stays = $os }
        )) {
        $o = Of $res $c.gone
        Check ((-not (Exists $c.gone)) -and $o.outcome -eq 'done') "$(Split-Path -Leaf $c.gone) is deleted: $($o.outcome), $($o.reason)"
        Check ((Exists "$($c.stays)\debug\deps\lib.rlib") -and (Exists "$($c.stays)\CACHEDIR.TAG")) "  ...and $(Split-Path -Leaf $c.stays) is untouched"
    }
    Check (Exists "$outside\precious.txt") '  ...and the folder its junctions pointed at is untouched'
    $o = Of @(Invoke-Named $andPlan @($andCache)) $andCache
    Check ((-not (Exists $andCache)) -and $o.outcome -eq 'done') "a cache under r&d is deleted: $($o.outcome), $($o.reason)"
    Check (Exists "$root\r\notes.txt") '  ...and the folder r beside it is untouched'

    # ------------------------------------------------------------ one that can't all go

    $o = Of $res $busy
    Check ((Exists "$busy\debug\in-use.exe") -and $o.outcome -eq 'failed') "a cache with a file in use is reported failed: $($o.outcome), $($o.reason)"
    Check ((-not (Exists "$busy\debug\deps")) -and (Exists "$busy\CACHEDIR.TAG")) "  ...what could go went, and cargo's marker stays while the rest does"
    Check (Exists "$outsideBusy\precious.txt") '  ...and the folder its junctions pointed at is untouched'
    $held.Dispose(); $held = $null
    $again = Join-Path $root 'plan-again.json'
    [void](Invoke-Sweep 'inventory.ps1' @('-Root', $root, '-Out', $again, '-SkipClaudeData'))
    Check ($null -ne (Of @((Read-Json $again).items | ForEach-Object { $_ }) $busy)) '  ...so the next inventory still offers it'
}
finally {
    if ($held) { $held.Dispose() }
    Remove-Item Env:SWEEP_TEST_AGENTS, Env:SWEEP_TEST_ISSUES -ErrorAction SilentlyContinue
    if (-not $Keep) {
        # git's objects are read-only, and "target-dot." stops Get-ChildItem.
        $stack = New-Object System.Collections.Stack
        $stack.Push((New-Object IO.DirectoryInfo (L $root)))
        while ($stack.Count) {
            foreach ($e in $stack.Pop().GetFileSystemInfos()) {
                if ($e.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
                if ($e -is [IO.DirectoryInfo]) { $stack.Push($e) } else { [IO.File]::SetAttributes($e.FullName, 'Normal') }
            }
        }
        # More than once: a junction makes a pass throw after it is unlinked.
        foreach ($n in 1..4) { try { [IO.Directory]::Delete((L $root), $true); break } catch { } }
    }
}

Write-Host ''
if ($failures.Count) {
    Write-Host ("{0} passed, {1} FAILED" -f $passes, $failures.Count) -ForegroundColor Red
    exit 1
}
Write-Host ("{0} passed" -f $passes) -ForegroundColor Green
exit 0
