<#
.SYNOPSIS
  Proves Sweep never deletes the one copy of a file git can't see: what git ignores (#324), and
  what is in a target/ that cargo didn't make (#348). A part of the executor's test (test-kit.ps1).

.DESCRIPTION
  Git-ignored files: an ignored .env or folder of renders holds a clean, closed worktree at review,
  by name, and a plan forged to call it safe deletes neither. Build output, an empty folder and an
  unchanged copy of the main checkout's .claude/settings.local.json hold nothing. An .env that
  appears after the plan, or after phase 1, keeps the worktree.

  Files cargo didn't make: a film in a closed worktree's target/, or in its engine/target, holds
  the worktree at review and the target/ at keep, by name and size, and one in a cache keeps the
  cache. A plan forged to call them safe is refused. A film that appears after the plan, or after
  phase 1, is still seen. A target/ with only cargo's output, doc/, tmp/ and two triples in it,
  still goes. foreign-files.test.ps1 proves the layout itself.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/held-files.test.ps1
#>
param([switch]$Keep)

. (Join-Path $PSScriptRoot 'test-kit.ps1')
$root = New-TestRoot 'held-files'
try {
    $repo = New-TestRepo
    $wt = New-TestWorktrees (@(61..67) + @(71..76))
    function Add-File([int]$N, [string]$Rel, [string]$Text = 'x') { Write-Utf8 (Join-Path $wt[$N] $Rel) $Text }

    # #324: clean and closed, each holding only what git ignores.
    # 61: an .env and a render. 63 and 64 are empty until an .env appears after the plan, below.
    Add-File 61 '.env' "KEY=only-here`n"
    Add-File 61 'renders\shot.png'
    # 62: every kind of build output, one in a folder whose name has a space, and an empty folder.
    foreach ($f in 'target\debug\app.exe', 'node_modules\a\index.js', 'tools\__pycache__\a.pyc', 'docs\book\index.html', 'my app\node_modules\b.js') { Add-File 62 $f }
    New-Item -ItemType Directory -Path (Join-Path $wt[62] 'renders') | Out-Null
    # 65: the main checkout's settings, unchanged. 66: changed here, beside a book/ no book.toml made.
    Add-File 65 '.claude\settings.local.json' "{ `"permissions`": {} }`n"
    Add-File 66 '.claude\settings.local.json' "{ `"permissions`": { `"allow`": [] } }`n"
    Add-File 66 'book\chapter-one.txt'
    # 67: git can't read its index, so nothing says what it holds.
    [IO.File]::WriteAllText((& git -C $wt[67] rev-parse --path-format=absolute --git-path index), 'not an index')

    # #348: clean and closed, each with a target/ git ignores. foreign-files.test.ps1 has the
    # layout's every case; these are what the plan and the executor make of it.
    # 71: a film beside cargo's own output. 72: a take in the engine's nested target/.
    Add-File 71 'target\debug\deps\lib.rlib'
    Add-File 71 'target\showcase\orrery.mkv' ('f' * 5000)
    Add-File 71 'target\showcase\notes.txt' 'takes'
    Add-File 72 'engine\target\release\deps\lib.rlib'
    Add-File 72 'engine\target\showcase\take.wav'
    # 73: only cargo's, with docs, test output, a wasm and an Android triple, and a target folder in it.
    foreach ($f in '.rustc_info.json', 'debug\.fingerprint\a\dep', 'debug\app.exe', 'debug\app.d', 'doc\app\index.html', 'tmp\shot.png', 'worklet\.rustc_info.json',
        'worklet\worklet\.fingerprint\a\dep', 'wasm32-unknown-unknown\web-release\.fingerprint\a\dep', 'wasm32-unknown-unknown\web-release\app.wasm',
        'aarch64-linux-android\debug\.fingerprint\a\dep', 'aarch64-linux-android\debug\libapp.so') { Add-File 73 "target\$f" }
    # 74: the same, unmerged, so only its target/ goes. 75: like 71, but the film appears after
    # phase 1. 76: unmerged, and its film appears after the plan.
    foreach ($n in 74, 76) { New-Commit $n "unmerged work in $n" }
    foreach ($n in 74, 75, 76) { Add-File $n 'target\debug\app.exe'; Add-File $n 'target\doc\app\index.html' }
    # Two caches: one with a film in it, and one that gets its film after phase 1.
    $cacheFilm = New-FreshCache 'target-film' @((Join-Path $root 'a place that is gone\src\main.rs'))
    Write-Utf8 (Join-Path $cacheFilm 'showcase\canopy.mov') 'film'
    $cacheLate = New-FreshCache 'target-late' @((Join-Path $root 'a place that is gone\src\main.rs'))
    # Another main checkout, with a film in its target/ that `cargo clean` would delete.
    $studio = Join-Path $root 'studio'
    G $root init --quiet --initial-branch=main $studio
    Write-Utf8 (Join-Path $studio '.gitignore') "/target/`n"
    foreach ($f in 'debug\app.exe', 'showcase\canopy.mkv') { Write-Utf8 (Join-Path $studio "target\$f") 'x' }

    Set-Agents @()
    Set-Issues (@(61..67) + @(71..76)) @()
    Set-Merged @{}
    $plan = Get-TestPlan @('-SkipClaudeData', '-SkipBranches')
    $forged = New-ForgedPlan

    # ------------------------------------------------------------ #324: what git ignores

    $i61 = Item (WtId 61)
    Check ($i61.verdict -eq 'review' -and $i61.reason -match '\.env' -and $i61.reason -match 'renders/' -and $i61.evidence.dirtyCount -eq 0 -and $i61.evidence.ignoredCount -eq 2) "an ignored .env and a render hold a clean, closed worktree at review, by name: $($i61.verdict), $($i61.reason)"
    $i62 = Item (WtId 62)
    Check ($i62.verdict -eq 'safe' -and $i62.evidence.ignoredCount -eq 0) "one that ignores only build output and an empty folder is safe: $($i62.verdict), $($i62.reason) [$(@($i62.evidence.ignoredSample) -join ', ')]"
    foreach ($n in 63, 64) { Check ((Item (WtId $n)).verdict -eq 'safe') "app-$n is safe before its .env appears" }
    $i65 = Item (WtId 65)
    Check ($i65.verdict -eq 'safe') "an unchanged copy of the main checkout's settings.local.json holds nothing: $($i65.verdict), $($i65.reason)"
    $i66 = Item (WtId 66)
    Check ($i66.verdict -eq 'review' -and $i66.reason -match 'settings\.local\.json' -and $i66.reason -match 'book/') "a changed one does, and so does a book/ with no book.toml beside it: $($i66.verdict), $($i66.reason)"
    $i67 = Item (WtId 67)
    Check ($i67.verdict -eq 'review' -and $null -eq $i67.evidence.ignoredCount) "a worktree git can't read is held: $($i67.verdict), $($i67.reason)"
    $facts = [pscustomobject]@{
        locked = $false; lock = $null; usedBy = @(); liveSessions = @(); sessionsKnown = $true; claimsKnown = $true; claim = $null; prunable = $false
        issueNumber = 1; issue = [pscustomobject]@{ closed = $true; state = 'CLOSED' }; mergedPr = $null; mergedPrKnown = $null; defaultRef = 'origin/main'
        git = [pscustomobject]@{ exists = $true; head = 'a'; dirtyCount = 0; ignoredCount = $null; ignoredSample = @(); foreignCount = 0; unmergedCount = 0 }
    }
    $v = Get-WorktreeVerdict $facts
    Check ($v[0] -eq 'review' -and $v[1] -match 'ignores') "an ignored count that wasn't read is never safe: $($v[0]), $($v[1])"
    $facts.git.ignoredCount = 0; $facts.git.foreignCount = $null
    $v = Get-WorktreeVerdict $facts
    Check ($v[0] -eq 'review' -and $v[1] -match "Couldn't read all of its build folders") "nor is a target/ that couldn't be read through (#348): $($v[0]), $($v[1])"

    # Forged safe, 61, 66 and 67 stay, and so do their files.
    $ran = Invoke-Execute $forged @((WtId 61), (WtId 66), (WtId 67))
    $o = Outcome $ran (WtId 61)
    Check ((Test-Path -LiteralPath (Join-Path $wt[61] '.env')) -and (Test-Path -LiteralPath (Join-Path $wt[61] 'renders\shot.png')) -and $o.outcome -eq 'skipped' -and $o.reason -match '\.env') "forged safe, the .env and the render stay: $($o.outcome), $($o.reason)"
    foreach ($n in 66, 67) { $o = Outcome $ran (WtId $n); Check ((Test-Path -LiteralPath $wt[$n]) -and $o.outcome -eq 'skipped') "forged safe, app-$n stays: $($o.outcome), $($o.reason)" }

    # The honest plan. 63's .env appears before the sweep starts, so phase 1 sees it. 64's appears
    # after phase 1, as phase 3 comes to it.
    Add-File 63 '.env' "KEY=late`n"
    Set-Hook 'WORKTREE' @'
param([string]$Path)
if ($Path -match 'app-64') { [IO.File]::WriteAllText((Join-Path $Path '.env'), "written mid-sweep`n") }
'@
    $ran = Invoke-Execute $plan @((WtId 62), (WtId 63), (WtId 64), (WtId 65))
    Clear-Hooks
    foreach ($n in 62, 65) { $o = Outcome $ran (WtId $n); Check ((-not (Test-Path -LiteralPath $wt[$n])) -and $o.outcome -eq 'done') "control: app-$n is removed: $($o.outcome), $($o.reason)" }
    $o = Outcome $ran (WtId 63)
    Check ((Test-Path -LiteralPath (Join-Path $wt[63] '.env')) -and $o.outcome -eq 'skipped' -and $o.reason -match '\.env') "an .env that appears after the plan keeps the worktree: $($o.outcome), $($o.reason)"
    $o = Outcome $ran (WtId 64)
    Check ((Test-Path -LiteralPath (Join-Path $wt[64] '.env')) -and $o.outcome -eq 'skipped' -and $o.reason -match '\.env') "one that appears after phase 1 does too: $($o.outcome), $($o.reason)"

    # ------------------------------------------------------------ #348: what cargo didn't make

    $i71 = Item (WtId 71); $t71 = Item (TgId 71)
    Check ($i71.verdict -eq 'review' -and $i71.reason -match 'target/showcase/orrery\.mkv' -and $i71.evidence.ignoredCount -eq 0 -and $i71.evidence.foreignCount -eq 2) "a closed worktree whose target/ holds a film is at review, and the reason names it: $($i71.reason)"
    Check ($t71.verdict -eq 'keep' -and $t71.reason -match "2 file\(s\) cargo didn't make \(5 KB\): showcase/orrery\.mkv" -and $t71.evidence.foreignBytes -eq 5005 -and $t71.evidence.foreignSample[0] -eq 'showcase/orrery.mkv') "  ...and its target/ is kept, the film first and the size told: $($t71.reason)"
    $i72 = Item (WtId 72)
    Check ($i72.verdict -eq 'review' -and $i72.reason -match 'engine/target/showcase/take\.wav') "a take in engine/target holds its worktree too: $($i72.reason)"
    $i73 = Item (WtId 73)
    Check ($i73.verdict -eq 'safe' -and $i73.evidence.foreignCount -eq 0) "a target/ with only cargo's output, doc/, tmp/ and two triples in it, is safe: $($i73.verdict), $($i73.reason) [$(@($i73.evidence.foreignSample) -join ', ')]"
    foreach ($n in 74, 76) { Check ((Item (WtId $n)).verdict -eq 'review' -and (Item (TgId $n)).verdict -eq 'safe') "the target/ of app-$n, unmerged, is safe while only cargo's is in it" }
    Check ((Item (WtId 75)).verdict -eq 'safe') 'app-75 is safe before its film appears'
    $filmId = CacheId $cacheFilm; $lateId = CacheId $cacheLate
    Check ((Item $filmId).verdict -eq 'keep' -and (Item $filmId).reason -match 'showcase/canopy\.mov' -and (Item $lateId).verdict -eq 'safe') "a cache with a film in it is kept: $((Item $filmId).reason)"
    $studioTarget = Item (RepoTargetId (Join-Path $studio 'target'))
    Check ($studioTarget.verdict -eq 'keep' -and $studioTarget.reason -match 'showcase/canopy\.mkv' -and $studioTarget.reason -match 'would delete them too') "a main checkout with a film in its target/ isn't told to cargo clean it: $($studioTarget.reason)"
    Test-SafeTargets

    # Forged safe, by id, so nothing but the live check stands between.
    $ran = Invoke-Execute $forged @((WtId 71), (TgId 71), (WtId 72), $filmId)
    foreach ($case in @(
        @{ id = (WtId 71); file = (Join-Path $wt[71] 'target\showcase\orrery.mkv'); why = 'showcase/orrery\.mkv'; what = 'a worktree with a film in its target/' },
        @{ id = (TgId 71); file = (Join-Path $wt[71] 'target\debug\deps\lib.rlib'); why = 'Now keep: .+showcase/orrery\.mkv'; what = 'that target/ on its own' },
        @{ id = (WtId 72); file = (Join-Path $wt[72] 'engine\target\showcase\take.wav'); why = 'engine/target/showcase/take\.wav'; what = 'a worktree with a take in engine/target' },
        @{ id = $filmId; file = (Join-Path $cacheFilm 'showcase\canopy.mov'); why = 'Now keep: .+showcase/canopy\.mov'; what = 'a cache with a film in it' }
    )) {
        $o = Outcome $ran $case.id
        Check ((Test-Path -LiteralPath $case.file) -and $o.outcome -eq 'skipped' -and $o.reason -match $case.why) "forged safe, $($case.what) is refused whole: $($o.outcome), $($o.reason)"
    }

    # The honest plan. 76's film appears before the sweep starts. 75's and the cache's appear after
    # phase 1 passed them, as phase 2 comes to each folder: the last look has to see them.
    Add-File 76 'target\showcase\late.mov'
    Set-Hook 'FOLDER' @'
param([string]$Path)
if ($Path -notmatch 'app-75|target-late') { return }
[void][IO.Directory]::CreateDirectory((Join-Path $Path 'showcase'))
[IO.File]::WriteAllText((Join-Path $Path 'showcase\late.mov'), 'film')
'@
    $ran = Invoke-Execute $plan @((WtId 73), (TgId 74), (WtId 75), (TgId 76), $lateId)
    $o = Outcome $ran (WtId 73)
    Check ((-not (Test-Path -LiteralPath $wt[73])) -and $o.outcome -eq 'done') "control: the worktree with only cargo's output is removed: $($o.outcome), $($o.reason)"
    $o = Outcome $ran (TgId 74)
    Check ((-not (Test-Path -LiteralPath (Join-Path $wt[74] 'target'))) -and (Test-Path -LiteralPath (Join-Path $wt[74] 'feature.txt')) -and $o.outcome -eq 'done') "control: a target/ with only cargo's output goes, and its worktree stays: $($o.outcome), $($o.reason)"
    $o = Outcome $ran (WtId 75)
    Check ((Test-Path -LiteralPath (Join-Path $wt[75] 'target\showcase\late.mov')) -and $o.outcome -eq 'skipped' -and $o.reason -match 'target/showcase/late\.mov') "a film that appears after phase 1 keeps the worktree and its target/: $($o.outcome), $($o.reason)"
    $o = Outcome $ran (TgId 76)
    Check ((Test-Path -LiteralPath (Join-Path $wt[76] 'target\showcase\late.mov')) -and $o.outcome -eq 'skipped' -and $o.reason -match 'showcase/late\.mov') "one that appears after the plan keeps a target/: $($o.outcome), $($o.reason)"
    $o = Outcome $ran $lateId
    Check ((Test-Path -LiteralPath (Join-Path $cacheLate 'showcase\late.mov')) -and $o.outcome -eq 'skipped' -and $o.reason -match 'showcase/late\.mov') "one that appears after phase 1 keeps a cache: $($o.outcome), $($o.reason)"
}
finally { Remove-TestRoot -Keep:$Keep }
Exit-Test
