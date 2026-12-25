<#
.SYNOPSIS
  Proves which old target/ a kept worktree gives up (#254), a part of the executor's test
  (test-kit.ps1).

.DESCRIPTION
  A worktree with unmerged commits, one with uncommitted files and one tied to no issue each stay
  as they are, with a separate safe item for the target/, whose deletion leaves HEAD, branch,
  status and work unchanged and follows no junction out. A live session, a running process (named
  on its command line, or only by its image, as `cargo run` leaves it), a lock, a claim, a tracked
  file, a target/ git doesn't ignore, a link, an open or unreadable issue, or a write in the last
  day each mean no safe item, and a plan forged to call any of them safe still deletes nothing.
  Nor can a forged path reach a main checkout or another folder, and a session that starts after
  the plan stops the delete.

  A week settles it (#350): a claimed worktree, one on an open issue and one whose issue can't be
  read stay, and their target/ is safe once nobody has written to it for 10 days.

  A clean, closed worktree's target/ is an item only when it is asked for (#277), and goes though
  it was built today.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/kept-targets.test.ps1
#>
param([switch]$Keep)

. (Join-Path $PSScriptRoot 'test-kit.ps1')
$root = New-TestRoot 'kept-targets'
try {
    $repo = New-TestRepo
    $wt = New-TestWorktrees (@(11, 14) + @(30..37) + @(39..43) + 45 + @(81..83))
    # 50 and 51: tied to no issue.
    $wt[50] = New-UntiedWorktree 'app-spike'
    $wt[51] = New-UntiedWorktree 'app-sketch'
    $outside = Join-Path $root 'outside'
    Write-Utf8 (Join-Path $outside 'precious.txt') "not the worktree's`n"

    # 11: clean and closed, so its target/ goes with it.
    New-FreshTarget $wt[11]
    # 30: an unmerged commit, and a target/ with a junction in it that points outside.
    New-Commit 30 'unmerged work in 30'
    $t30 = New-OldTarget $wt[30]
    New-Junction (Join-Path $t30 'debug\deps\linked') $outside
    (Get-Item -LiteralPath (Join-Path $t30 'debug\deps')).LastWriteTime = (Get-Date).AddDays(-7)
    # 31: an uncommitted file.
    Write-Utf8 (Join-Path $wt[31] 'notes.txt') "work in progress`n"
    [void](New-OldTarget $wt[31])
    [void](New-OldTarget $wt[50])
    # 32: a Claude session is in it. 33: a process names its target/ on its command line. 34: a
    # process runs from its target/, with a command line that doesn't say so.
    [void](New-OldTarget $wt[32])
    $t33 = New-OldTarget $wt[33]
    $t34 = New-OldTarget $wt[34]
    # 35: a tracked file inside a target/ that .gitignore covers.
    $t35 = New-OldTarget $wt[35]
    Write-Utf8 (Join-Path $t35 'tracked.txt') "checked in on purpose`n"
    G $wt[35] add -f 'target/tracked.txt'
    G $wt[35] commit --quiet -m 'a tracked file in target'
    (Get-Item -LiteralPath $t35).LastWriteTime = (Get-Date).AddDays(-7)
    # 36: git doesn't ignore its target/.
    Write-Utf8 (Join-Path $wt[36] '.gitignore') "node_modules/`n"
    [void](New-OldTarget $wt[36])
    # 37: its target/ is a junction to a folder outside the worktree. It holds a commit, or the
    # worktree would be safe, and a safe worktree's target/ has no item of its own.
    New-Commit 37 'unmerged work in 37'
    New-Junction (Join-Path $wt[37] 'target') $outside
    # 39: locked. 14: a live claim.
    [void](New-OldTarget $wt[39])
    G $repo worktree lock $wt[39]
    New-Claim 14
    New-FreshTarget $wt[14]
    # 40: safe in the plan, until a session starts in it. 41: the same, until its HEAD moves.
    New-Commit 40 'unmerged work in 40'
    $t40 = New-OldTarget $wt[40]
    New-Commit 41 'unmerged work in 41'
    $t41 = New-OldTarget $wt[41]
    # Written today. 42: its issue is open. 43: its issue can't be read. 51: tied to no issue.
    foreach ($n in 42, 43, 51) { New-FreshTarget $wt[$n] }
    # #350: claimed, open and unread again, with a target/ nobody wrote to for 10 days.
    New-Claim 81
    foreach ($n in 81, 82, 83) { [void](New-OldTarget $wt[$n] 10) }
    # 45 (#277): clean, merged and closed, its target/ built minutes ago. Its project cleans only
    # build output, so the inventory is asked for the target/ as an item of its own.
    New-FreshTarget $wt[45] 4096
    $t45 = Join-Path $wt[45] 'target'
    # The main checkout's own, which no worktree-target may ever be.
    $rootTarget = Join-Path $repo 'target'
    New-FreshTarget $repo

    # 32: idle, but a session in a worktree can start building at any moment.
    $in32 = New-Session 32 'Target test (#32)' $wt[32] 'idle'
    Set-Agents @($in32)
    Set-Issues @(11, 30, 31, 32, 33, 34, 35, 36, 37, 40, 41, 45) @(14, 39, 42, 81, 82)
    Set-Merged @{}

    # Two processes in worktrees' target/. One is named on its command line and runs from
    # elsewhere. The other is ping, copied in so that it can run from there, with only a relative
    # path on its command line, as `cargo run` leaves a game.
    $byName = Start-TestProcess 'powershell.exe' @('-NoProfile', '-Command', "`"Start-Sleep -Seconds 600 # $(Join-Path $t33 'debug')`"")
    # Until its command line is there to be read, it can't be seen.
    for ($w = 0; $w -lt 50 -and -not (Get-CimInstance Win32_Process -Filter "ProcessId = $($byName.Id)").CommandLine; $w++) { Start-Sleep -Milliseconds 100 }
    Copy-Item -LiteralPath (Join-Path $env:SystemRoot 'System32\PING.EXE') -Destination (Join-Path $t34 'debug\game.exe')
    (Get-Item -LiteralPath (Join-Path $t34 'debug')).LastWriteTime = (Get-Date).AddDays(-7)
    $here = [Environment]::CurrentDirectory
    [Environment]::CurrentDirectory = $wt[34]
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = 'target\debug\game.exe'
    $start.Arguments = '-n 600 -w 1000 127.0.0.1'
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    [void]$started.Add([Diagnostics.Process]::Start($start))
    [Environment]::CurrentDirectory = $here

    # ------------------------------------------------------------ the honest plan

    # Each worktree keeps its verdict, and its target/ gets one of its own.
    $targetsFor = Join-Path $root 'targets-for.txt'
    Write-Utf8 $targetsFor $wt[45]
    $plan = Get-TestPlan @('-SkipClaudeData', '-SkipBranches', '-TargetsForFile', $targetsFor)
    $tg = Item (TgId 30)
    Check ((Item (WtId 30)).verdict -eq 'review' -and (Item (WtId 30)).reason -match 'not in origin/main') 'a worktree with an unmerged commit is held for review'
    Check ($tg.kind -eq 'worktree-target' -and $tg.verdict -eq 'safe') "  ...with a separate safe item for its target/: $($tg.verdict), $($tg.reason)"
    Check ($tg.sizeBytes -ge 2048) "  ...and that item's size: $($tg.sizeBytes) bytes"
    Check ((Item (WtId 30)).evidence.targetBytes -eq $tg.sizeBytes -and (Item (WtId 30)).sizeBytes -lt 2048) "  ...which the worktree's own size leaves out, so it counts once: $((Item (WtId 30)).sizeBytes) bytes"
    Check ((Item (WtId 31)).verdict -eq 'review' -and (Item (TgId 31)).verdict -eq 'safe') 'a worktree with uncommitted files is reviewed, and its target/ is safe'
    Check ((Item (WtId 50)).verdict -eq 'keep' -and (Item (WtId 50)).reason -match 'Not tied' -and (Item (TgId 50)).verdict -eq 'safe') 'a worktree tied to no issue is kept, and its target/ is safe'
    foreach ($case in @(
        @{ n = 32; v = 'keep'; why = 'Claude session is open'; what = 'a live session' },
        @{ n = 33; v = 'keep'; why = 'In use by'; what = 'a process naming it on its command line' },
        @{ n = 34; v = 'keep'; why = 'In use by'; what = 'a process running from it, named only by its image' },
        @{ n = 35; v = 'keep'; why = 'file\(s\) git tracks'; what = 'a tracked file, inside a folder .gitignore covers' },
        @{ n = 36; v = 'keep'; why = "doesn't ignore"; what = 'a target/ git does not ignore' },
        @{ n = 37; v = 'keep'; why = 'is a link'; what = 'a target/ that is a link' },
        @{ n = 39; v = 'keep'; why = 'locked'; what = 'a locked worktree' },
        @{ n = 14; v = 'review'; why = 'live claim'; what = 'a live claim, with a target/ written today,' },
        @{ n = 51; v = 'review'; why = 'Written.+tied to no issue'; what = 'a target/ written today in a worktree tied to no issue' },
        @{ n = 42; v = 'review'; why = 'is open'; what = 'an open issue, with one written today,' },
        @{ n = 43; v = 'review'; why = "Couldn't read the state"; what = 'an issue that cannot be read' }
    )) {
        $o = Item (TgId $case.n)
        Check ($o -and $o.verdict -eq $case.v -and $o.reason -match $case.why) "$($case.what) means no safe target/ item: $($o.verdict), $($o.reason)"
    }
    # #350: a week without a write settles it, and the worktree around it isn't touched.
    foreach ($case in @(
        @{ n = 81; w = 'live claim'; what = 'a claimed worktree' },
        @{ n = 82; w = 'is open'; what = 'a worktree on an open issue' },
        @{ n = 83; w = "Couldn't read the state"; what = "a worktree whose issue can't be read" }
    )) {
        $o = Item (TgId $case.n); $w = Item (WtId $case.n)
        Check ($w.verdict -ne 'safe' -and $w.reason -match $case.w -and $o.verdict -eq 'safe' -and $o.reason -match 'last written 10 days ago') "$($case.what) stays, and its 10-day-old target/ is safe: $($w.verdict), $($o.verdict), $($o.reason)"
    }
    Check ($null -eq (Item (TgId 37)).sizeBytes) "  a link's target/ has no size, since what it holds isn't here"
    Check ((Item (WtId 11)).verdict -eq 'safe' -and -not (Item (TgId 11))) 'a safe worktree has no target/ item: its target/ goes with it'
    # #277: unless Signal asks for one, for a project that cleans only build output.
    $o = Item (TgId 45)
    Check ((Item (WtId 45)).verdict -eq 'safe' -and $o.verdict -eq 'safe' -and $o.reason -match 'worktree is safe to remove') "a target/ asked for apart from its safe worktree is safe though built today: $($o.verdict), $($o.reason)"
    Check ($o.evidence.worktreeVerdict -eq 'safe' -and $o.evidence.hoursSinceWrite -lt 1 -and $o.sizeBytes -ge 4096) "  ...its evidence says why: worktree $($o.evidence.worktreeVerdict), written $($o.evidence.hoursSinceWrite) h ago, $($o.sizeBytes) bytes"
    Check ((Item (WtId 45)).sizeBytes -lt 4096) "  ...and the worktree's own size leaves it out: $((Item (WtId 45)).sizeBytes) bytes"
    Check ((Item (RepoTargetId $rootTarget)) -and -not (Item "worktree-target:$(ConvertTo-NormPath $rootTarget)")) "  ...and a main checkout's target/ is only ever a repo-target"
    Test-SafeTargets

    # ------------------------------------------------------------ a real run of it: only target/ goes

    $before = @{}
    foreach ($n in 30, 31, 45, 50, 81) { $before[$n] = Get-WorktreeState $wt[$n] }

    # What might happen between the plan and the sweep: a session starts in 40, and 41's HEAD moves.
    Set-Agents @($in32, (New-Session 40 'Started late (#40)' $wt[40] 'busy'))
    New-Commit 41 'later in 41' 'later.txt'

    $ids = @(30, 31, 50, 40, 41, 45, 81) | ForEach-Object { TgId $_ }
    $ran = Invoke-Execute $plan $ids @('-DryRun')
    Check ($ran.Code -eq 0 -and @($ran.Results | Where-Object { $_.outcome -eq 'would-run' }).Count -eq 5 -and (Test-Path -LiteralPath $t30)) "the dry run would clear five target/ folders and clears none: $(@($ran.Results | ForEach-Object { $_.outcome }) -join ', ')"

    $ran = Invoke-Execute $plan $ids
    $o = Outcome $ran (TgId 30)
    Check ((-not (Test-Path -LiteralPath $t30)) -and $o.outcome -eq 'done') "executing the item removes target/: $($o.outcome), $($o.reason)"
    Check ((Test-Path -LiteralPath $wt[30]) -and (Test-Path -LiteralPath (Join-Path $wt[30] 'feature.txt'))) '  ...and the worktree and its work are still there'
    foreach ($case in @(@{ n = 30; what = 'unmerged' }, @{ n = 31; what = 'uncommitted' }, @{ n = 50; what = 'no-issue' }, @{ n = 81; what = 'claimed' })) {
        $now = Get-WorktreeState $wt[$case.n]
        Check (Test-SameState $now $before[$case.n]) "  ...the $($case.what) worktree's HEAD, branch and status are unchanged: $($now.Branch) $($now.Head.Substring(0, 8)) [$($now.Status)]"
        Check (-not (Test-Path -LiteralPath (Join-Path $wt[$case.n] 'target'))) "  ...and its target/ is gone"
    }
    Check (Test-Path -LiteralPath (Join-Path $wt[31] 'notes.txt')) '  ...and the uncommitted file is still there'
    Check ((& git -C $wt[30] log -1 --format=%s) -eq 'unmerged work in 30') '  ...and the unmerged commit'
    Check (Test-Path -LiteralPath (Join-Path $outside 'precious.txt')) "  ...and the folder a junction inside that target/ pointed at"
    $o = Outcome $ran (TgId 40)
    Check ((Test-Path -LiteralPath $t40) -and $o.outcome -eq 'skipped' -and $o.reason -match 'Claude session is open') "a session that starts after the plan stops the delete: $($o.outcome), $($o.reason)"
    $o = Outcome $ran (TgId 41)
    Check ((Test-Path -LiteralPath $t41) -and $o.outcome -eq 'skipped' -and $o.reason -match 'HEAD moved') "a HEAD that moved after the plan stops the delete: $($o.outcome), $($o.reason)"
    $o = Outcome $ran (TgId 45)
    $now = Get-WorktreeState $wt[45]
    Check ((-not (Test-Path -LiteralPath $t45)) -and $o.outcome -eq 'done') "the closed, merged worktree loses its fresh target/: $($o.outcome), $($o.reason)"
    Check ((Test-Path -LiteralPath $wt[45]) -and (Test-SameState $now $before[45])) "  ...and the worktree stays as it was: $($now.Branch) $($now.Head.Substring(0, 8)) [$($now.Status)]"
    $c = $ran.Report.counts
    Check ($c.done -eq 5 -and $c.failed -eq 0) "the report counts 5 done and none failed (got $($c.done) and $($c.failed))"
    Set-Agents @($in32)

    # ------------------------------------------------------------ forged safe, where it must stay

    $forged = New-ForgedPlan
    $cases = @(
        @{ n = 32; why = 'Claude session is open'; what = 'a live session' },
        @{ n = 33; why = 'In use by'; what = 'a process naming it' },
        @{ n = 34; why = 'In use by'; what = 'a process running from it' },
        @{ n = 35; why = 'file\(s\) git tracks'; what = 'a tracked file' },
        @{ n = 36; why = "doesn't ignore"; what = 'not git-ignored' },
        @{ n = 37; why = 'is a link'; what = 'a link' },
        @{ n = 39; why = 'locked'; what = 'a locked worktree' },
        @{ n = 14; why = 'live claim'; what = 'a live claim and a write today' },
        @{ n = 51; why = 'Written'; what = 'written today and tied to no issue' },
        @{ n = 42; why = 'is open'; what = 'an open issue and a write today' },
        @{ n = 43; why = "Couldn't read the state"; what = 'an unreadable issue' }
    )
    $ran = Invoke-Execute $forged @($cases | ForEach-Object { TgId $_.n })
    foreach ($case in $cases) {
        $o = Outcome $ran (TgId $case.n)
        Check ((Test-Path -LiteralPath (Join-Path $wt[$case.n] 'target')) -and $o.outcome -eq 'skipped' -and $o.reason -match $case.why) "a target/ with $($case.what) is never deleted, even marked safe: $($o.outcome), $($o.reason)"
    }
    Check (Test-Path -LiteralPath (Join-Path $t35 'tracked.txt')) '  the tracked file is still there'
    Check (Test-Path -LiteralPath (Join-Path $outside 'precious.txt')) "  and the folder the linked target/ points at"

    # A forged path: the plan names a main checkout's target/, or any folder at all. The hash
    # matches, and the executor still goes by what git says is a worktree.
    $body = Read-Json $forged.Path
    $spare = @($body.items | Where-Object { $_.kind -eq 'worktree-target' } | Select-Object -First 3)
    $spare[0].path = $rootTarget
    $spare[1].path = $outside
    $spare[2].path = Join-Path $outside 'target'
    New-Item -ItemType Directory -Path (Join-Path $outside 'target') -Force | Out-Null
    $ran = Invoke-Execute (Save-Plan 'aimed' $body) @($spare | ForEach-Object { $_.id })
    $ar = $ran.Results
    Check (Test-Path -LiteralPath (Join-Path $rootTarget 'debug\new.exe')) "a plan aimed at a main checkout's target/ deletes nothing: $($ar[0].outcome), $($ar[0].reason)"
    Check (Test-Path -LiteralPath (Join-Path $outside 'precious.txt')) "a plan aimed at another folder deletes nothing: $($ar[1].outcome), $($ar[1].reason)"
    Check (Test-Path -LiteralPath (Join-Path $outside 'target')) "a plan aimed at a target/ outside any worktree deletes nothing: $($ar[2].outcome), $($ar[2].reason)"
    Check ($ar.Count -eq 3 -and @($ar | Where-Object { $_.outcome -ne 'skipped' }).Count -eq 0) '  ...and all three are skipped'
}
finally { Remove-TestRoot -Keep:$Keep }
Exit-Test
