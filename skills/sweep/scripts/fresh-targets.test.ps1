<#
.SYNOPSIS
  Proves when recent build output may go: on a yes, or as a trim, and never under a build. A part
  of the executor's test (test-kit.ps1).

.DESCRIPTION
  Review build output on a yes (#321): a target/ held at review only for a rebuild's cost (an open
  issue, written today with no issue) is deleted when named by id, never under -AllSafe; one a
  session started in, or that was written to, since the plan is kept, and a review worktree named
  the same way is refused.

  A build that starts between the plan and the delete keeps its target/, a main checkout's or a
  worktree's, though both were idle for 10 days (#350). idle-targets.test.ps1 proves the rest of
  the rule.

  Trims (#352): the incremental/ of a target/ built 3 days ago goes and the rest of it stays. It
  stays too when a build starts between the plan and the trim, and a plan forged to trim a target/
  built just now, or one a process is running in, deletes nothing. trim.test.ps1 proves the rest.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/fresh-targets.test.ps1
#>
param([switch]$Keep)

. (Join-Path $PSScriptRoot 'test-kit.ps1')
$root = New-TestRoot 'fresh-targets'
try {
    $repo = New-TestRepo
    $wt = New-TestWorktrees (@(12, 33, 42, 43) + @(82..87))
    # 12: a worktree at review itself, for an uncommitted file.
    Write-Utf8 (Join-Path $wt[12] 'notes.txt') "work in progress`n"
    # Written today. 42: its issue is open. 43: its issue can't be read, and a session starts in it
    # after the plan. 51: tied to no issue. 84: open, and a build writes to it after the plan.
    $wt[51] = New-UntiedWorktree 'app-sketch'
    foreach ($n in 42, 43, 51, 84) { New-FreshTarget $wt[$n] }
    # 10 days old. 82: open, and a build starts in it as it is about to go. 83: unread.
    foreach ($n in 82, 83) { [void](New-OldTarget $wt[$n] 10) }
    # Another main checkout, with nobody in it, and both its folders as old.
    $cold = Join-Path $root 'cold'
    G $root clone --quiet (Join-Path $root 'origin.git') $cold
    [void](New-OldTarget $cold 10)
    [void](New-OldTarget (Join-Path $cold 'engine') 10)
    # On open issues, with incremental/ to trim. 85 and 86 were built 3 days ago, and a build starts
    # in 85 after the plan. 87 was built just now.
    function Add-Incremental([string]$Target) {
        New-Item -ItemType Directory -Path (Join-Path $Target 'debug\.fingerprint') -Force | Out-Null
        Write-Utf8 (Join-Path $Target 'debug\incremental\app-1abc\dep-graph.bin') ('x' * 4096)
    }
    foreach ($n in 85, 86, 87) { Add-Incremental (New-OldTarget $wt[$n] 3) }
    $days3 = (Get-Date).AddDays(-3)
    foreach ($n in 85, 86) {
        $t = Join-Path $wt[$n] 'target'
        foreach ($e in @(Get-ChildItem -LiteralPath $t -Recurse -Force | Sort-Object { $_.FullName.Length } -Descending) + (Get-Item -LiteralPath $t)) { $e.LastWriteTime = $days3 }
    }
    # 33: a process has its target/ in use.
    $t33 = New-OldTarget $wt[33]
    $byName = Start-TestProcess 'powershell.exe' @('-NoProfile', '-Command', "`"Start-Sleep -Seconds 600 # $(Join-Path $t33 'debug')`"")
    # Until its command line is there to be read, it can't be seen.
    for ($w = 0; $w -lt 50 -and -not (Get-CimInstance Win32_Process -Filter "ProcessId = $($byName.Id)").CommandLine; $w++) { Start-Sleep -Milliseconds 100 }

    Set-Agents @()
    Set-Issues @(12, 33) @(42, 82, 84, 85, 86, 87)
    Set-Merged @{}

    $plan = Get-TestPlan @('-SkipClaudeData', '-SkipBranches')
    Test-SafeTargets

    # ------------------------------------------------------------ #321: a yes, by name

    # Review build output runs when named, never under -AllSafe, and only while nothing keeps it. 42
    # and 51 are named; 43 gets a session, and a build writes to 84, whose verdict was review and is
    # review still (#350).
    $review = @(42, 43, 51, 84) | ForEach-Object { TgId $_ }
    Check (@($review | Where-Object { (Item $_).verdict -ne 'review' }).Count -eq 0) 'all four target/ folders written today are at review'
    $ran = Invoke-Execute $plan @() @('-DryRun')
    $took = @($ran.Results | Where-Object { $_.outcome -eq 'would-run' })
    Check ($ran.Code -eq 0 -and ($took.id -contains (TgId 82)) -and -not ($ran.Results | Where-Object { $_.id -in $review })) "-AllSafe never takes review build output: $(@($took | Where-Object { $_.kind -eq 'worktree-target' } | ForEach-Object { Split-Path -Leaf (Split-Path -Parent $_.path) }) -join ', ')"
    $state42 = Get-WorktreeState $wt[42]
    Set-Agents @(New-Session 43 'Started late (#43)' $wt[43] 'busy')
    Write-Utf8 (Join-Path $wt[84] 'target\debug\newer.exe') 'x'
    $ids = @((TgId 42), (TgId 51), (TgId 43), (TgId 84), (WtId 12))
    $ran = Invoke-Execute $plan $ids @('-DryRun')
    Check ($ran.Code -eq 0 -and @($ran.Results | Where-Object { $_.outcome -eq 'would-run' }).Count -eq 2 -and (Test-Path -LiteralPath (Join-Path $wt[42] 'target'))) "a dry run of named review build output would clear two and clears none: $(@($ran.Results | ForEach-Object { $_.outcome }) -join ', ')"
    $ran = Invoke-Execute $plan $ids
    $o = Outcome $ran (TgId 42)
    Check ((-not (Test-Path -LiteralPath (Join-Path $wt[42] 'target'))) -and $o.outcome -eq 'done') "a named target/ on an open issue is deleted: $($o.outcome), $($o.reason)"
    $now = Get-WorktreeState $wt[42]
    Check ((Test-Path -LiteralPath $wt[42]) -and (Test-SameState $now $state42)) "  ...and its worktree stays as it was: $($now.Branch) [$($now.Status)]"
    $o = Outcome $ran (TgId 51)
    Check ((-not (Test-Path -LiteralPath (Join-Path $wt[51] 'target'))) -and $o.outcome -eq 'done') "a named target/ written today, tied to no issue, is deleted: $($o.outcome)"
    $o = Outcome $ran (TgId 43)
    Check ((Test-Path -LiteralPath (Join-Path $wt[43] 'target')) -and $o.outcome -eq 'skipped' -and $o.reason -match 'Now keep: A Claude session is open') "a named review target/ that a session started in since is kept: $($o.outcome), $($o.reason)"
    $o = Outcome $ran (TgId 84)
    Check ((Test-Path -LiteralPath (Join-Path $wt[84] 'target\debug\newer.exe')) -and $o.outcome -eq 'skipped' -and $o.reason -match 'Written since the plan') "one a build wrote to since the plan is kept, though a yes would take a fresh one: $($o.outcome), $($o.reason)"
    $o = Outcome $ran (WtId 12)
    Check ((Test-Path -LiteralPath $wt[12]) -and $o.outcome -eq 'refused') "a review worktree named the same way is refused: $($o.outcome), $($o.reason)"
    Set-Agents @()

    # ------------------------------------------------------------ #350: a build starts mid-sweep

    # The hook runs once a folder has passed phase 1, as its turn to go comes, and writes what a
    # compile does. The folder beside it, which nobody touched, is the control.
    $coldRoot = RepoTargetId (Join-Path $cold 'target'); $coldEngine = RepoTargetId (Join-Path $cold 'engine\target')
    foreach ($id in $coldRoot, $coldEngine) { Check ((Item $id).verdict -eq 'safe' -and (Item $id).reason -match 'last written 10 days ago') "an idle main checkout's $((Item $id).label) is safe: $((Item $id).verdict), $((Item $id).reason)" }
    Set-Hook 'FOLDER' @'
param([string]$Path)
if ($Path -match 'cold.engine|app-8[25]') { [IO.File]::WriteAllText((Join-Path $Path 'debug\deps\libnew.rmeta'), 'x') }
'@
    $ran = Invoke-Execute $plan @($coldRoot, $coldEngine, (TgId 82), (TgId 83))
    foreach ($case in @(
        @{ id = $coldEngine; dir = (Join-Path $cold 'engine\target'); what = "a main checkout's" },
        @{ id = (TgId 82); dir = (Join-Path $wt[82] 'target'); what = "a kept worktree's" }
    )) {
        $o = Outcome $ran $case.id
        Check ((Test-Path -LiteralPath (Join-Path $case.dir 'debug\deps\lib.rlib')) -and $o.outcome -eq 'skipped' -and $o.reason -match 'Now review: .+ 0 h ago') "a build that starts between the plan and the delete keeps $($case.what) target/: $($o.outcome), $($o.reason)"
    }
    foreach ($case in @(@{ id = $coldRoot; dir = $cold }, @{ id = (TgId 83); dir = $wt[83] })) {
        $o = Outcome $ran $case.id
        Check ((-not (Test-Path -LiteralPath (Join-Path $case.dir 'target'))) -and (Test-Path -LiteralPath (Join-Path $case.dir 'README.md')) -and $o.outcome -eq 'done') "control: $($o.label), where none did, goes: $($o.outcome), $($o.reason)"
    }

    # ------------------------------------------------------------ #352: incremental/ under a build

    # A target/ being built is never trimmed: not when the build starts between the plan and the
    # delete (the same hook, in 85), nor when the plan is forged, for one built just now or one a
    # process is running in.
    function Has-Trim([int]$N) { Test-Path -LiteralPath (Join-Path $wt[$N] 'target\debug\incremental\app-1abc\dep-graph.bin') }
    foreach ($n in 85, 86) { Check ((Item (TgId $n)).verdict -eq 'review' -and (Item (TrimId $n)).verdict -eq 'safe' -and (Item (TrimId $n)).sizeBytes -eq 4096) "app-$n's target/, 3 days old, is at review and its incremental/ is safe: $((Item (TrimId $n)).reason)" }
    Check ((Item (TrimId 87)).verdict -eq 'keep') "  ...and one written just now keeps its own: $((Item (TrimId 87)).reason)"
    $ran = Invoke-Execute $plan @((TrimId 85), (TrimId 86), (TrimId 87))
    Clear-Hooks
    $o = Outcome $ran (TrimId 85)
    Check ((Has-Trim 85) -and $o.outcome -eq 'skipped' -and $o.reason -match 'Now keep: .+ 0 h ago') "a build that starts between the plan and the trim keeps incremental/: $($o.outcome), $($o.reason)"
    $o = Outcome $ran (TrimId 86)
    Check (-not (Has-Trim 86) -and (Test-Path -LiteralPath (Join-Path $wt[86] 'target\debug\deps\lib.rlib')) -and $o.outcome -eq 'done') "control: where none did it goes, and the rest of the target/ stays: $($o.outcome), $($o.reason)"
    $o = Outcome $ran (TrimId 87)
    Check ((Has-Trim 87) -and $o.outcome -eq 'refused') "one at keep can't be named into going: $($o.outcome), $($o.reason)"

    # 33 gets an incremental/ now, and a trim nobody planned.
    Add-Incremental $t33
    $as33 = (Item (TrimId 85)) | ConvertTo-Json -Depth 12 | ConvertFrom-Json
    $as33.id = TrimId 33; $as33.path = $t33; $as33.evidence.worktreePath = $wt[33]
    $ran = Invoke-Execute (New-ForgedPlan @($as33)) @((TrimId 87), (TrimId 33))
    foreach ($case in @(@{ n = 87; why = 'Now keep: .+ 0 h ago'; what = 'one built just now' }, @{ n = 33; why = 'Now keep: In use by'; what = 'one a process is running in' })) {
        $o = Outcome $ran (TrimId $case.n)
        Check ((Has-Trim $case.n) -and $o.outcome -eq 'skipped' -and $o.reason -match $case.why) "forged safe, $($case.what) is not trimmed: $($o.outcome), $($o.reason)"
    }
}
finally { Remove-TestRoot -Keep:$Keep }
Exit-Test
