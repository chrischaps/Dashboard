<#
.SYNOPSIS
  Proves what a closed issue leaves behind goes, and only that (#300), and what phase 3 reads again
  (#302). A part of the executor's test (test-kit.ps1).

.DESCRIPTION
  A squash-merged worktree, whose HEAD a merged PR had as its head (SWEEP_TEST_MERGED), is removed;
  a commit after that head, or an uncommitted file beside it, keeps it. A claim left on origin
  after its issue closed holds nothing, and one on an open issue still keeps it. A closed issue's
  target/ built minutes ago goes, and so does one behind a dead session's lock, while its worktree
  and work stay. A cache built today goes when its dep-info names only a closed issue's idle
  worktree, or a folder that is gone; built for a worktree with a session in it, or from a main
  checkout, or naming nothing, it stays.

  Phase 3 reads less: a repo's claims and issue states are read once for all its worktrees, and
  trusted for -RepoTtlSeconds. What belongs to one worktree is still read right before it goes: a
  session that starts in a worktree, or a file written in one, after phase 1 and after phase 3 has
  read the repo, keeps that worktree. With the window at 0, an issue reopened mid-sweep keeps its
  worktree too. The report's phases say what each phase read.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/closed-work.test.ps1
#>
param([switch]$Keep)

. (Join-Path $PSScriptRoot 'test-kit.ps1')
$root = New-TestRoot 'closed-work'
try {
    $repo = New-TestRepo
    $wt = New-TestWorktrees (@(14, 32, 38, 39, 46, 47, 48) + @(52..60))
    # 46: squash-merged. Its commit never reaches main, but a merged PR's head is its HEAD.
    # 47: the same PR head, and one more commit after it, which no PR holds.
    # 48: a merged PR's head, and an uncommitted file beside it.
    $merged = [ordered]@{}
    foreach ($n in 46, 47, 48) {
        New-Commit $n "squash-merged work in $n"
        $merged[(& git -C $wt[$n] rev-parse HEAD)] = $n - 39
    }
    New-Commit 47 'after the merge' 'after.txt'
    Write-Utf8 (Join-Path $wt[48] 'notes.txt') "not committed`n"
    # 14: a live claim on an open issue. 52: a claim branch left on origin after its issue closed,
    # which no reaper cleared. Clean. 53: the same leftover claim, with unmerged work, and a fresh
    # target/.
    foreach ($n in 14, 52, 53) { New-Claim $n }
    # 38, 53 and 54: closed, unmerged work, a target/ written today.
    foreach ($n in 38, 53, 54) {
        New-Commit $n "unmerged work in $n"
        New-FreshTarget $wt[$n]
    }
    # 54: a dead session's lock as well. It used to keep the target/ whatever it said.
    Lock-Worktree 54 "claude session app-54 (pid $(Get-DeadPid))"
    # 39: locked by hand, and open.
    [void](New-OldTarget $wt[39])
    G $repo worktree lock $wt[39]
    # 55: closed, with an uncommitted file; a cache beside the repos was built from it today.
    Write-Utf8 (Join-Path $wt[55] 'notes.txt') "work in progress`n"
    # Caches written minutes ago, each with the dep-info cargo leaves, naming what they built. 32 has
    # a session in it.
    $registry = Join-Path $env:USERPROFILE '.cargo\registry\src\index.crates.io-0\serde-1.0.0\src\lib.rs'
    $cacheFor55 = New-FreshCache 'target-for-55' @((Join-Path $wt[55] 'src\main.rs'), (Join-Path $wt[55] 'src\lib.rs'), $registry)
    $cacheFor32 = New-FreshCache 'target-for-32' @((Join-Path $wt[32] 'src\main.rs'))
    $cacheForMain = New-FreshCache 'target-for-main' @((Join-Path $repo 'src\main.rs'))
    $cacheForGone = New-FreshCache 'target-for-gone' @((Join-Path $root 'a place that is gone\src\main.rs'))
    $cacheUnknown = New-FreshCache 'target-unknown' @()

    $in32 = New-Session 32 'Target test (#32)' $wt[32] 'idle'
    Set-Agents @($in32)
    Set-Issues (@(32, 38, 46, 47, 48) + @(52..60)) @(14, 39)
    Set-Merged $merged

    # ------------------------------------------------------------ #300: the rules, each as it is now

    $plan = Get-TestPlan @('-SkipClaudeData', '-SkipBranches')
    $o = Item (WtId 46)
    Check ($o.verdict -eq 'safe' -and $o.reason -match 'pull request #7' -and $o.evidence.unmergedCount -eq 1 -and $o.evidence.mergedPr.number -eq 7 -and $o.evidence.mergedPr.headRefOid -eq $o.evidence.head) "a squash-merged worktree, its HEAD a merged PR's head, is safe: $($o.verdict), $($o.reason)"
    $o = Item (WtId 47)
    Check ($o.verdict -eq 'review' -and $o.reason -match 'No merged pull request' -and $null -eq $o.evidence.mergedPr) "a commit after the merged PR's head keeps it in review: $($o.verdict), $($o.reason)"
    $o = Item (WtId 48)
    Check ($o.verdict -eq 'review' -and $o.reason -match 'uncommitted') "a merged PR's head with an uncommitted file stays in review: $($o.verdict), $($o.reason)"
    $o = Item (WtId 52)
    Check ($o.verdict -eq 'safe' -and $o.reason -match 'reap' -and $o.evidence.claim -and $o.evidence.claimLive -eq $false) "a claim left after its issue closed holds nothing: $($o.verdict), $($o.reason)"
    $o = Item (WtId 14)
    Check ($o.verdict -eq 'keep' -and $o.reason -match 'live claim' -and $o.evidence.claimLive -eq $true) "a claim on an open issue is still live: $($o.verdict), $($o.reason)"
    $o = Item (WtId 53)
    Check ($o.verdict -eq 'review' -and $o.reason -match 'not in origin/main') "unmerged work behind a leftover claim stays in review: $($o.verdict), $($o.reason)"
    $o = Item (TgId 53)
    Check ($o.verdict -eq 'safe' -and $o.reason -match 'reap' -and $o.evidence.claimLive -eq $false) "  ...and its fresh target/ is safe: $($o.verdict), $($o.reason)"
    $o = Item (TgId 38)
    Check ($o.verdict -eq 'safe' -and $o.reason -match 'closed and nothing is in its worktree' -and $o.evidence.hoursSinceWrite -lt 1 -and $o.evidence.issueClosed) "a closed issue's target/ written today is safe when nothing is in its worktree: $($o.verdict), $($o.reason)"
    $o = Item (TgId 54)
    Check ($o.verdict -eq 'safe' -and $o.evidence.locked -and $o.evidence.lockPidAlive -eq $false) "a dead session's lock no longer keeps the target/: $($o.verdict), $($o.reason)"
    Check ((Item (WtId 54)).verdict -eq 'review') '  ...while the worktree, holding unmerged work, stays in review'
    Check ((Item (TgId 39)).verdict -eq 'keep') '  ...and a lock with no pid still keeps its target/'
    $o = Item (CacheId $cacheFor55)
    Check ($o.verdict -eq 'safe' -and $o.reason -match 'built only for app-55 \(#55\)' -and $o.evidence.hoursSinceWrite -lt 1) "a cache built today for a closed issue's idle worktree is safe: $($o.verdict), $($o.reason)"
    Check (@($o.evidence.builtFor).Count -eq 1 -and $o.evidence.builtFor[0].kind -eq 'worktree' -and $null -eq $o.evidence.builtFor[0].holds) "  ...its evidence names that worktree, and not the registry crate: $(@($o.evidence.builtFor | ForEach-Object { $_.path }) -join ', ')"
    $o = Item (CacheId $cacheForGone)
    Check ($o.verdict -eq 'safe' -and $o.evidence.builtFor[0].kind -eq 'gone') "a cache built today from a folder that is gone is safe: $($o.verdict), $($o.reason)"
    $o = Item (CacheId $cacheFor32)
    Check ($o.verdict -eq 'review' -and $o.reason -match 'Claude session is open in app-32') "a cache built for a worktree with a session in it stays in review: $($o.verdict), $($o.reason)"
    $o = Item (CacheId $cacheForMain)
    Check ($o.verdict -eq 'review' -and $o.reason -match 'main checkout') "a cache built from a main checkout stays in review: $($o.verdict), $($o.reason)"
    $o = Item (CacheId $cacheUnknown)
    Check ($o.verdict -eq 'review' -and $o.reason -match 'no dep-info') "a fresh cache that names nothing stays in review: $($o.verdict), $($o.reason)"
    Test-SafeTargets

    # The honest plan's safe items run, each re-derived from live state.
    $state53 = Get-WorktreeState $wt[53]
    $ran = Invoke-Execute $plan @((WtId 46), (WtId 52), (TgId 38), (TgId 53), (TgId 54), (CacheId $cacheFor55), (CacheId $cacheForGone))
    $o = Outcome $ran (WtId 46)
    Check ((-not (Test-Path -LiteralPath $wt[46])) -and $o.outcome -eq 'done') "the squash-merged worktree is removed: $($o.outcome), $($o.reason)"
    Check ((& git -C $repo branch --list 'issue-46') -match 'issue-46') '  ...with git worktree remove, so its branch and commit are kept'
    $o = Outcome $ran (WtId 52)
    Check ((-not (Test-Path -LiteralPath $wt[52])) -and $o.outcome -eq 'done') "the worktree behind a leftover claim is removed: $($o.outcome), $($o.reason)"
    foreach ($n in 38, 53, 54) {
        $o = Outcome $ran (TgId $n)
        Check ((-not (Test-Path -LiteralPath (Join-Path $wt[$n] 'target'))) -and (Test-Path -LiteralPath (Join-Path $wt[$n] 'feature.txt')) -and $o.outcome -eq 'done') "the target/ of $n goes and its work stays: $($o.outcome), $($o.reason)"
    }
    $now = Get-WorktreeState $wt[53]
    Check (Test-SameState $now $state53) "  ...53's HEAD and status are as they were: $($now.Head.Substring(0, 8)) [$($now.Status)]"
    Check ([bool](Get-LockLine 54)) "  ...and 54's lock is left as it was, since only its target/ went"
    foreach ($c in $cacheFor55, $cacheForGone) {
        $o = Outcome $ran (CacheId $c)
        Check ((-not (Test-Path -LiteralPath $c)) -and $o.outcome -eq 'done') "the fresh cache $(Split-Path -Leaf $c) is deleted: $($o.outcome), $($o.reason)"
    }
    Check (Test-Path -LiteralPath (Join-Path $wt[55] 'notes.txt')) '  ...and the worktree it was built for keeps its uncommitted file'

    # And what still holds work, forged safe: the live re-check keeps every one.
    $cases = @(
        @{ id = (WtId 47); path = $wt[47]; why = 'No merged pull request'; what = 'a commit after the merged PR' },
        @{ id = (WtId 48); path = $wt[48]; why = 'uncommitted'; what = "an uncommitted file beside a merged PR's head" },
        @{ id = (WtId 53); path = $wt[53]; why = 'not in origin/main'; what = 'unmerged work behind a leftover claim' },
        @{ id = (CacheId $cacheFor32); path = $cacheFor32; why = 'Claude session is open'; what = 'a session in the worktree a cache was built for' },
        @{ id = (CacheId $cacheForMain); path = $cacheForMain; why = 'main checkout'; what = 'a cache built from a main checkout' },
        @{ id = (CacheId $cacheUnknown); path = $cacheUnknown; why = 'no dep-info'; what = 'a fresh cache that names nothing' }
    )
    $ran = Invoke-Execute (New-ForgedPlan) @($cases | ForEach-Object { $_.id })
    foreach ($case in $cases) {
        $o = Outcome $ran $case.id
        Check ((Test-Path -LiteralPath $case.path) -and $o.outcome -eq 'skipped' -and $o.reason -match $case.why) "$($case.what) is never removed, even forged safe: $($o.outcome), $($o.reason)"
    }

    # ------------------------------------------------------------ #302: what phase 3 reads again

    # 56, 57 and 58 are clean and closed, and the honest plan calls each safe. Phase 3 reads the
    # repo's claims and issue states once, on 56. Then, before 57 is checked, a stand-in hook
    # starts a session in 57 and writes a file in 58: a change after phase 1, and after the
    # repo was read. Each worktree's own reads must still see it.
    foreach ($n in 56..60) { Check ((Item (WtId $n)).verdict -eq 'safe') "the inventory calls app-$n safe" }
    $hookCalls = Join-Path $root 'hook-calls.txt'
    Set-Hook 'WORKTREE' @'
param([string]$Path)
Add-Content -LiteralPath $env:SWEEP_TEST_HOOK_CALLS -Value $Path
if (@(Get-Content -LiteralPath $env:SWEEP_TEST_HOOK_CALLS).Count -ne 2) { return }
if ($env:SWEEP_TEST_HOOK_SESSION) {
    $list = @(Get-Content -LiteralPath $env:SWEEP_TEST_AGENTS -Raw | ConvertFrom-Json | ForEach-Object { $_ })
    $list += [pscustomobject]@{ pid = 999997; id = 'f57f57f5'; sessionId = 'f57f57f5-0000-4000-8000-000000000057'; name = 'Started mid-sweep (#57)'; cwd = $env:SWEEP_TEST_HOOK_SESSION; kind = 'background'; status = 'busy'; startedAt = 0 }
    [IO.File]::WriteAllText($env:SWEEP_TEST_AGENTS, (ConvertTo-Json -InputObject @($list) -Depth 4), (New-Object System.Text.UTF8Encoding $false))
}
if ($env:SWEEP_TEST_HOOK_FILE) { [IO.File]::WriteAllText($env:SWEEP_TEST_HOOK_FILE, "written mid-sweep`n") }
if ($env:SWEEP_TEST_HOOK_REOPEN) {
    $map = Get-Content -LiteralPath $env:SWEEP_TEST_ISSUES -Raw | ConvertFrom-Json
    $map.($env:SWEEP_TEST_HOOK_REOPEN) = 'OPEN'
    [IO.File]::WriteAllText($env:SWEEP_TEST_ISSUES, (ConvertTo-Json -InputObject $map), (New-Object System.Text.UTF8Encoding $false))
}
'@
    $env:SWEEP_TEST_HOOK_CALLS = $hookCalls
    $env:SWEEP_TEST_HOOK_SESSION = $wt[57]
    $env:SWEEP_TEST_HOOK_FILE = Join-Path $wt[58] 'late.txt'
    $ran = Invoke-Execute $plan @((WtId 56), (WtId 57), (WtId 58)) @('-RepoTtlSeconds', '600')
    $seen = @(Get-Content -LiteralPath $hookCalls | ForEach-Object { ConvertTo-NormPath $_ })
    Check ($seen.Count -eq 3 -and $seen[0] -eq (ConvertTo-NormPath $wt[56]) -and $seen[1] -eq (ConvertTo-NormPath $wt[57])) "phase 3 takes 56 first, and the hook changes 57 and 58 after it: $($seen -join ', ')"
    $o = Outcome $ran (WtId 56)
    Check ((-not (Test-Path -LiteralPath $wt[56])) -and $o.outcome -eq 'done') "control: 56, unchanged, is removed: $($o.outcome), $($o.reason)"
    $o = Outcome $ran (WtId 57)
    Check ((Test-Path -LiteralPath $wt[57]) -and $o.outcome -eq 'skipped' -and $o.reason -match 'Claude session is open') "a session started in a worktree after phase 1 keeps it: $($o.outcome), $($o.reason)"
    $o = Outcome $ran (WtId 58)
    Check ((Test-Path -LiteralPath (Join-Path $wt[58] 'late.txt')) -and $o.outcome -eq 'skipped' -and $o.reason -match 'uncommitted') "a file written in a worktree after phase 1 keeps it: $($o.outcome), $($o.reason)"
    $phases = @($ran.Report.phases | ForEach-Object { $_ })
    $p3 = $phases | Where-Object { $_.name -eq 'worktrees' } | Select-Object -First 1
    Check ((@($phases | ForEach-Object { $_.name }) -join ',') -eq 'plan,re-check,caches,targets,project caches,worktrees,branches,sessions,report') "the report times each phase: $(@($phases | ForEach-Object { '{0} {1} ms' -f $_.name, $_.ms }) -join ', ')"
    Check ($p3.reads.claims -eq 1 -and $p3.reads.issueReads -eq 1) "phase 3 read the repo's claims and issue states once for three worktrees: claims $($p3.reads.claims), issue reads $($p3.reads.issueReads)"
    Check ($p3.reads.worktreeLists -eq 3 -and $p3.reads.processTables -eq 3 -and $p3.reads.sessionLists -eq 3 -and $p3.reads.worktreeGit -eq 3) "  ...and each worktree's HEAD and lock, git state, processes and sessions once each: $(($p3.reads.PSObject.Properties | ForEach-Object { "$($_.Name) $($_.Value)" }) -join ', ')"
    Check (@($ran.Results | Where-Object { $null -eq $_.checkMs -or $_.checkMs -gt $_.ms }).Count -eq 0 -and $ran.Report.repoTtlSeconds -eq 600) "  ...and each result says how long its re-check took: $(@($ran.Results | ForEach-Object { "$($_.checkMs) of $($_.ms) ms" }) -join ', ')"
    Set-Agents @($in32)

    # 59 and 60, with the window at 0: before 60 is checked its issue is reopened, so the
    # issue states read again on 60 find it open, and it stays.
    Remove-Item -LiteralPath $hookCalls
    Remove-Item Env:SWEEP_TEST_HOOK_SESSION, Env:SWEEP_TEST_HOOK_FILE
    $env:SWEEP_TEST_HOOK_REOPEN = '60'
    $ran = Invoke-Execute $plan @((WtId 59), (WtId 60)) @('-RepoTtlSeconds', '0')
    $o = Outcome $ran (WtId 59)
    Check ((-not (Test-Path -LiteralPath $wt[59])) -and $o.outcome -eq 'done') "control: 59 is removed: $($o.outcome), $($o.reason)"
    $o = Outcome $ran (WtId 60)
    Check ((Test-Path -LiteralPath $wt[60]) -and $o.outcome -eq 'skipped' -and $o.reason -match 'is open') "an issue reopened mid-sweep keeps its worktree once the window is up: $($o.outcome), $($o.reason)"
    $p3 = @($ran.Report.phases | ForEach-Object { $_ }) | Where-Object { $_.name -eq 'worktrees' } | Select-Object -First 1
    Check ($p3.reads.claims -eq 2 -and $p3.reads.issueReads -eq 2) "  ...the repo was read again for each worktree: claims $($p3.reads.claims), issue reads $($p3.reads.issueReads)"
}
finally { Remove-TestRoot -Keep:$Keep }
Exit-Test
