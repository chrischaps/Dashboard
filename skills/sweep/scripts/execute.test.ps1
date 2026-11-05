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

  Locks (#256): a lock naming a dead pid, or a pid now another program's, no longer holds a
  worktree: clean and closed it is unlocked and removed, its folder gone it is unlocked and
  pruned, and with unmerged work or an open issue the other rules still hold it, locked. A
  lock naming a running claude (a real process of that name), a lock with no pid and a lock
  that only resembles the form all stay, and so does a lock taken since the plan.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/execute.test.ps1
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
    return [pscustomobject]@{ Code = $code; Out = ($out -join "`n") }
}
function Write-Utf8([string]$Path, [string]$Text) { [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding $false)) }

$root = Join-Path ([IO.Path]::GetTempPath()) ('sweep-test-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $root | Out-Null
Write-Host "SWEEP execute test in $root" -ForegroundColor Cyan
try {
    # ------------------------------------------------------------ the repo and its origin

    $origin = Join-Path $root 'origin.git'
    $repo = Join-Path $root 'app'
    G $root init --quiet --bare --initial-branch=main $origin
    G $root clone --quiet $origin $repo
    G $repo config user.email 'sweep-test@example.invalid'
    G $repo config user.name 'Sweep test'
    G $repo config commit.gpgsign false
    Write-Utf8 (Join-Path $repo 'README.md') "app`n"
    Write-Utf8 (Join-Path $repo '.gitignore') "target/`nnode_modules/`n"
    G $repo add -A
    G $repo commit --quiet -m 'start'
    G $repo push --quiet origin main
    G $repo remote set-head origin main

    $wts = Join-Path $root 'wt'
    $wt = @{}
    foreach ($n in @(11..16) + 19 + 20 + 22..30) {
        $wt[$n] = Join-Path $wts "app-$n"
        G $repo worktree add --quiet -b "issue-$n" $wt[$n] main
    }
    # 11: clean, closed, nothing else; the control that must go. Its ignored target/ goes too.
    New-Item -ItemType Directory -Path (Join-Path $wt[11] 'target') | Out-Null
    Write-Utf8 (Join-Path $wt[11] 'target\build.bin') 'x'
    # 12: an uncommitted file.
    Write-Utf8 (Join-Path $wt[12] 'notes.txt') "work in progress`n"
    # 13: a commit that isn't in origin/main.
    Write-Utf8 (Join-Path $wt[13] 'feature.txt') "a feature`n"
    G $wt[13] add -A
    G $wt[13] commit --quiet -m 'unmerged work'
    # 14: a live claim on origin.
    G $repo push --quiet origin "main:refs/heads/claim/issue-14"
    # 15: a busy Claude session works in it (see agents.json).
    # 16: clean and closed when planned; it gets a commit after the plan, and that commit is
    #     then on origin/main too, so only the moved HEAD should stop it.

    # 19: clean and closed, with an ignored node_modules as pnpm makes it on Windows: real
    #     folders in .pnpm, and junctions to them from the top and from each other. A
    #     package sorts before a junction that points at it, as @babel+code-frame does before
    #     @babel+core/node_modules/@babel/code-frame (#206). One more junction points outside
    #     the worktree, at a file nothing may delete.
    $nm = Join-Path $wt[19] 'node_modules'
    foreach ($pkg in @('a', 'b')) {
        $dir = Join-Path $nm ".pnpm\$pkg@1.0.0\node_modules\$pkg"
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        Write-Utf8 (Join-Path $dir 'index.js') "module.exports = '$pkg'`n"
    }
    function New-Junction([string]$Link, [string]$Target) { & cmd.exe /c mklink /J "$Link" "$Target" | Out-Null }
    New-Junction (Join-Path $nm '.pnpm\b@1.0.0\node_modules\a') (Join-Path $nm '.pnpm\a@1.0.0\node_modules\a')
    New-Junction (Join-Path $nm 'a') (Join-Path $nm '.pnpm\a@1.0.0\node_modules\a')
    New-Junction (Join-Path $nm 'b') (Join-Path $nm '.pnpm\b@1.0.0\node_modules\b')
    $outside = Join-Path $root 'outside'
    New-Item -ItemType Directory -Path $outside | Out-Null
    Write-Utf8 (Join-Path $outside 'precious.txt') "not the worktree's`n"
    New-Junction (Join-Path $nm 'linked') $outside
    # And a path past 260 characters, as pnpm's run, which git refuses without core.longpaths.
    $deep = '\\?\' + (Join-Path $nm ('.pnpm\b@1.0.0\node_modules\b\' + (@('a-folder-name-forty-characters-long-xxxx') * 6 -join '\')))
    [void][IO.Directory]::CreateDirectory($deep)
    [IO.File]::WriteAllText("$deep\deep.js", 'x')

    # Locks (#256), held by real processes: a claude.exe that runs, another program that runs,
    # and a pid whose process has exited.
    $claudeExe = Join-Path $root 'claude.exe'
    Copy-Item -LiteralPath (Join-Path $env:SystemRoot 'System32\PING.EXE') -Destination $claudeExe
    $liveClaude = Start-Process -FilePath $claudeExe -ArgumentList '-n', '600', '127.0.0.1' -WindowStyle Hidden -PassThru
    $otherProgram = Start-Process -FilePath 'PING.EXE' -ArgumentList '-n', '600', '127.0.0.1' -WindowStyle Hidden -PassThru
    $exited = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', 'exit' -WindowStyle Hidden -PassThru
    $exited.WaitForExit()
    $deadPid = $exited.Id
    function Lock-Worktree([int]$N, [string]$Reason) { G $repo worktree lock --reason $Reason $wt[$N] }
    function Get-LockLine([int]$N) {
        $at = $false
        foreach ($l in @(& git -C $repo worktree list --porcelain)) {
            if ($l -like 'worktree *') { $at = ((ConvertTo-NormPath $l.Substring(9)) -eq (ConvertTo-NormPath $wt[$N])) }
            elseif ($at -and $l -like 'locked*') { return $l }
        }
        return $null
    }
    # 22: clean and closed, its session long gone. Removed.
    Lock-Worktree 22 "claude session app-22 (pid $deadPid)"
    # 23: a claude process still holds it.
    Lock-Worktree 23 "claude session app-23 (pid $($liveClaude.Id))"
    # 24: locked by hand, with no pid. 30: resembles the form, but somebody wrote more.
    Lock-Worktree 24 'keeping this one for the demo'
    Lock-Worktree 30 "claude session app-30 (pid $deadPid) do not touch"
    # 25: its pid is alive, but it is another program now. Removed.
    Lock-Worktree 25 "claude session app-25 (pid $($otherProgram.Id))"
    # 26: its session is gone, and so is its folder. git won't prune a locked record.
    Lock-Worktree 26 "claude session app-26 (pid $deadPid)"
    & cmd.exe /c rd /s /q "$($wt[26])" 2>$null | Out-Null
    # 27: dead lock, unmerged work. 28: dead lock, issue still open. The other rules hold both.
    Lock-Worktree 27 "claude session app-27 (pid $deadPid)"
    Write-Utf8 (Join-Path $wt[27] 'feature.txt') "more work`n"
    G $wt[27] add -A
    G $wt[27] commit --quiet -m 'unmerged behind a dead lock'
    Lock-Worktree 28 "claude session app-28 (pid $deadPid)"
    # 29: no lock when planned; one is taken after the plan, below.

    # A week-old cache (safe) beside the repos.
    $cache = Join-Path $root 'target-old'
    New-Item -ItemType Directory -Path (Join-Path $cache 'debug') | Out-Null
    Write-Utf8 (Join-Path $cache 'debug\lib.rlib') 'x'
    $old = (Get-Date).AddDays(-7)
    foreach ($p in @((Join-Path $cache 'debug\lib.rlib'), (Join-Path $cache 'debug'), $cache)) { (Get-Item -LiteralPath $p).LastWriteTime = $old }

    # ------------------------------------------------------------ the seams

    $agents = Join-Path $root 'agents.json'
    Write-Utf8 $agents (ConvertTo-Json -Depth 4 -InputObject @(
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
    ))
    $issues = Join-Path $root 'issues.json'
    Write-Utf8 $issues '{ "11": "CLOSED", "19": "CLOSED","12": "CLOSED", "13": "CLOSED", "14": "CLOSED", "15": "CLOSED", "16": "CLOSED", "17": "CLOSED", "18": "CLOSED", "20": "CLOSED", "21": "CLOSED", "22": "CLOSED", "23": "CLOSED", "24": "CLOSED", "25": "CLOSED", "26": "CLOSED", "27": "CLOSED", "28": "OPEN", "29": "CLOSED", "30": "CLOSED" }'
    $env:SWEEP_TEST_AGENTS = $agents
    $env:SWEEP_TEST_ISSUES = $issues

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

    $planPath = Join-Path $root 'plan.json'
    $inv = Invoke-Sweep 'inventory.ps1' @('-Root', $root, '-Out', $planPath)
    Check ($inv.Code -eq 0 -and (Test-Path $planPath)) 'the inventory writes a plan'
    $plan = [IO.File]::ReadAllText($planPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $items = @($plan.items | ForEach-Object { $_ })
    function Item([string]$Id) { $items | Where-Object { $_.id -eq $Id } | Select-Object -First 1 }
    function WtId([int]$N) { "worktree:$(ConvertTo-NormPath $wt[$N])" }
    $cacheId = "cache:$(ConvertTo-NormPath $cache)"

    Check ((Item (WtId 11)).verdict -eq 'safe') 'the inventory calls the clean closed worktree safe'
    Check ((Item (WtId 12)).verdict -eq 'review') 'the inventory holds the dirty worktree for review'
    Check ((Item (WtId 13)).verdict -eq 'review') 'the inventory holds the unmerged worktree for review'
    Check ((Item (WtId 14)).verdict -eq 'keep') 'the inventory keeps the claimed worktree'
    Check ((Item (WtId 15)).verdict -eq 'keep') 'the inventory keeps the worktree with a busy session'
    Check ((Item 'session:sess-busy-15').verdict -eq 'keep') 'the inventory keeps the busy session'
    Check ((Item (WtId 19)).verdict -eq 'safe') 'the inventory calls the clean closed worktree with pnpm junctions safe'
    Check ((Item $cacheId).verdict -eq 'safe') 'the inventory calls the old cache safe'
    $idle = Item 'session:a17a17a1-0000-4000-8000-000000000017'
    Check ($idle.verdict -eq 'safe') 'the inventory calls the idle session on a closed issue safe'
    Check ((@($idle.action.command) -join ' ') -eq 'claude stop a17a17a1') "  ...and its command stops it by the short id: $(@($idle.action.command) -join ' ')"

    # #241: what the schema requires of a session is there whatever the entry left out. One
    # null here fails the run, and the whole plan goes with it.
    $sessionItems = @($items | Where-Object { $_.kind -eq 'session' })
    Check (@($sessionItems | Where-Object { $_.evidence.status -isnot [string] -or -not $_.evidence.status }).Count -eq 0) 'no session item has a null evidence.status'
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

    # #256: what the plan says of each lock, and why.
    $i22 = Item (WtId 22)
    Check ($i22.verdict -eq 'safe' -and $i22.reason -match "pid $deadPid") "a clean closed worktree whose lock names a dead pid is safe: $($i22.verdict), $($i22.reason)"
    Check ($i22.evidence.locked -and $i22.evidence.lockReason -eq "claude session app-22 (pid $deadPid)" -and $i22.evidence.lockPid -eq $deadPid -and $i22.evidence.lockPidAlive -eq $false) '  ...and its evidence holds the reason, the pid and that the pid is dead'
    Check ($i22.action.note -match 'unlock') "  ...and its action says the lock goes first: $($i22.action.note)"
    $i23 = Item (WtId 23)
    Check ($i23.verdict -eq 'keep' -and $i23.reason -match 'running Claude session' -and $i23.evidence.lockPidAlive -eq $true) "a lock naming a live claude pid stays keep: $($i23.verdict), $($i23.reason)"
    $i24 = Item (WtId 24)
    Check ($i24.verdict -eq 'keep' -and $i24.reason -match 'keeping this one' -and $null -eq $i24.evidence.lockPid -and $null -eq $i24.evidence.lockPidAlive) "a lock with no pid stays keep: $($i24.verdict), $($i24.reason)"
    $i30 = Item (WtId 30)
    Check ($i30.verdict -eq 'keep' -and $null -eq $i30.evidence.lockPid) "a lock that only resembles the form stays keep: $($i30.verdict), $($i30.reason)"
    $i25 = Item (WtId 25)
    Check ($i25.verdict -eq 'safe' -and $i25.evidence.lockPidAlive -eq $false) "a lock whose pid is now another program's counts as dead: $($i25.verdict), $($i25.reason)"
    $i26 = Item (WtId 26)
    Check ($i26.verdict -eq 'safe' -and $i26.action.type -eq 'worktree-prune') "a dead lock on a folder that is gone is safe to prune: $($i26.verdict), $($i26.action.type)"
    $i27 = Item (WtId 27)
    Check ($i27.verdict -eq 'review' -and $i27.reason -match 'not in') "a dead lock with unmerged work goes to review: $($i27.verdict), $($i27.reason)"
    $i28 = Item (WtId 28)
    Check ($i28.verdict -eq 'keep' -and $i28.reason -match 'open') "a dead lock on an open issue stays keep: $($i28.verdict), $($i28.reason)"
    Check ((Item (WtId 29)).evidence.locked -eq $false -and $null -eq (Item (WtId 29)).evidence.lockReason) 'a worktree with no lock has no lock evidence'

    # A dry run names the unlock, and clears nothing.
    $lockIds = Join-Path $root 'dry-lock-ids.txt'
    Write-Utf8 $lockIds $i22.id
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $planPath, '-PlanHash', $plan.planHash, '-IdsFile', $lockIds, '-DryRun', '-Report', (Join-Path $root 'dry-lock-report.json'))
    $dry = @(([IO.File]::ReadAllText((Join-Path $root 'dry-lock-report.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    Check ($r.Code -eq 0 -and $dry[0].outcome -eq 'would-run' -and $dry[0].reason -match 'worktree unlock') "the dry run of a dead lock names the unlock: $($dry[0].reason)"
    Check ((Get-LockLine 22) -and (Test-Path -LiteralPath $wt[22])) '  ...and the lock is still there'

    # The dry run shows the same command.
    $dryIds = Join-Path $root 'dry-ids.txt'
    Write-Utf8 $dryIds $idle.id
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $planPath, '-PlanHash', $plan.planHash, '-IdsFile', $dryIds, '-DryRun', '-Report', (Join-Path $root 'dry-report.json'))
    $dry = @(([IO.File]::ReadAllText((Join-Path $root 'dry-report.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    Check ($r.Code -eq 0 -and $dry[0].outcome -eq 'would-run' -and $dry[0].reason -eq 'claude stop a17a17a1') "the dry run would run: $($dry[0].reason)"
    Check (-not (Test-Path -LiteralPath $calls)) '  ...and calls nothing'

    # #205: a plan from a copy before #170 holds the full uuid; the dry run still names the short id.
    $old = [IO.File]::ReadAllText($planPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    ($old.items | Where-Object { $_.id -eq $idle.id }).action.command = @('claude', 'stop', $idle.evidence.sessionId)
    $old.planHash = Get-PlanHash @($old.items)
    $oldPath = Join-Path $root 'old-plan.json'
    Write-Utf8 $oldPath (ConvertTo-Json -InputObject $old -Depth 20)
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $oldPath, '-PlanHash', $old.planHash, '-IdsFile', $dryIds, '-DryRun', '-Report', (Join-Path $root 'old-dry-report.json'))
    $dry = @(([IO.File]::ReadAllText((Join-Path $root 'old-dry-report.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    Check ($r.Code -eq 0 -and $dry[0].reason -eq 'claude stop a17a17a1') "a plan holding the full uuid dry-runs as the short id: $($dry[0].reason)"

    # ------------------------------------------------------------ a hash that doesn't match

    $tampered = [IO.File]::ReadAllText($planPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    ($tampered.items | Where-Object { $_.id -eq (WtId 12) }).verdict = 'safe'
    $tamperedPath = Join-Path $root 'tampered.json'
    Write-Utf8 $tamperedPath (ConvertTo-Json -InputObject $tampered -Depth 20)
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $tamperedPath, '-PlanHash', $plan.planHash, '-AllSafe', '-Report', (Join-Path $root 'tampered-report.json'))
    Check ($r.Code -ne 0 -and $r.Out -match 'Refusing the plan') 'a plan whose items no longer hash to the hash shown is refused whole'
    Check (Test-Path -LiteralPath $wt[12]) '  ...and the dirty worktree is untouched'
    Check (-not (Test-Path (Join-Path $root 'tampered-report.json'))) '  ...and nothing ran, so there is no report'

    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $planPath, '-PlanHash', ('sha256:' + ('0' * 64)), '-AllSafe')
    Check ($r.Code -ne 0 -and $r.Out -match 'Refusing the plan') 'a plan is refused when the hash asked for is not its own'

    # ------------------------------------------------------------ the forged plan

    # Everything marked safe, with a hash that matches: what a model retyping the plan, or
    # anyone editing it, could hand the executor. The live re-check is all that stands between.
    $forged = [IO.File]::ReadAllText($planPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    foreach ($i in @($forged.items | ForEach-Object { $_ })) {
        $i.verdict = 'safe'
        $i.reason = 'forged'
        if ($i.action) { $i.action.manual = $false }
    }
    $forged.planHash = Get-PlanHash @($forged.items | ForEach-Object { $_ })
    $forgedPath = Join-Path $root 'forged.json'
    Write-Utf8 $forgedPath (ConvertTo-Json -InputObject $forged -Depth 20)

    # Move 16's HEAD after the plan, and put that commit on origin/main, so only HEAD differs.
    Write-Utf8 (Join-Path $wt[16] 'later.txt') "later`n"
    G $wt[16] add -A
    G $wt[16] commit --quiet -m 'later'
    G $wt[16] push --quiet origin 'HEAD:main'

    $ids = Join-Path $root 'ids.txt'
    $idle17 = 'session:a17a17a1-0000-4000-8000-000000000017'
    $gone18 = 'session:b18b18b1-0000-4000-8000-000000000018'
    # 29: locked after the plan, naming a dead pid. Dead or not, the plan never showed this lock.
    Lock-Worktree 29 "claude session app-29 (pid $deadPid)"
    Write-Utf8 $ids ((@((WtId 11), (WtId 19),(WtId 12), (WtId 13), (WtId 14), (WtId 15), (WtId 16), (WtId 20), (WtId 22), (WtId 23), (WtId 24), (WtId 25), (WtId 26), (WtId 27), (WtId 28), (WtId 29), (WtId 30), 'session:sess-busy-15', $idle17, $gone18, $unread20, $noKind21, $bare.id, $cacheId)) -join "`n")
    $reportPath = Join-Path $root 'report.json'
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $forgedPath, '-PlanHash', $forged.planHash, '-IdsFile', $ids, '-Report', $reportPath)
    Check ($r.Code -eq 0 -and (Test-Path $reportPath)) 'the executor runs the forged plan and writes a report'
    if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
    $report = [IO.File]::ReadAllText($reportPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $results = @($report.results | ForEach-Object { $_ })
    function Outcome([string]$Id) { ($results | Where-Object { $_.id -eq $Id } | Select-Object -First 1) }

    foreach ($case in @(
        @{ n = 12; what = 'a dirty worktree'; why = 'uncommitted' },
        @{ n = 13; what = 'a worktree with an unmerged commit'; why = 'not in origin/main' },
        @{ n = 14; what = 'a worktree with a live claim'; why = 'live claim' },
        @{ n = 15; what = 'a worktree with a busy session in it'; why = 'Claude session is open' }
    )) {
        $o = Outcome (WtId $case.n)
        Check (Test-Path -LiteralPath $wt[$case.n]) "$($case.what) is never removed, even marked safe"
        Check ($o.outcome -eq 'skipped' -and $o.reason -match $case.why) "  ...it is skipped, because: $($o.reason)"
    }
    Check (Test-Path -LiteralPath (Join-Path $wt[12] 'notes.txt')) '  the dirty worktree still has its uncommitted file'
    Check ((& git -C $wt[13] log -1 --format=%s) -eq 'unmerged work') '  the unmerged commit is still there'

    $o = Outcome 'session:sess-busy-15'
    Check ($o.outcome -eq 'skipped' -and $o.reason -match 'busy') "a busy session is never stopped: $($o.reason)"

    $o = Outcome (WtId 16)
    Check ((Test-Path -LiteralPath $wt[16]) -and $o.outcome -eq 'skipped' -and $o.reason -match 'HEAD moved') "a worktree whose HEAD moved since the plan is skipped: $($o.reason)"

    $o = Outcome (WtId 11)
    Check ((-not (Test-Path -LiteralPath $wt[11])) -and $o.outcome -eq 'done') 'control: the clean worktree on a closed issue is removed'
    Check ((& git -C $repo branch --list 'issue-11') -match 'issue-11') '  ...with git worktree remove, so its branch is kept'
    # #206: git worktree remove failed with 'Directory not empty' on pnpm's junctions.
    $o = Outcome (WtId 19)
    Check ((-not (Test-Path -LiteralPath $wt[19])) -and $o.outcome -eq 'done') "the clean worktree with pnpm junctions in its node_modules is removed: $($o.outcome), $($o.reason)"
    Check (Test-Path -LiteralPath (Join-Path $outside 'precious.txt')) '  ...and the folder a junction in it pointed at, outside it, is untouched'
    $o = Outcome $cacheId
    Check ((-not (Test-Path -LiteralPath $cache)) -and $o.outcome -eq 'done') 'control: the week-old cache is deleted'

    # #170: `claude stop` was handed the full uuid, and every stop failed with "No job matching".
    $o = Outcome $idle17
    $handed = @(if (Test-Path -LiteralPath $calls) { Get-Content -LiteralPath $calls })
    Check ($o.outcome -eq 'done') "the idle session on a closed issue is stopped: $($o.outcome), $($o.reason)"
    Check ($handed -contains 'stop a17a17a1') "  ...claude stop is handed the short id (calls: $($handed -join '; '))"
    Check (-not ($handed | Where-Object { $_ -match '-0000-4000-' })) '  ...and never a full uuid'
    Check (-not (Get-Content -LiteralPath $agents -Raw).Contains('a17a17a1')) '  ...and it no longer runs'
    $o = Outcome $gone18
    Check ($o.outcome -eq 'skipped' -and $o.reason -match 'already ended') "a session that ended before its stop is skipped, not failed: $($o.outcome), $($o.reason)"
    Check ($handed -contains 'stop b18b18b1') '  ...after its stop was tried and found no job'
    $o = Outcome $unread20
    Check ($o.outcome -eq 'skipped' -and $o.reason -match 'status is unknown') "a session of unknown status is never stopped, even marked safe: $($o.outcome), $($o.reason)"
    Check (-not ($handed -contains 'stop c20c20c2')) '  ...claude stop is never called for it'
    Check ((Test-Path -LiteralPath $wt[20]) -and (Outcome (WtId 20)).outcome -eq 'skipped') '  ...and the worktree it is in stays'
    $o = Outcome $noKind21
    Check ($o.outcome -eq 'skipped' -and $o.reason -match 'kind is unknown' -and -not ($handed -contains 'stop d21d21d1')) "a session of unknown kind is never stopped, even marked safe: $($o.outcome), $($o.reason)"
    $o = Outcome $bare.id
    Check ($o.outcome -eq 'skipped' -and $handed.Count -eq 2) "a session with no id is skipped, and only the two stops above ran: $($o.outcome), $($o.reason); calls: $($handed -join '; ')"

    # #256: the dead locks are cleared and their worktrees go; every other lock stays, held.
    $o = Outcome (WtId 22)
    Check ((-not (Test-Path -LiteralPath $wt[22])) -and $o.outcome -eq 'done' -and $o.reason -match 'unlock') "the worktree with a dead lock is unlocked and removed: $($o.outcome), $($o.reason)"
    Check ((& git -C $repo branch --list 'issue-22') -match 'issue-22') '  ...and its branch is kept'
    $o = Outcome (WtId 25)
    Check ((-not (Test-Path -LiteralPath $wt[25])) -and $o.outcome -eq 'done') "the worktree whose lock pid is now another program's is removed: $($o.outcome), $($o.reason)"
    $o = Outcome (WtId 26)
    Check ($o.outcome -eq 'done' -and -not (@(& git -C $repo worktree list --porcelain) -match 'app-26')) "the dead lock on a gone folder is unlocked, and its record pruned: $($o.outcome), $($o.reason)"
    foreach ($case in @(
        @{ n = 23; what = 'a lock naming a live claude'; why = 'running Claude session' },
        @{ n = 24; what = 'a lock with no pid'; why = 'keeping this one' },
        @{ n = 30; what = 'a lock that only resembles the form'; why = 'do not touch' },
        @{ n = 27; what = 'a dead lock with unmerged work'; why = 'not in' },
        @{ n = 28; what = 'a dead lock on an open issue'; why = 'open' },
        @{ n = 29; what = 'a lock taken since the plan'; why = 'locked since the plan' }
    )) {
        $o = Outcome (WtId $case.n)
        Check ((Test-Path -LiteralPath $wt[$case.n]) -and (Get-LockLine $case.n)) "$($case.what) keeps its worktree and its lock, even marked safe"
        Check ($o.outcome -eq 'skipped' -and $o.reason -match $case.why) "  ...it is skipped, because: $($o.reason)"
    }

    Check ($report.counts.done -eq 7 -and $report.counts.skipped -eq 17 -and $report.counts.failed -eq 0) "the report counts 7 done, 17 skipped and none failed (got $($report.counts.done), $($report.counts.skipped) and $($report.counts.failed))"
    Check ($report.planHash -eq $forged.planHash) 'the report names the plan it ran by its hash'
}
finally {
    foreach ($p in @($liveClaude, $otherProgram)) { if ($p -and -not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; $p.WaitForExit() } }
    Remove-Item Env:SWEEP_TEST_AGENTS -ErrorAction SilentlyContinue
    Remove-Item Env:SWEEP_TEST_ISSUES -ErrorAction SilentlyContinue
    Remove-Item Env:SWEEP_TEST_CLAUDE -ErrorAction SilentlyContinue
    Remove-Item Env:SWEEP_TEST_CALLS -ErrorAction SilentlyContinue
    if (-not $Keep) {
        & cmd.exe /c rd /s /q "$root" 2>$null | Out-Null
    }
}

Write-Host ''
if ($failures.Count) {
    Write-Host ("{0} passed, {1} FAILED" -f $passes, $failures.Count) -ForegroundColor Red
    exit 1
}
Write-Host ("{0} passed" -f $passes) -ForegroundColor Green
exit 0
