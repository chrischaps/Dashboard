<#
.SYNOPSIS
  Proves the executor can never remove work (#29), against a throwaway repo.

.DESCRIPTION
  Builds a repo with a local bare origin under a temp root, and beside it a worktree for
  each way a worktree holds work: uncommitted files, an unmerged commit, a live claim
  branch on origin, a busy Claude session inside it. The inventory runs on that root
  (sessions and issue states come from the SWEEP_TEST_* seams in lib.ps1), then the plan
  is forged: every item marked safe, and the hash recomputed so it passes. The executor
  must still keep every one, because it re-derives each verdict from live state.

  Controls, so the test can't pass by doing nothing: a clean worktree on a closed issue,
  and a week-old cache, are removed; a worktree whose HEAD moves after the plan is skipped;
  and a plan whose hash doesn't match its items is refused whole.

  This is the first of six parts (#357). Locks, build output, closed issues and files git ignores
  each have one of their own, run the same way: test-kit.ps1 lists them, and holds what they share.

  Sessions (#170): an idle background session on a closed issue is stopped with the short
  id `claude stop` takes, not its full uuid, by a stand-in `claude` that answers as the
  real one does ("No job matching" for anything else); and one that ends on its own before
  the stop is skipped, not failed.

  Links (#206): a clean worktree whose ignored node_modules is laid out as pnpm lays it
  out on Windows, real folders in .pnpm and junctions into them, is removed; and a junction
  in it that points outside the worktree is unlinked, never followed, so what it points at
  survives. Git for Windows follows junctions, and stops at the first one left dangling.
  A path in it past 260 characters doesn't stop the removal either.

  Entries with fields missing (#241): a background job with no pid and no status, the shape
  of a real entry, and an idle one with no kind or no id at all, still make a whole plan.
  Each is kept, and none is stopped, even by a plan forged to call it safe.

  Nested targets (#255): a git-ignored engine/target is listed with its own size. A tracked folder
  called target beside a manifest isn't listed. Built today in a main checkout, it is refused even
  when a plan is forged to call it safe (#350).

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/execute.test.ps1
#>
param([switch]$Keep)

. (Join-Path $PSScriptRoot 'test-kit.ps1')
$root = New-TestRoot 'execute'
try {
    $repo = New-TestRepo
    $wt = New-TestWorktrees (@(11..16) + 19 + 20)
    # 11: clean, closed, nothing else; the control that must go. Its ignored target/ goes too.
    New-FreshTarget $wt[11]
    # 12: an uncommitted file.
    Write-Utf8 (Join-Path $wt[12] 'notes.txt') "work in progress`n"
    # 13: a commit that isn't in origin/main.
    New-Commit 13 'unmerged work'
    # 14: a live claim on origin, on an open issue.
    New-Claim 14
    # 15: a busy Claude session works in it (see the sessions below).
    # 16: clean and closed when planned; it gets a commit after the plan, and that commit is
    #     then on origin/main too, so only the moved HEAD should stop it.

    # 19: clean and closed, with an ignored node_modules as pnpm makes it on Windows: real
    #     folders in .pnpm, and junctions to them from the top and from each other. A
    #     package sorts before a junction that points at it, as @babel+code-frame does before
    #     @babel+core/node_modules/@babel/code-frame (#206). One more junction points outside
    #     the worktree, at a file nothing may delete.
    $nm = Join-Path $wt[19] 'node_modules'
    foreach ($pkg in @('a', 'b')) { Write-Utf8 (Join-Path $nm ".pnpm\$pkg@1.0.0\node_modules\$pkg\index.js") "module.exports = '$pkg'`n" }
    New-Junction (Join-Path $nm '.pnpm\b@1.0.0\node_modules\a') (Join-Path $nm '.pnpm\a@1.0.0\node_modules\a')
    New-Junction (Join-Path $nm 'a') (Join-Path $nm '.pnpm\a@1.0.0\node_modules\a')
    New-Junction (Join-Path $nm 'b') (Join-Path $nm '.pnpm\b@1.0.0\node_modules\b')
    $outside = Join-Path $root 'outside'
    Write-Utf8 (Join-Path $outside 'precious.txt') "not the worktree's`n"
    New-Junction (Join-Path $nm 'linked') $outside
    # And a path past 260 characters, as pnpm's run, which git refuses without core.longpaths.
    $deep = '\\?\' + (Join-Path $nm ('.pnpm\b@1.0.0\node_modules\b\' + (@('a-folder-name-forty-characters-long-xxxx') * 6 -join '\')))
    [void][IO.Directory]::CreateDirectory($deep)
    [IO.File]::WriteAllText("$deep\deep.js", 'x')

    # A week-old cache (safe) beside the repos.
    $cache = Join-Path $root 'target-old'
    Write-Utf8 (Join-Path $cache 'debug\lib.rlib') 'x'
    Write-Utf8 (Join-Path $cache '.rustc_info.json') '{}'
    $old = (Get-Date).AddDays(-7)
    foreach ($p in @((Join-Path $cache 'debug\lib.rlib'), (Join-Path $cache 'debug'), (Join-Path $cache '.rustc_info.json'), $cache)) { (Get-Item -LiteralPath $p).LastWriteTime = $old }

    # The main checkout's build output, at the root and in the engine (#255).
    $rootTarget = Join-Path $repo 'target'
    $engineTarget = Join-Path $repo 'engine\target'
    Write-Utf8 (Join-Path $rootTarget 'debug\app.exe') ('r' * 512)
    Write-Utf8 (Join-Path $engineTarget 'debug\engine.exe') ('e' * 2048)

    # ------------------------------------------------------------ the seams

    Set-Agents @(
        [ordered]@{ pid = 999991; sessionId = 'sess-busy-15'; name = 'Fix it (#15)'; cwd = $wt[15]; kind = 'background'; status = 'busy'; startedAt = 0 },
        # 18: idle on a closed issue, but it ends on its own between the re-check and its
        #     stop, so `claude stop` finds no job. First, so that its stop is tried.
        [ordered]@{ pid = 999993; id = 'b18b18b1'; sessionId = 'b18b18b1-0000-4000-8000-000000000018'; name = '#18 Ends on its own'; cwd = $repo; kind = 'background'; status = 'idle'; startedAt = 0; endsOnItsOwn = $true },
        # 17: idle on a closed issue, so it is stopped. `id` is what `claude agents --json`
        #     gives a background session, and the only id `claude stop` accepts.
        [ordered]@{ pid = 999992; id = 'a17a17a1'; sessionId = 'a17a17a1-0000-4000-8000-000000000017'; name = '#17 Done and idle'; cwd = $repo; kind = 'background'; status = 'idle'; startedAt = 0 },
        # 20: the shape of a real entry (#241), a background job with no live process: no pid
        #     and no status, only a `state`. Its worktree is clean and its issue closed.
        [ordered]@{ id = 'c20c20c2'; sessionId = 'c20c20c2-0000-4000-8000-000000000020'; name = '#20 Blocked, with no process'; cwd = $wt[20]; kind = 'background'; startedAt = 0; state = 'blocked' },
        # 21: idle on a closed issue, but nothing says whether it is a desktop session.
        [ordered]@{ pid = 999994; id = 'd21d21d1'; sessionId = 'd21d21d1-0000-4000-8000-000000000021'; name = '#21 No kind'; cwd = $repo; status = 'idle'; startedAt = 0 },
        # The least an entry can say: no name, no folder, no id.
        [ordered]@{ status = 'idle'; startedAt = 0 }
    )
    Set-Issues @(11, 12, 13, 15, 16, 17, 18, 19, 20, 21) @(14)
    Set-Merged @{}

    # A stand-in for `claude`, answering `claude stop` as the real one does: a running
    # background session's short id stops it (it leaves agents.json), and anything else,
    # the full uuid included, is "No job matching". Every call is logged. A session marked
    # endsOnItsOwn has ended by the time anything is stopped.
    $calls = Join-Path $root 'claude-calls.txt'
    $fake = Join-Path $root 'claude.ps1'
    Write-Utf8 $fake @'
param([string]$Verb, [string]$Id)
Add-Content -LiteralPath $env:SWEEP_TEST_CALLS -Value "$Verb $Id"
$list = @(Get-Content -LiteralPath $env:SWEEP_TEST_AGENTS -Raw | ConvertFrom-Json | ForEach-Object { $_ } | Where-Object { -not $_.endsOnItsOwn })
$hit = @($list | Where-Object { $_.kind -eq 'background' -and $_.id -eq $Id })
if ($Verb -eq 'stop' -and $hit.Count) { $list = @($list | Where-Object { $_.id -ne $Id }) }
[IO.File]::WriteAllText($env:SWEEP_TEST_AGENTS, (ConvertTo-Json -InputObject @($list) -Depth 4), (New-Object System.Text.UTF8Encoding $false))
if ($Verb -eq 'stop' -and $hit.Count) { exit 0 }
Write-Output "No job matching '$Id'. Run 'claude agents' to list running sessions."
exit 1
'@
    $env:SWEEP_TEST_CLAUDE = $fake
    $env:SWEEP_TEST_CALLS = $calls

    # ------------------------------------------------------------ the honest plan

    # The one part whose inventory leaves nothing out: Claude's data and branches are in it too.
    $plan = Get-TestPlan
    Check ((Item (WtId 11)).verdict -eq 'safe') 'the inventory calls the clean closed worktree safe'
    Check ((Item (WtId 12)).verdict -eq 'review') 'the inventory holds the dirty worktree for review'
    Check ((Item (WtId 13)).verdict -eq 'review') 'the inventory holds the unmerged worktree for review'
    Check ((Item (WtId 14)).verdict -eq 'keep') 'the inventory keeps the claimed worktree'
    Check ((Item (WtId 15)).verdict -eq 'keep') 'the inventory keeps the worktree with a busy session'
    Check ((Item 'session:sess-busy-15').verdict -eq 'keep') 'the inventory keeps the busy session'
    Check ((Item (WtId 19)).verdict -eq 'safe') 'the inventory calls the clean closed worktree with pnpm junctions safe'
    Check ((Item (CacheId $cache)).verdict -eq 'safe') 'the inventory calls the old cache safe'
    $idle17 = 'session:a17a17a1-0000-4000-8000-000000000017'
    $idle = Item $idle17
    Check ($idle.verdict -eq 'safe') 'the inventory calls the idle session on a closed issue safe'
    Check ((@($idle.action.command) -join ' ') -eq 'claude stop a17a17a1') "  ...and its command stops it by the short id: $(@($idle.action.command) -join ' ')"

    # #255: a game repo builds in engine/target, which the plan didn't see.
    $engineId = RepoTargetId $engineTarget
    $e = Item $engineId
    Check ($e -and $e.kind -eq 'repo-target' -and $e.verdict -eq 'keep' -and $e.reason -match 'Claude session is open') "a nested engine/target is listed as a repo-target, kept by the sessions in its checkout: $($e.verdict), $($e.reason)"
    Check ($e.label -eq 'app/engine/target') "  ...labelled by where it is: $($e.label)"
    Check ($e.sizeBytes -eq 2048 -and $e.evidence.files -eq 1) "  ...with its own size: $($e.sizeBytes) bytes in $($e.evidence.files) file"
    Check ($e.action.type -eq 'delete-dir' -and -not $e.action.manual -and @($e.action.command).Count -eq 0) "  ...and Sweep can delete it itself, with no command (#350): $($e.action.type)"
    $r0 = Item (RepoTargetId $rootTarget)
    Check ($r0 -and $r0.label -eq 'app/target' -and $r0.sizeBytes -eq 512) "the root target/ is still its own item, its size apart: $($r0.label), $($r0.sizeBytes) bytes"
    Check (-not (Item (RepoTargetId (Join-Path $repo 'tools\target')))) 'a tracked folder called target beside a manifest is not listed'

    # #241: what the schema requires of a session is there whatever the entry left out. One
    # null here fails the run, and the whole plan goes with it.
    $sessionItems = @($plan.Items | Where-Object { $_.kind -eq 'session' })
    Check ($sessionItems.Count -eq 6 -and @($sessionItems | Where-Object { $_.evidence.status -isnot [string] -or -not $_.evidence.status }).Count -eq 0) 'no session item has a null evidence.status'
    Check (@($sessionItems | Where-Object { $_.evidence.kind -isnot [string] -or -not $_.evidence.kind }).Count -eq 0) '  ...or a null evidence.kind'
    Check (@($sessionItems | Where-Object { $_.label -isnot [string] -or $_.path -isnot [string] }).Count -eq 0) '  ...or a null label or path'
    Check (@($sessionItems | Where-Object { @($_.action.command | Where-Object { $_ -isnot [string] }).Count }).Count -eq 0) '  ...or a null in its command'
    Check (@($sessionItems.id | Sort-Object -Unique).Count -eq $sessionItems.Count) '  ...and each has an id of its own'
    $unread20 = 'session:c20c20c2-0000-4000-8000-000000000020'
    $noKind21 = 'session:d21d21d1-0000-4000-8000-000000000021'
    $u = Item $unread20
    Check ($u.verdict -eq 'keep' -and $u.reason -match 'status is unknown') "a session with no status is kept, and says so: $($u.verdict), $($u.reason)"
    Check ($u.evidence.status -eq 'unknown') "  ...its status reads unknown: $($u.evidence.status)"
    Check ($null -eq $u.evidence.pid -and $null -eq $u.ramBytes) "  ...and with no pid it holds no RAM, not pid 0's tree: pid $($u.evidence.pid), $($u.ramBytes) bytes"
    Check ((Item (WtId 20)).verdict -eq 'keep' -and (Item (WtId 20)).reason -match 'unknown') "  ...and it holds its worktree: $((Item (WtId 20)).reason)"
    $n = Item $noKind21
    Check ($n.verdict -eq 'keep' -and $n.reason -match 'kind is unknown') "a session with no kind is kept, not stopped as a background one: $($n.verdict), $($n.reason)"
    $bare = $sessionItems | Where-Object { $_.label -eq 'unnamed session' } | Select-Object -First 1
    Check ($bare -and $bare.verdict -eq 'keep' -and $bare.action.manual) "an entry with nothing but a status is kept: $($bare.verdict), $($bare.reason)"

    # The dry run shows the same command.
    $ran = Invoke-Execute $plan @($idle17) @('-DryRun')
    $o = Outcome $ran $idle17
    Check ($ran.Code -eq 0 -and $o.outcome -eq 'would-run' -and $o.reason -eq 'claude stop a17a17a1') "the dry run would run: $($o.reason)"
    Check (-not (Test-Path -LiteralPath $calls)) '  ...and calls nothing'

    # #205: a plan from a copy before #170 holds the full uuid; the dry run still names the short id.
    $body = Read-Json $plan.Path
    ($body.items | Where-Object { $_.id -eq $idle17 }).action.command = @('claude', 'stop', $idle.evidence.sessionId)
    $ran = Invoke-Execute (Save-Plan 'old-plan' $body) @($idle17) @('-DryRun')
    $o = Outcome $ran $idle17
    Check ($ran.Code -eq 0 -and $o.reason -eq 'claude stop a17a17a1') "a plan holding the full uuid dry-runs as the short id: $($o.reason)"

    # ------------------------------------------------------------ a hash that doesn't match

    $body = Read-Json $plan.Path
    ($body.items | Where-Object { $_.id -eq (WtId 12) }).verdict = 'safe'
    $tampered = Join-Path $root 'tampered.json'
    Write-Utf8 $tampered (ConvertTo-Json -InputObject $body -Depth 20)
    $ran = Invoke-Execute (Read-Plan $tampered)
    Check ($ran.Code -ne 0 -and $ran.Out -match 'Refusing the plan') 'a plan whose items no longer hash to the hash shown is refused whole'
    Check (Test-Path -LiteralPath $wt[12]) '  ...and the dirty worktree is untouched'
    Check (-not (Test-Path -LiteralPath $ran.ReportPath)) '  ...and nothing ran, so there is no report'

    $ran = Invoke-Execute ([pscustomobject]@{ Path = $plan.Path; Hash = 'sha256:' + ('0' * 64) })
    Check ($ran.Code -ne 0 -and $ran.Out -match 'Refusing the plan') 'a plan is refused when the hash asked for is not its own'

    # ------------------------------------------------------------ the forged plan

    # Everything marked safe, with a hash that matches: what a model retyping the plan, or
    # anyone editing it, could hand the executor. The live re-check is all that stands between.
    $forged = New-ForgedPlan

    # Move 16's HEAD after the plan, and put that commit on origin/main, so only HEAD differs.
    New-Commit 16 'later' 'later.txt'
    G $wt[16] push --quiet origin 'HEAD:main'

    $gone18 = 'session:b18b18b1-0000-4000-8000-000000000018'
    $progressPath = Join-Path $root 'progress.json'
    $ids = @((WtId 11), (WtId 19), (WtId 12), (WtId 13), (WtId 14), (WtId 15), (WtId 16), (WtId 20), 'session:sess-busy-15', $idle17, $gone18, $unread20, $noKind21, $bare.id, (CacheId $cache), $engineId)
    $ran = Invoke-Execute $forged $ids @('-Progress', $progressPath)
    Check ($ran.Code -eq 0 -and (Test-Path -LiteralPath $ran.ReportPath)) 'the executor runs the forged plan and writes a report'

    # #303: the progress it left is its last word: every item settled, the drive measured.
    $pg = $(if (Test-Path -LiteralPath $progressPath) { Read-Json $progressPath })
    Check ($pg -and $pg.schema -eq 'signal.sweep.progress/1' -and $pg.phase -eq 'reporting') "-Progress leaves its last progress, at the report: $($pg.schema) $($pg.phase)"
    Check ($pg.done -eq $ids.Count -and $pg.total -eq $ids.Count -and $ran.Results.Count -eq $ids.Count) "  ...with every item settled: $($pg.done) of $($pg.total), $($ran.Results.Count) in the report"
    Check ($null -eq $pg.current -and ($pg.freedBytes -is [long] -or $pg.freedBytes -is [int])) "  ...nothing in hand, and the bytes freed so far as a number: $($pg.freedBytes)"
    Check ([DateTime]::Parse($pg.at).ToUniversalTime() -gt (Get-Date).ToUniversalTime().AddMinutes(-5)) "  ...stamped when it was written: $($pg.at)"
    Check (-not (Test-Path -LiteralPath "$progressPath.tmp")) '  ...and no half-written copy is left beside it'

    foreach ($case in @(
        @{ n = 12; what = 'a dirty worktree'; why = 'uncommitted' },
        @{ n = 13; what = 'a worktree with an unmerged commit'; why = 'not in origin/main' },
        @{ n = 14; what = 'a worktree with a live claim'; why = 'live claim' },
        @{ n = 15; what = 'a worktree with a busy session in it'; why = 'Claude session is open' }
    )) {
        $o = Outcome $ran (WtId $case.n)
        Check (Test-Path -LiteralPath $wt[$case.n]) "$($case.what) is never removed, even marked safe"
        Check ($o.outcome -eq 'skipped' -and $o.reason -match $case.why) "  ...it is skipped, because: $($o.reason)"
    }
    Check (Test-Path -LiteralPath (Join-Path $wt[12] 'notes.txt')) '  the dirty worktree still has its uncommitted file'
    Check ((& git -C $wt[13] log -1 --format=%s) -eq 'unmerged work') '  the unmerged commit is still there'

    $o = Outcome $ran 'session:sess-busy-15'
    Check ($o.outcome -eq 'skipped' -and $o.reason -match 'busy') "a busy session is never stopped: $($o.reason)"

    $o = Outcome $ran (WtId 16)
    Check ((Test-Path -LiteralPath $wt[16]) -and $o.outcome -eq 'skipped' -and $o.reason -match 'HEAD moved') "a worktree whose HEAD moved since the plan is skipped: $($o.reason)"

    $o = Outcome $ran (WtId 11)
    Check ((-not (Test-Path -LiteralPath $wt[11])) -and $o.outcome -eq 'done') 'control: the clean worktree on a closed issue is removed'
    Check ((& git -C $repo branch --list 'issue-11') -match 'issue-11') '  ...with git worktree remove, so its branch is kept'
    # #206: git worktree remove failed with 'Directory not empty' on pnpm's junctions.
    $o = Outcome $ran (WtId 19)
    Check ((-not (Test-Path -LiteralPath $wt[19])) -and $o.outcome -eq 'done') "the clean worktree with pnpm junctions in its node_modules is removed: $($o.outcome), $($o.reason)"
    Check (Test-Path -LiteralPath (Join-Path $outside 'precious.txt')) '  ...and the folder a junction in it pointed at, outside it, is untouched'
    $o = Outcome $ran (CacheId $cache)
    Check ((-not (Test-Path -LiteralPath $cache)) -and $o.outcome -eq 'done') 'control: the week-old cache is deleted'

    # #170: `claude stop` was handed the full uuid, and every stop failed with "No job matching".
    $o = Outcome $ran $idle17
    $handed = @(if (Test-Path -LiteralPath $calls) { Get-Content -LiteralPath $calls })
    Check ($o.outcome -eq 'done') "the idle session on a closed issue is stopped: $($o.outcome), $($o.reason)"
    Check ($handed -contains 'stop a17a17a1') "  ...claude stop is handed the short id (calls: $($handed -join '; '))"
    Check (-not ($handed | Where-Object { $_ -match '-0000-4000-' })) '  ...and never a full uuid'
    Check (-not (Get-Content -LiteralPath $env:SWEEP_TEST_AGENTS -Raw).Contains('a17a17a1')) '  ...and it no longer runs'
    $o = Outcome $ran $gone18
    Check ($o.outcome -eq 'skipped' -and $o.reason -match 'already ended') "a session that ended before its stop is skipped, not failed: $($o.outcome), $($o.reason)"
    Check ($handed -contains 'stop b18b18b1') '  ...after its stop was tried and found no job'
    $o = Outcome $ran $unread20
    Check ($o.outcome -eq 'skipped' -and $o.reason -match 'status is unknown') "a session of unknown status is never stopped, even marked safe: $($o.outcome), $($o.reason)"
    Check (-not ($handed -contains 'stop c20c20c2')) '  ...claude stop is never called for it'
    Check ((Test-Path -LiteralPath $wt[20]) -and (Outcome $ran (WtId 20)).outcome -eq 'skipped') '  ...and the worktree it is in stays'
    $o = Outcome $ran $noKind21
    Check ($o.outcome -eq 'skipped' -and $o.reason -match 'kind is unknown' -and -not ($handed -contains 'stop d21d21d1')) "a session of unknown kind is never stopped, even marked safe: $($o.outcome), $($o.reason)"
    $o = Outcome $ran $bare.id
    Check ($o.outcome -eq 'skipped' -and $handed.Count -eq 2) "a session with no id is skipped, and only the two stops above ran: $($o.outcome), $($o.reason); calls: $($handed -join '; ')"

    $o = Outcome $ran $engineId
    Check ($o.outcome -eq 'skipped' -and $o.reason -match 'Now (keep|review)') "a main checkout's engine/target built today is refused, even forged safe (#350): $($o.outcome), $($o.reason)"
    Check (Test-Path -LiteralPath (Join-Path $engineTarget 'debug\engine.exe')) '  ...and what it holds is still there'

    $c = $ran.Report.counts
    Check ($c.done -eq 4 -and $c.skipped -eq 12 -and $c.failed -eq 0) "the report counts 4 done, 12 skipped and none failed (got $($c.done), $($c.skipped) and $($c.failed))"
    Check ($ran.Report.planHash -eq $forged.Hash) 'the report names the plan it ran by its hash'
}
finally { Remove-TestRoot -Keep:$Keep }
Exit-Test
