<#
.SYNOPSIS
  Proves whose lock still holds a worktree (#256), a part of the executor's test (test-kit.ps1).

.DESCRIPTION
  A lock naming a dead pid, or a pid now another program's, no longer holds a worktree: clean and
  closed it is unlocked and removed, its folder gone it is unlocked and pruned, and with unmerged
  work or an open issue the other rules still hold it, locked. A lock naming a running claude (a
  real process of that name), a lock with no pid and a lock that only resembles the form all stay,
  and so does a lock taken since the plan. Each is tried with a plan forged to call it safe.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/locks.test.ps1
#>
param([switch]$Keep)

. (Join-Path $PSScriptRoot 'test-kit.ps1')
$root = New-TestRoot 'locks'
try {
    $repo = New-TestRepo
    $wt = New-TestWorktrees (@(22..29) + 44)

    # Held by real processes: a claude.exe that runs, another program that runs, and a pid whose
    # process has exited.
    $ping = Join-Path $env:SystemRoot 'System32\PING.EXE'
    $claudeExe = Join-Path $root 'claude.exe'
    Copy-Item -LiteralPath $ping -Destination $claudeExe
    $liveClaude = Start-TestProcess $claudeExe @('-n', '600', '127.0.0.1')
    $otherProgram = Start-TestProcess $ping @('-n', '600', '127.0.0.1')
    $deadPid = Get-DeadPid
    # 22: clean and closed, its session long gone. Removed.
    Lock-Worktree 22 "claude session app-22 (pid $deadPid)"
    # 23: a claude process still holds it.
    Lock-Worktree 23 "claude session app-23 (pid $($liveClaude.Id))"
    # 24: locked by hand, with no pid. 44: resembles the form, but somebody wrote more.
    Lock-Worktree 24 'keeping this one for the demo'
    Lock-Worktree 44 "claude session app-44 (pid $deadPid) do not touch"
    # 25: its pid is alive, but it is another program now. Removed.
    Lock-Worktree 25 "claude session app-25 (pid $($otherProgram.Id))"
    # 26: its session is gone, and so is its folder. git won't prune a locked record.
    Lock-Worktree 26 "claude session app-26 (pid $deadPid)"
    & cmd.exe /c rd /s /q "$($wt[26])" 2>$null | Out-Null
    # 27: dead lock, unmerged work. 28: dead lock, issue still open. The other rules hold both.
    Lock-Worktree 27 "claude session app-27 (pid $deadPid)"
    New-Commit 27 'unmerged behind a dead lock'
    Lock-Worktree 28 "claude session app-28 (pid $deadPid)"
    # 29: no lock when planned; one is taken after the plan, below.

    Set-Agents @()
    Set-Issues (@(22..27) + 29 + 44) @(28)
    Set-Merged @{}

    # ------------------------------------------------------------ what the plan says of each

    $plan = Get-TestPlan @('-SkipClaudeData', '-SkipBranches')
    $i22 = Item (WtId 22)
    Check ($i22.verdict -eq 'safe' -and $i22.reason -match "pid $deadPid") "a clean closed worktree whose lock names a dead pid is safe: $($i22.verdict), $($i22.reason)"
    Check ($i22.evidence.locked -and $i22.evidence.lockReason -eq "claude session app-22 (pid $deadPid)" -and $i22.evidence.lockPid -eq $deadPid -and $i22.evidence.lockPidAlive -eq $false) '  ...and its evidence holds the reason, the pid and that the pid is dead'
    Check ($i22.action.note -match 'unlock') "  ...and its action says the lock goes first: $($i22.action.note)"
    $i23 = Item (WtId 23)
    Check ($i23.verdict -eq 'keep' -and $i23.reason -match 'running Claude session' -and $i23.evidence.lockPidAlive -eq $true) "a lock naming a live claude pid stays keep: $($i23.verdict), $($i23.reason)"
    $i24 = Item (WtId 24)
    Check ($i24.verdict -eq 'keep' -and $i24.reason -match 'keeping this one' -and $null -eq $i24.evidence.lockPid -and $null -eq $i24.evidence.lockPidAlive) "a lock with no pid stays keep: $($i24.verdict), $($i24.reason)"
    $i44 = Item (WtId 44)
    Check ($i44.verdict -eq 'keep' -and $null -eq $i44.evidence.lockPid) "a lock that only resembles the form stays keep: $($i44.verdict), $($i44.reason)"
    $i25 = Item (WtId 25)
    Check ($i25.verdict -eq 'safe' -and $i25.evidence.lockPidAlive -eq $false) "a lock whose pid is now another program's counts as dead: $($i25.verdict), $($i25.reason)"
    $i26 = Item (WtId 26)
    Check ($i26.verdict -eq 'safe' -and $i26.action.type -eq 'worktree-prune') "a dead lock on a folder that is gone is safe to prune: $($i26.verdict), $($i26.action.type)"
    $i27 = Item (WtId 27)
    Check ($i27.verdict -eq 'review' -and $i27.reason -match 'not in') "a dead lock with unmerged work goes to review: $($i27.verdict), $($i27.reason)"
    $i28 = Item (WtId 28)
    Check ($i28.verdict -eq 'keep' -and $i28.reason -match 'open') "a dead lock on an open issue stays keep: $($i28.verdict), $($i28.reason)"
    $i29 = Item (WtId 29)
    Check ($i29.evidence.locked -eq $false -and $null -eq $i29.evidence.lockReason) 'a worktree with no lock has no lock evidence'

    # A dry run names the unlock, and clears nothing.
    $ran = Invoke-Execute $plan @($i22.id) @('-DryRun')
    $o = Outcome $ran $i22.id
    Check ($ran.Code -eq 0 -and $o.outcome -eq 'would-run' -and $o.reason -match 'worktree unlock') "the dry run of a dead lock names the unlock: $($o.reason)"
    Check ((Get-LockLine 22) -and (Test-Path -LiteralPath $wt[22])) '  ...and the lock is still there'

    # ------------------------------------------------------------ forged safe, every one

    # 29: locked after the plan, naming a dead pid. Dead or not, the plan never showed this lock.
    Lock-Worktree 29 "claude session app-29 (pid $deadPid)"
    $ran = Invoke-Execute (New-ForgedPlan) @((@(22..29) + 44) | ForEach-Object { WtId $_ })

    # The dead locks are cleared and their worktrees go; every other lock stays, held.
    $o = Outcome $ran (WtId 22)
    Check ((-not (Test-Path -LiteralPath $wt[22])) -and $o.outcome -eq 'done' -and $o.reason -match 'unlock') "the worktree with a dead lock is unlocked and removed: $($o.outcome), $($o.reason)"
    Check ((& git -C $repo branch --list 'issue-22') -match 'issue-22') '  ...and its branch is kept'
    $o = Outcome $ran (WtId 25)
    Check ((-not (Test-Path -LiteralPath $wt[25])) -and $o.outcome -eq 'done') "the worktree whose lock pid is now another program's is removed: $($o.outcome), $($o.reason)"
    $o = Outcome $ran (WtId 26)
    Check ($o.outcome -eq 'done' -and -not (@(& git -C $repo worktree list --porcelain) -match 'app-26')) "the dead lock on a gone folder is unlocked, and its record pruned: $($o.outcome), $($o.reason)"
    foreach ($case in @(
        @{ n = 23; what = 'a lock naming a live claude'; why = 'running Claude session' },
        @{ n = 24; what = 'a lock with no pid'; why = 'keeping this one' },
        @{ n = 44; what = 'a lock that only resembles the form'; why = 'do not touch' },
        @{ n = 27; what = 'a dead lock with unmerged work'; why = 'not in' },
        @{ n = 28; what = 'a dead lock on an open issue'; why = 'open' },
        @{ n = 29; what = 'a lock taken since the plan'; why = 'locked since the plan' }
    )) {
        $o = Outcome $ran (WtId $case.n)
        Check ((Test-Path -LiteralPath $wt[$case.n]) -and (Get-LockLine $case.n)) "$($case.what) keeps its worktree and its lock, even marked safe"
        Check ($o.outcome -eq 'skipped' -and $o.reason -match $case.why) "  ...it is skipped, because: $($o.reason)"
    }
    $c = $ran.Report.counts
    Check ($c.done -eq 3 -and $c.skipped -eq 6 -and $c.failed -eq 0) "the report counts 3 done, 6 skipped and none failed (got $($c.done), $($c.skipped) and $($c.failed))"
}
finally { Remove-TestRoot -Keep:$Keep }
Exit-Test
