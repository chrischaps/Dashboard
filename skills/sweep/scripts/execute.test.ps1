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

  A kept worktree's target/ (#254): a worktree with unmerged commits, one with uncommitted
  files and one tied to no issue each stay as they are, with a separate safe item for the
  target/, whose deletion leaves HEAD, branch, status and work unchanged and follows no
  junction out. A live session, a running process (named on its command line, or only by its
  image, as `cargo run` leaves it), a lock, a claim, a tracked file, a target/ git doesn't
  ignore, a link, an open or unreadable issue, or a write in the last day each mean no safe
  item, and a plan forged to call any of them safe still deletes nothing. Nor can a forged path reach a main checkout or
  another folder, and a session that starts after the plan stops the delete.

  Nested targets (#255): a git-ignored engine/target is listed with its own size. A tracked folder
  called target beside a manifest isn't listed.

  One rule for build output (#350): a main checkout's target/ built this week waits for a yes and
  is refused even when a plan is forged to call it safe. idle-targets.test.ps1 proves the rest of
  the rule. Here, a claimed worktree and one on an open issue keep the worktree and give up a
  target/ nobody has written to for 10 days, and hold one written today at review. A build that
  starts between the plan and the delete keeps its target/, a main checkout's or a worktree's.

  Locks (#256): a lock naming a dead pid, or a pid now another program's, no longer holds a
  worktree: clean and closed it is unlocked and removed, its folder gone it is unlocked and
  pruned, and with unmerged work or an open issue the other rules still hold it, locked. A
  lock naming a running claude (a real process of that name), a lock with no pid and a lock
  that only resembles the form all stay, and so does a lock taken since the plan.

  Closed work (#300): a squash-merged worktree, whose HEAD a merged PR had as its head
  (SWEEP_TEST_MERGED), is removed; a commit after that head, or an uncommitted file beside it,
  keeps it. A claim left on origin after its issue closed holds nothing, and one on an open
  issue still keeps it. A closed issue's target/ built minutes ago goes, and so does one behind
  a dead session's lock, while its worktree and work stay. A cache built today goes when its
  dep-info names only a closed issue's idle worktree, or a folder that is gone; built for a
  worktree with a session in it, or from a main checkout, or naming nothing, it stays.

  Phase 3 reads less (#302): a repo's claims and issue states are read once for all its
  worktrees, and trusted for -RepoTtlSeconds. What belongs to one worktree is still read right
  before it goes: a session that starts in a worktree, or a file written in one, after phase 1
  and after phase 3 has read the repo, keeps that worktree. With the window at 0, an issue
  reopened mid-sweep keeps its worktree too. The report's phases say what each phase read.

  Review build output on a yes (#321): a target/ held at review only for a rebuild's cost (an
  open issue, written today with no issue) is deleted when named by id, never under -AllSafe;
  one a session started in, or that was written to, since the plan is kept, and a review worktree named the same way is refused.

  Git-ignored files (#324): an ignored .env or folder of renders holds a clean, closed worktree at
  review, by name, and a plan forged to call it safe deletes neither. Build output, an empty
  folder and an unchanged copy of the main checkout's .claude/settings.local.json hold nothing. An
  .env that appears after the plan, or after phase 1, keeps the worktree.

  Files cargo didn't make (#348): a film in a closed worktree's target/, or in its engine/target,
  holds the worktree at review and the target/ at keep, by name and size, and one in a cache keeps
  the cache. A plan forged to call them safe is refused. A film that appears after the plan, or
  after phase 1, is still seen. A target/ with only cargo's output, doc/, tmp/ and two triples in
  it, still goes. foreign-files.test.ps1 proves the layout itself.

  Trims (#352): the incremental/ of a target/ built 3 days ago goes and the rest of it stays. It
  stays too when a build starts between the plan and the trim, and a plan forged to trim a target/
  built just now, or one a process is running in, deletes nothing. trim.test.ps1 proves the rest.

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
    # Anchored, as a game repo's is: only engine/'s own .gitignore covers engine/target (#255).
    Write-Utf8 (Join-Path $repo '.gitignore') "/target/`nnode_modules/`n__pycache__/`nbook/`nrenders/`n.env`n.claude/settings.local.json`n"
    # mdBook's output is known by the book.toml beside it (#324).
    New-Item -ItemType Directory -Path (Join-Path $repo 'docs') | Out-Null
    Write-Utf8 (Join-Path $repo 'docs\book.toml') "[book]`n"
    # Ignored, so it's in the main checkout only. Claude Code copies it into its worktrees.
    New-Item -ItemType Directory -Path (Join-Path $repo '.claude') | Out-Null
    Write-Utf8 (Join-Path $repo '.claude\settings.local.json') "{ `"permissions`": {} }`n"
    Write-Utf8 (Join-Path $repo 'Cargo.toml') "[workspace]`n"
    # The engine subtree, which builds in its own engine/target.
    New-Item -ItemType Directory -Path (Join-Path $repo 'engine') | Out-Null
    Write-Utf8 (Join-Path $repo 'engine\Cargo.toml') "[workspace]`n"
    Write-Utf8 (Join-Path $repo 'engine\.gitignore') "/target/`n"
    # A folder called target beside a manifest, which git tracks: source, not build output.
    New-Item -ItemType Directory -Path (Join-Path $repo 'tools\target') -Force | Out-Null
    Write-Utf8 (Join-Path $repo 'tools\Cargo.toml') "[package]`n"
    Write-Utf8 (Join-Path $repo 'tools\target\triple.json') "{}`n"
    G $repo add -A
    G $repo commit --quiet -m 'start'
    G $repo push --quiet origin main
    G $repo remote set-head origin main

    $wts = Join-Path $root 'wt'
    $wt = @{}
    foreach ($n in @(11..16) + 19 + 20 + 22..29 + @(30..48) + @(52..55) + @(56..60) + @(61..67) + @(71..76) + @(81..87)) {
        $wt[$n] = Join-Path $wts "app-$n"
        G $repo worktree add --quiet -b "issue-$n" $wt[$n] main
    }
    # A worktree tied to no issue: its branch and folder name no number.
    $wt[50] = Join-Path $wts 'app-spike'
    G $repo worktree add --quiet -b 'spike/an-idea' $wt[50] main
    # 11: clean, closed, nothing else; the control that must go. Its ignored target/ goes too.
    New-Item -ItemType Directory -Path (Join-Path $wt[11] 'target\debug') | Out-Null
    Write-Utf8 (Join-Path $wt[11] 'target\debug\app.exe') 'x'
    # 12: an uncommitted file.
    Write-Utf8 (Join-Path $wt[12] 'notes.txt') "work in progress`n"
    # 13: a commit that isn't in origin/main.
    Write-Utf8 (Join-Path $wt[13] 'feature.txt') "a feature`n"
    G $wt[13] add -A
    G $wt[13] commit --quiet -m 'unmerged work'
    # 14: a live claim on origin, on an open issue.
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
    Write-Utf8 (Join-Path $wt[27] 'feature.txt') "more work`n"
    G $wt[27] add -A
    G $wt[27] commit --quiet -m 'unmerged behind a dead lock'
    Lock-Worktree 28 "claude session app-28 (pid $deadPid)"
    # 29: no lock when planned; one is taken after the plan, below.

    # #254: a target/ of old build output, the kind a kept worktree should give up.
    function New-FreshTarget([string]$Worktree) {
        New-Item -ItemType Directory -Path (Join-Path $Worktree 'target\debug') -Force | Out-Null
        Write-Utf8 (Join-Path $Worktree 'target\debug\new.exe') 'x'
    }
    function New-OldTarget([string]$Worktree, [int]$Days = 7) {
        $t = Join-Path $Worktree 'target'
        New-Item -ItemType Directory -Path (Join-Path $t 'debug\deps') -Force | Out-Null
        Write-Utf8 (Join-Path $t 'debug\deps\lib.rlib') ('x' * 2048)
        $week = (Get-Date).AddDays(-$Days)
        foreach ($p in @((Join-Path $t 'debug\deps\lib.rlib'), (Join-Path $t 'debug\deps'), (Join-Path $t 'debug'), $t)) { (Get-Item -LiteralPath $p).LastWriteTime = $week }
        return $t
    }
    # 30: an unmerged commit, and a target/ with a junction in it that points outside.
    Write-Utf8 (Join-Path $wt[30] 'feature.txt') "a feature`n"
    G $wt[30] add -A
    G $wt[30] commit --quiet -m 'unmerged work in 30'
    $t30 = New-OldTarget $wt[30]
    New-Junction (Join-Path $t30 'debug\deps\linked') $outside
    (Get-Item -LiteralPath (Join-Path $t30 'debug\deps')).LastWriteTime = (Get-Date).AddDays(-7)
    # 31: an uncommitted file. 50: tied to no issue.
    Write-Utf8 (Join-Path $wt[31] 'notes.txt') "work in progress`n"
    [void](New-OldTarget $wt[31])
    [void](New-OldTarget $wt[50])
    # 32: a Claude session is in it (agents.json). 33: a process names its target/ on its command
    # line. 34: a process runs from its target/, with a command line that doesn't say so.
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
    $t36 = New-OldTarget $wt[36]
    # 37: its target/ is a junction to a folder outside the worktree. It holds a commit, or the
    # worktree would be safe, and a safe worktree's target/ has no item of its own.
    Write-Utf8 (Join-Path $wt[37] 'feature.txt') "a feature`n"
    G $wt[37] add -A
    G $wt[37] commit --quiet -m 'unmerged work in 37'
    New-Junction (Join-Path $wt[37] 'target') $outside
    # 38: written today, so it may be someone's build. It has an unmerged commit too.
    Write-Utf8 (Join-Path $wt[38] 'feature.txt') "a feature`n"
    G $wt[38] add -A
    G $wt[38] commit --quiet -m 'unmerged work in 38'
    New-Item -ItemType Directory -Path (Join-Path $wt[38] 'target\debug') -Force | Out-Null
    Write-Utf8 (Join-Path $wt[38] 'target\debug\new.exe') 'x'
    # 45 (#277): clean, merged and closed, its target/ built minutes ago. Its project cleans only
    # build output, so the inventory is asked for the target/ as an item of its own.
    New-Item -ItemType Directory -Path (Join-Path $wt[45] 'target\debug') -Force | Out-Null
    Write-Utf8 (Join-Path $wt[45] 'target\debug\fresh.exe') ('x' * 4096)
    $t45 = Join-Path $wt[45] 'target'
    # 39: locked. 14 (above) has a live claim. 40: safe in the plan, until a session starts in it.
    [void](New-OldTarget $wt[39])
    G $repo worktree lock $wt[39]
    New-FreshTarget $wt[14]
    Write-Utf8 (Join-Path $wt[40] 'feature.txt') "a feature`n"
    G $wt[40] add -A
    G $wt[40] commit --quiet -m 'unmerged work in 40'
    $t40 = New-OldTarget $wt[40]
    # 41: the same, until its HEAD moves. 42: its issue is open. 43: its issue can't be read.
    Write-Utf8 (Join-Path $wt[41] 'feature.txt') "a feature`n"
    G $wt[41] add -A
    G $wt[41] commit --quiet -m 'unmerged work in 41'
    $t41 = New-OldTarget $wt[41]
    New-FreshTarget $wt[42]
    New-FreshTarget $wt[43]
    # #350: the same three, claimed, open and unread, with a target/ nobody wrote to for 10 days.
    # 84 is on an open issue with a fresh one, which a build writes to after the plan.
    G $repo push --quiet origin "main:refs/heads/claim/issue-81"
    foreach ($n in 81, 82, 83) { [void](New-OldTarget $wt[$n] 10) }
    New-FreshTarget $wt[84]
    # #352: on open issues, with incremental/ to trim. 85 and 86 were built 3 days ago, and a build
    # starts in 85 after the plan. 87 was built just now.
    function Add-Incremental([string]$Target) {
        New-Item -ItemType Directory -Path (Join-Path $Target 'debug\.fingerprint'), (Join-Path $Target 'debug\incremental\app-1abc') -Force | Out-Null
        Write-Utf8 (Join-Path $Target 'debug\incremental\app-1abc\dep-graph.bin') ('x' * 4096)
    }
    foreach ($n in 85, 86, 87) { Add-Incremental (New-OldTarget $wt[$n] 3) }
    $days3 = (Get-Date).AddDays(-3)
    foreach ($n in 85, 86) { foreach ($e in @(Get-ChildItem -LiteralPath (Join-Path $wt[$n] 'target') -Recurse -Force | Sort-Object { $_.FullName.Length } -Descending) + (Get-Item -LiteralPath (Join-Path $wt[$n] 'target'))) { $e.LastWriteTime = $days3 } }
    # The main checkout's own target/ is made below, with #255's engine/target.

    # #300: what held a closed issue's disk back for no reason.
    # 46: squash-merged. Its commit never reaches main, but a merged PR's head is its HEAD.
    # 47: the same PR head, and one more commit after it, which no PR holds.
    # 48: a merged PR's head, and an uncommitted file beside it.
    foreach ($n in 46, 47, 48) {
        Write-Utf8 (Join-Path $wt[$n] 'feature.txt') "a feature in $n`n"
        G $wt[$n] add -A
        G $wt[$n] commit --quiet -m "squash-merged work in $n"
    }
    $prHead47 = (& git -C $wt[47] rev-parse HEAD)
    Write-Utf8 (Join-Path $wt[47] 'after.txt') "after the merge`n"
    G $wt[47] add -A
    G $wt[47] commit --quiet -m 'after the merge'
    Write-Utf8 (Join-Path $wt[48] 'notes.txt') "not committed`n"
    $merged = Join-Path $root 'merged.json'
    Write-Utf8 $merged (ConvertTo-Json -InputObject ([ordered]@{
        ((& git -C $wt[46] rev-parse HEAD)) = 7
        $prHead47 = 8
        ((& git -C $wt[48] rev-parse HEAD)) = 9
    }))
    # 52: a claim branch left on origin after its issue closed, which no reaper cleared. Clean.
    G $repo push --quiet origin "main:refs/heads/claim/issue-52"
    # 53: the same leftover claim, with unmerged work, and a fresh target/.
    G $repo push --quiet origin "main:refs/heads/claim/issue-53"
    Write-Utf8 (Join-Path $wt[53] 'feature.txt') "a feature`n"
    G $wt[53] add -A
    G $wt[53] commit --quiet -m 'unmerged work in 53'
    New-Item -ItemType Directory -Path (Join-Path $wt[53] 'target\debug') -Force | Out-Null
    Write-Utf8 (Join-Path $wt[53] 'target\debug\new.exe') 'x'
    # 54: a dead session's lock, unmerged work, a closed issue and a fresh target/. The lock
    #     used to keep the target/ whatever it said.
    Write-Utf8 (Join-Path $wt[54] 'feature.txt') "a feature`n"
    G $wt[54] add -A
    G $wt[54] commit --quiet -m 'unmerged work in 54'
    New-Item -ItemType Directory -Path (Join-Path $wt[54] 'target\debug') -Force | Out-Null
    Write-Utf8 (Join-Path $wt[54] 'target\debug\new.exe') 'x'
    Lock-Worktree 54 "claude session app-54 (pid $deadPid)"
    # 51: tied to no issue, its target/ written today: the one fresh target/ still held.
    $wt[51] = Join-Path $wts 'app-sketch'
    G $repo worktree add --quiet -b 'sketch/today' $wt[51] main
    New-Item -ItemType Directory -Path (Join-Path $wt[51] 'target\debug') -Force | Out-Null
    Write-Utf8 (Join-Path $wt[51] 'target\debug\new.exe') 'x'
    # 55: closed, with an uncommitted file; a cache beside the repos was built from it today.
    Write-Utf8 (Join-Path $wt[55] 'notes.txt') "work in progress`n"
    # Caches written minutes ago, each with the dep-info cargo leaves, naming what they built.
    function New-FreshCache([string]$Name, [string[]]$Sources) {
        $c = Join-Path $root $Name
        New-Item -ItemType Directory -Path (Join-Path $c 'debug\deps') -Force | Out-Null
        Write-Utf8 (Join-Path $c 'debug\deps\app.rlib') ('x' * 1024)
        Write-Utf8 (Join-Path $c '.rustc_info.json') '{}'
        if ($Sources) {
            $esc = @($Sources | ForEach-Object { $_ -replace ' ', '\ ' })
            Write-Utf8 (Join-Path $c 'debug\app.d') ("$c\debug\app.exe: " + ($esc -join ' ') + "`n")
        }
        return $c
    }
    $registry = Join-Path $env:USERPROFILE '.cargo\registry\src\index.crates.io-0\serde-1.0.0\src\lib.rs'
    $cacheFor55 = New-FreshCache 'target-for-55' @((Join-Path $wt[55] 'src\main.rs'), (Join-Path $wt[55] 'src\lib.rs'), $registry)
    $cacheFor32 = New-FreshCache 'target-for-32' @((Join-Path $wt[32] 'src\main.rs'))
    $cacheForMain = New-FreshCache 'target-for-main' @((Join-Path $repo 'src\main.rs'))
    $cacheForGone = New-FreshCache 'target-for-gone' @((Join-Path $root 'a place that is gone\src\main.rs'))
    $cacheUnknown = New-FreshCache 'target-unknown' @()

    # #324: clean and closed, each holding only what git ignores.
    function Add-Ignored([int]$N, [string]$Rel, [string]$Text = 'x') {
        $f = Join-Path $wt[$N] $Rel
        New-Item -ItemType Directory -Path (Split-Path -Parent $f) -Force | Out-Null
        Write-Utf8 $f $Text
    }
    # 61: an .env and a render. 63 and 64 are empty until an .env appears after the plan, below.
    Add-Ignored 61 '.env' "KEY=only-here`n"
    Add-Ignored 61 'renders\shot.png'
    # 62: every kind of build output, one in a folder whose name has a space, and an empty folder.
    foreach ($f in 'target\debug\app.exe', 'node_modules\a\index.js', 'tools\__pycache__\a.pyc', 'docs\book\index.html', 'my app\node_modules\b.js') { Add-Ignored 62 $f }
    New-Item -ItemType Directory -Path (Join-Path $wt[62] 'renders') | Out-Null
    # 65: the main checkout's settings, unchanged. 66: changed here, beside a book/ no book.toml made.
    Add-Ignored 65 '.claude\settings.local.json' "{ `"permissions`": {} }`n"
    Add-Ignored 66 '.claude\settings.local.json' "{ `"permissions`": { `"allow`": [] } }`n"
    Add-Ignored 66 'book\chapter-one.txt'
    # 67: git can't read its index, so nothing says what it holds.
    [IO.File]::WriteAllText((& git -C $wt[67] rev-parse --path-format=absolute --git-path index), 'not an index')

    # #348: clean and closed, each with a target/ git ignores. foreign-files.test.ps1 has the
    # layout's every case; these are what the plan and the executor make of it.
    # 71: a film beside cargo's own output. 72: a take in the engine's nested target/.
    Add-Ignored 71 'target\debug\deps\lib.rlib'
    Add-Ignored 71 'target\showcase\orrery.mkv' ('f' * 5000)
    Add-Ignored 71 'target\showcase\notes.txt' 'takes'
    Add-Ignored 72 'engine\target\release\deps\lib.rlib'
    Add-Ignored 72 'engine\target\showcase\take.wav'
    # 73: only cargo's, with docs, test output, a wasm and an Android triple, and a target folder in it.
    foreach ($f in '.rustc_info.json', 'debug\.fingerprint\a\dep', 'debug\app.exe', 'debug\app.d', 'doc\app\index.html', 'tmp\shot.png', 'worklet\.rustc_info.json',
        'worklet\worklet\.fingerprint\a\dep', 'wasm32-unknown-unknown\web-release\.fingerprint\a\dep', 'wasm32-unknown-unknown\web-release\app.wasm',
        'aarch64-linux-android\debug\.fingerprint\a\dep', 'aarch64-linux-android\debug\libapp.so') { Add-Ignored 73 "target\$f" }
    # 74: the same, unmerged, so only its target/ goes. 75: like 71, but the film appears after
    # phase 1. 76: unmerged, and its film appears after the plan.
    foreach ($n in 74, 76) {
        Write-Utf8 (Join-Path $wt[$n] 'feature.txt') "a feature`n"
        G $wt[$n] add -A
        G $wt[$n] commit --quiet -m "unmerged work in $n"
    }
    foreach ($n in 74, 75, 76) { Add-Ignored $n 'target\debug\app.exe'; Add-Ignored $n 'target\doc\app\index.html' }
    # Two caches: one with a film in it, and one that gets its film after phase 1.
    $cacheFilm = New-FreshCache 'target-film' @((Join-Path $root 'a place that is gone\src\main.rs'))
    New-Item -ItemType Directory -Path (Join-Path $cacheFilm 'showcase') | Out-Null
    Write-Utf8 (Join-Path $cacheFilm 'showcase\canopy.mov') 'film'
    $cacheLate = New-FreshCache 'target-late' @((Join-Path $root 'a place that is gone\src\main.rs'))
    # Another main checkout, with a film in its target/ that `cargo clean` would delete.
    $studio = Join-Path $root 'studio'
    G $root init --quiet --initial-branch=main $studio
    Write-Utf8 (Join-Path $studio '.gitignore') "/target/`n"
    foreach ($f in 'debug\app.exe', 'showcase\canopy.mkv') {
        New-Item -ItemType Directory -Path (Split-Path -Parent (Join-Path $studio "target\$f")) | Out-Null
        Write-Utf8 (Join-Path $studio "target\$f") 'x'
    }

    # #350: a third, with nobody in it, and build output 10 days old at its root and in its engine.
    $cold = Join-Path $root 'cold'
    G $root clone --quiet $origin $cold
    [void](New-OldTarget $cold 10)
    [void](New-OldTarget (Join-Path $cold 'engine') 10)

    # A week-old cache (safe) beside the repos.
    $cache = Join-Path $root 'target-old'
    New-Item -ItemType Directory -Path (Join-Path $cache 'debug') | Out-Null
    Write-Utf8 (Join-Path $cache 'debug\lib.rlib') 'x'
    Write-Utf8 (Join-Path $cache '.rustc_info.json') '{}'
    $old = (Get-Date).AddDays(-7)
    foreach ($p in @((Join-Path $cache 'debug\lib.rlib'), (Join-Path $cache 'debug'), (Join-Path $cache '.rustc_info.json'), $cache)) { (Get-Item -LiteralPath $p).LastWriteTime = $old }

    # The main checkout's build output, at the root and in the engine (#255).
    $rootTarget = Join-Path $repo 'target'
    $engineTarget = Join-Path $repo 'engine\target'
    foreach ($d in @($rootTarget, $engineTarget)) {
        New-Item -ItemType Directory -Path (Join-Path $d 'debug') | Out-Null
    }
    Write-Utf8 (Join-Path $rootTarget 'debug\app.exe') ('r' * 512)
    Write-Utf8 (Join-Path $engineTarget 'debug\engine.exe') ('e' * 2048)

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
        [ordered]@{ status = 'idle'; startedAt = 0 },
        # 32: idle, but a session in a worktree can start building at any moment.
        [ordered]@{ pid = 999995; id = 'e32e32e3'; sessionId = 'e32e32e3-0000-4000-8000-000000000032'; name = 'Target test (#32)'; cwd = $wt[32]; kind = 'background'; status = 'idle'; startedAt = 0 }
    ))
    $issues = Join-Path $root 'issues.json'
    Write-Utf8 $issues '{ "46": "CLOSED", "47": "CLOSED", "48": "CLOSED", "52": "CLOSED", "53": "CLOSED", "54": "CLOSED", "55": "CLOSED", "11": "CLOSED", "19": "CLOSED","12": "CLOSED", "13": "CLOSED", "14": "OPEN", "15": "CLOSED", "16": "CLOSED", "17": "CLOSED", "18": "CLOSED", "20": "CLOSED", "21": "CLOSED", "30": "CLOSED", "31": "CLOSED", "32": "CLOSED", "33": "CLOSED", "34": "CLOSED", "35": "CLOSED", "36": "CLOSED", "37": "CLOSED", "38": "CLOSED", "39": "OPEN", "40": "CLOSED", "41": "CLOSED", "42": "OPEN", "22": "CLOSED", "23": "CLOSED", "24": "CLOSED", "25": "CLOSED", "26": "CLOSED", "27": "CLOSED", "28": "OPEN", "29": "CLOSED", "44": "CLOSED", "45": "CLOSED", "56": "CLOSED", "57": "CLOSED", "58": "CLOSED", "59": "CLOSED", "60": "CLOSED", "61": "CLOSED", "62": "CLOSED", "63": "CLOSED", "64": "CLOSED", "65": "CLOSED", "66": "CLOSED", "67": "CLOSED", "71": "CLOSED", "72": "CLOSED", "73": "CLOSED", "74": "CLOSED", "75": "CLOSED", "76": "CLOSED", "81": "OPEN", "82": "OPEN", "84": "OPEN", "85": "OPEN", "86": "OPEN", "87": "OPEN" }'
    $env:SWEEP_TEST_AGENTS = $agents
    $env:SWEEP_TEST_ISSUES = $issues
    $env:SWEEP_TEST_MERGED = $merged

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

    # #254: two processes in worktrees' target/. One is named on its command line and runs from
    # elsewhere. The other is ping, copied in so that it can run from there, with only a relative
    # path on its command line, as `cargo run` leaves a game.
    $byName = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-Command', "`"Start-Sleep -Seconds 600 # $(Join-Path $t33 'debug')`"") -WindowStyle Hidden -PassThru
    # Until its command line is there to be read, it can't be seen.
    for ($w = 0; $w -lt 50 -and -not (Get-CimInstance Win32_Process -Filter "ProcessId = $($byName.Id)").CommandLine; $w++) { Start-Sleep -Milliseconds 100 }
    $ping = Join-Path $env:WINDIR 'System32\PING.EXE'
    Copy-Item -LiteralPath $ping -Destination (Join-Path $t34 'debug\game.exe')
    (Get-Item -LiteralPath (Join-Path $t34 'debug')).LastWriteTime = (Get-Date).AddDays(-7)
    $here = [Environment]::CurrentDirectory
    [Environment]::CurrentDirectory = $wt[34]
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = 'target\debug\game.exe'
    $start.Arguments = '-n 600 -w 1000 127.0.0.1'
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $byImage = [Diagnostics.Process]::Start($start)
    [Environment]::CurrentDirectory = $here

    # ------------------------------------------------------------ the honest plan

    $planPath = Join-Path $root 'plan.json'
    $targetsFor = Join-Path $root 'targets-for.txt'
    Write-Utf8 $targetsFor $wt[45]
    $inv = Invoke-Sweep 'inventory.ps1' @('-Root', $root, '-Out', $planPath, '-TargetsForFile', $targetsFor)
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

    # #255: a game repo builds in engine/target, which the plan didn't see.
    $engineId = "repo-target:$(ConvertTo-NormPath $engineTarget)"
    $e = Item $engineId
    Check ($e -and $e.kind -eq 'repo-target' -and $e.verdict -eq 'keep' -and $e.reason -match 'Claude session is open') "a nested engine/target is listed as a repo-target, kept by the sessions in its checkout: $($e.verdict), $($e.reason)"
    Check ($e.label -eq 'app/engine/target') "  ...labelled by where it is: $($e.label)"
    Check ($e.sizeBytes -eq 2048 -and $e.evidence.files -eq 1) "  ...with its own size: $($e.sizeBytes) bytes in $($e.evidence.files) file"
    Check ($e.action.type -eq 'delete-dir' -and -not $e.action.manual -and @($e.action.command).Count -eq 0) "  ...and Sweep can delete it itself, with no command (#350): $($e.action.type)"
    $r0 = Item "repo-target:$(ConvertTo-NormPath $rootTarget)"
    Check ($r0 -and $r0.label -eq 'app/target' -and $r0.sizeBytes -eq 512) "the root target/ is still its own item, its size apart: $($r0.label), $($r0.sizeBytes) bytes"
    Check (-not (Item "repo-target:$(ConvertTo-NormPath (Join-Path $repo 'tools\target'))")) 'a tracked folder called target beside a manifest is not listed'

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
    Check ((Item (WtId 29)).evidence.locked -eq $false -and $null -eq (Item (WtId 29)).evidence.lockReason) 'a worktree with no lock has no lock evidence'

    # A dry run names the unlock, and clears nothing.
    $lockIds = Join-Path $root 'dry-lock-ids.txt'
    Write-Utf8 $lockIds $i22.id
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $planPath, '-PlanHash', $plan.planHash, '-IdsFile', $lockIds, '-DryRun', '-Report', (Join-Path $root 'dry-lock-report.json'))
    $dry = @(([IO.File]::ReadAllText((Join-Path $root 'dry-lock-report.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    Check ($r.Code -eq 0 -and $dry[0].outcome -eq 'would-run' -and $dry[0].reason -match 'worktree unlock') "the dry run of a dead lock names the unlock: $($dry[0].reason)"
    Check ((Get-LockLine 22) -and (Test-Path -LiteralPath $wt[22])) '  ...and the lock is still there'

    # #254: each worktree keeps its verdict, and its target/ gets one of its own.
    function TgId([int]$N) { "worktree-target:$(ConvertTo-NormPath (Join-Path $wt[$N] 'target'))" }
    $tg = Item (TgId 30)
    Check ((Item (WtId 30)).verdict -eq 'review' -and (Item (WtId 30)).reason -match 'not in origin/main') 'a worktree with an unmerged commit is held for review'
    Check ($tg.kind -eq 'worktree-target' -and $tg.verdict -eq 'safe') "  ...with a separate safe item for its target/: $($tg.verdict), $($tg.reason)"
    Check ($tg.sizeBytes -ge 2048) "  ...and that item's size: $($tg.sizeBytes) bytes"
    Check ((Item (WtId 30)).evidence.targetBytes -eq $tg.sizeBytes -and (Item (WtId 30)).sizeBytes -lt 2048) "  ...which the worktree's own size leaves out, so it counts once: $((Item (WtId 30)).sizeBytes) bytes"
    Check ((Item (WtId 31)).verdict -eq 'review' -and (Item (TgId 31)).verdict -eq 'safe') 'a worktree with uncommitted files is reviewed, and its target/ is safe'
    $spikeTarget = "worktree-target:$(ConvertTo-NormPath (Join-Path $wt[50] 'target'))"
    Check ((Item (WtId 50)).verdict -eq 'keep' -and (Item (WtId 50)).reason -match 'Not tied' -and (Item $spikeTarget).verdict -eq 'safe') 'a worktree tied to no issue is kept, and its target/ is safe'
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
    Check (-not (Item (TgId 11))) 'a safe worktree has no target/ item: its target/ goes with it'
    # #277: unless Signal asks for one, for a project that cleans only build output.
    $o = Item (TgId 45)
    Check ((Item (WtId 45)).verdict -eq 'safe' -and $o.verdict -eq 'safe' -and $o.reason -match 'worktree is safe to remove') "a target/ asked for apart from its safe worktree is safe though built today: $($o.verdict), $($o.reason)"
    Check ($o.evidence.worktreeVerdict -eq 'safe' -and $o.evidence.hoursSinceWrite -lt 1 -and $o.sizeBytes -ge 4096) "  ...its evidence says why: worktree $($o.evidence.worktreeVerdict), written $($o.evidence.hoursSinceWrite) h ago, $($o.sizeBytes) bytes"
    Check ((Item (WtId 45)).sizeBytes -lt 4096) "  ...and the worktree's own size leaves it out: $((Item (WtId 45)).sizeBytes) bytes"
    Check (-not (Item "worktree-target:$(ConvertTo-NormPath (Join-Path $repo 'target'))")) "  ...and a main checkout's target/ is only ever a repo-target"

    # #300: the rules that held a closed issue's disk back, each as it is now.
    function CacheId([string]$Path) { "cache:$(ConvertTo-NormPath $Path)" }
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

    # The plan the schema checks: what signald would refuse a whole run over.
    $safeTg = @($items | Where-Object { $_.kind -eq 'worktree-target' -and $_.verdict -eq 'safe' })
    Check (@($safeTg | Where-Object { $_.evidence.ignored -ne $true -or $_.evidence.isLink -or $_.evidence.trackedCount -ne 0 -or ($_.evidence.hoursSinceWrite -lt 168 -and ($_.evidence.claimLive -or ($_.evidence.worktreeVerdict -ne 'safe' -and -not $_.evidence.issueClosed -and ($_.evidence.issueNumber -or $_.evidence.hoursSinceWrite -lt 24)))) -or ($_.evidence.locked -and $_.evidence.lockPidAlive -ne $false) -or @($_.evidence.usedBy).Count -or @($_.evidence.liveSessions).Count }).Count -eq 0) "the $($safeTg.Count) safe target/ items all carry the evidence the schema requires"
    $tally = $plan.totals.byKind.'worktree-target'
    Check ($tally.safeCount -eq $safeTg.Count -and $tally.safeBytes -eq [int64](($safeTg | ForEach-Object { $_.sizeBytes } | Measure-Object -Sum).Sum)) "  ...and the plan totals them apart: $($tally.safeCount) items, $($tally.safeBytes) bytes"

    # A real run of an honest plan: only target/ goes.
    function Get-WorktreeState([string]$Dir) {
        [pscustomobject]@{
            Head = (& git -C $Dir rev-parse HEAD)
            Branch = (& git -C $Dir symbolic-ref --short HEAD)
            Status = (@(& git -C $Dir status --porcelain --untracked-files=normal) -join '|')
        }
    }
    $state30 = Get-WorktreeState $wt[30]
    $state31 = Get-WorktreeState $wt[31]
    $state50 = Get-WorktreeState $wt[50]
    $state45 = Get-WorktreeState $wt[45]

    # What might happen between the plan and the sweep: a session starts in 40, and 41's HEAD moves.
    $withLate = @(Get-Content -LiteralPath $agents -Raw | ConvertFrom-Json | ForEach-Object { $_ }) + [pscustomobject]@{ pid = 999996; id = 'f40f40f4'; sessionId = 'f40f40f4-0000-4000-8000-000000000040'; name = 'Started late (#40)'; cwd = $wt[40]; kind = 'background'; status = 'busy'; startedAt = 0 }
    Write-Utf8 $agents (ConvertTo-Json -Depth 4 -InputObject @($withLate))
    Write-Utf8 (Join-Path $wt[41] 'later.txt') "later`n"
    G $wt[41] add -A
    G $wt[41] commit --quiet -m 'later in 41'

    $tgIds = Join-Path $root 'target-ids.txt'
    $state81 = Get-WorktreeState $wt[81]
    Write-Utf8 $tgIds ((@((TgId 30), (TgId 31), $spikeTarget, (TgId 40), (TgId 41), (TgId 45), (TgId 81))) -join "`n")
    $tgDryPath = Join-Path $root 'target-dry.json'
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $planPath, '-PlanHash', $plan.planHash, '-IdsFile', $tgIds, '-DryRun', '-Report', $tgDryPath)
    $tgDry = @(([IO.File]::ReadAllText($tgDryPath, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    Check ($r.Code -eq 0 -and @($tgDry | Where-Object { $_.outcome -eq 'would-run' }).Count -eq 5 -and (Test-Path -LiteralPath $t30)) "the dry run would clear five target/ folders and clears none: $(@($tgDry | ForEach-Object { $_.outcome }) -join ', ')"

    $tgReportPath = Join-Path $root 'target-report.json'
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $planPath, '-PlanHash', $plan.planHash, '-IdsFile', $tgIds, '-Report', $tgReportPath)
    if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
    $tgReport = [IO.File]::ReadAllText($tgReportPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $tgResults = @($tgReport.results | ForEach-Object { $_ })
    function TgOutcome([string]$Id) { $tgResults | Where-Object { $_.id -eq $Id } | Select-Object -First 1 }
    Check ((-not (Test-Path -LiteralPath $t30)) -and (TgOutcome (TgId 30)).outcome -eq 'done') "executing the item removes target/: $((TgOutcome (TgId 30)).outcome), $((TgOutcome (TgId 30)).reason)"
    Check ((Test-Path -LiteralPath $wt[30]) -and (Test-Path -LiteralPath (Join-Path $wt[30] 'feature.txt'))) '  ...and the worktree and its work are still there'
    foreach ($pair in @(@($wt[30], $state30, 'unmerged'), @($wt[31], $state31, 'uncommitted'), @($wt[50], $state50, 'no-issue'), @($wt[81], $state81, 'claimed'))) {
        $now30 = Get-WorktreeState $pair[0]
        Check ($now30.Head -eq $pair[1].Head -and $now30.Branch -eq $pair[1].Branch -and $now30.Status -eq $pair[1].Status) "  ...the $($pair[2]) worktree's HEAD, branch and status are unchanged: $($now30.Branch) $($now30.Head.Substring(0, 8)) [$($now30.Status)]"
        Check (-not (Test-Path -LiteralPath (Join-Path $pair[0] 'target'))) "  ...and its target/ is gone"
    }
    Check (Test-Path -LiteralPath (Join-Path $wt[31] 'notes.txt')) '  ...and the uncommitted file is still there'
    Check ((& git -C $wt[30] log -1 --format=%s) -eq 'unmerged work in 30') '  ...and the unmerged commit'
    Check (Test-Path -LiteralPath (Join-Path $outside 'precious.txt')) "  ...and the folder a junction inside that target/ pointed at"
    $o = TgOutcome (TgId 40)
    Check ((Test-Path -LiteralPath $t40) -and $o.outcome -eq 'skipped' -and $o.reason -match 'Claude session is open') "a session that starts after the plan stops the delete: $($o.outcome), $($o.reason)"
    $o = TgOutcome (TgId 41)
    Check ((Test-Path -LiteralPath $t41) -and $o.outcome -eq 'skipped' -and $o.reason -match 'HEAD moved') "a HEAD that moved after the plan stops the delete: $($o.outcome), $($o.reason)"
    $o = TgOutcome (TgId 45)
    $now45 = Get-WorktreeState $wt[45]
    Check ((-not (Test-Path -LiteralPath $t45)) -and $o.outcome -eq 'done') "the closed, merged worktree loses its fresh target/: $($o.outcome), $($o.reason)"
    Check ((Test-Path -LiteralPath $wt[45]) -and $now45.Head -eq $state45.Head -and $now45.Branch -eq $state45.Branch -and $now45.Status -eq $state45.Status) "  ...and the worktree stays as it was: $($now45.Branch) $($now45.Head.Substring(0, 8)) [$($now45.Status)]"
    Check ($tgReport.counts.done -eq 5 -and $tgReport.counts.failed -eq 0) "the report counts 5 done and none failed (got $($tgReport.counts.done) and $($tgReport.counts.failed))"
    Write-Utf8 $agents (ConvertTo-Json -Depth 4 -InputObject @($withLate | Where-Object { $_.id -ne 'f40f40f4' }))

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
    Write-Utf8 $ids ((@((WtId 11), (WtId 19),(WtId 12), (WtId 13), (WtId 14), (WtId 15), (WtId 16), (WtId 20), 'session:sess-busy-15', $idle17, $gone18, $unread20, $noKind21, $bare.id, $cacheId, $engineId, (WtId 22), (WtId 23), (WtId 24), (WtId 25), (WtId 26), (WtId 27), (WtId 28), (WtId 29), (WtId 44))) -join "`n")
    $reportPath = Join-Path $root 'report.json'
    $progressPath = Join-Path $root 'progress.json'
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $forgedPath, '-PlanHash', $forged.planHash, '-IdsFile', $ids, '-Report', $reportPath, '-Progress', $progressPath)
    Check ($r.Code -eq 0 -and (Test-Path $reportPath)) 'the executor runs the forged plan and writes a report'
    if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
    $report = [IO.File]::ReadAllText($reportPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $results = @($report.results | ForEach-Object { $_ })

    # #303: the progress it left is its last word: every item settled, the drive measured.
    $pg = $(if (Test-Path -LiteralPath $progressPath) { [IO.File]::ReadAllText($progressPath, [Text.Encoding]::UTF8) | ConvertFrom-Json })
    Check ($pg -and $pg.schema -eq 'signal.sweep.progress/1' -and $pg.phase -eq 'reporting') "-Progress leaves its last progress, at the report: $($pg.schema) $($pg.phase)"
    Check ($pg.done -eq $results.Count -and $pg.total -eq $results.Count) "  ...with every item settled: $($pg.done) of $($pg.total), $($results.Count) in the report"
    Check ($null -eq $pg.current -and ($pg.freedBytes -is [long] -or $pg.freedBytes -is [int]))"  ...nothing in hand, and the bytes freed so far as a number: $($pg.freedBytes)"
    Check ([DateTime]::Parse($pg.at).ToUniversalTime() -gt (Get-Date).ToUniversalTime().AddMinutes(-5)) "  ...stamped when it was written: $($pg.at)"
    Check (-not (Test-Path -LiteralPath "$progressPath.tmp")) '  ...and no half-written copy is left beside it'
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
        @{ n = 44; what = 'a lock that only resembles the form'; why = 'do not touch' },
        @{ n = 27; what = 'a dead lock with unmerged work'; why = 'not in' },
        @{ n = 28; what = 'a dead lock on an open issue'; why = 'open' },
        @{ n = 29; what = 'a lock taken since the plan'; why = 'locked since the plan' }
    )) {
        $o = Outcome (WtId $case.n)
        Check ((Test-Path -LiteralPath $wt[$case.n]) -and (Get-LockLine $case.n)) "$($case.what) keeps its worktree and its lock, even marked safe"
        Check ($o.outcome -eq 'skipped' -and $o.reason -match $case.why) "  ...it is skipped, because: $($o.reason)"
    }


    $o = Outcome $engineId
    Check ($o.outcome -eq 'skipped' -and $o.reason -match 'Now (keep|review)') "a main checkout's engine/target built today is refused, even forged safe (#350): $($o.outcome), $($o.reason)"
    Check (Test-Path -LiteralPath (Join-Path $engineTarget 'debug\engine.exe')) '  ...and what it holds is still there'


    Check ($report.counts.done -eq 7 -and $report.counts.skipped -eq 18 -and $report.counts.failed -eq 0) "the report counts 7 done, 18 skipped and none failed (got $($report.counts.done), $($report.counts.skipped) and $($report.counts.failed))"
    Check ($report.planHash -eq $forged.planHash) 'the report names the plan it ran by its hash'

    # #254: the same forged plan, on the target/ of each worktree that must keep it.
    $forgedTg = Join-Path $root 'forged-target-ids.txt'
    $tgCases = @(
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
    Write-Utf8 $forgedTg (($tgCases | ForEach-Object { TgId $_.n }) -join "`n")
    $forgedTgReport = Join-Path $root 'forged-target-report.json'
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $forgedPath, '-PlanHash', $forged.planHash, '-IdsFile', $forgedTg, '-Report', $forgedTgReport)
    if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
    $fr = @(([IO.File]::ReadAllText($forgedTgReport, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    foreach ($case in $tgCases) {
        $o = $fr | Where-Object { $_.id -eq (TgId $case.n) } | Select-Object -First 1
        Check ((Test-Path -LiteralPath (Join-Path $wt[$case.n] 'target')) -and $o.outcome -eq 'skipped' -and $o.reason -match $case.why) "a target/ with $($case.what) is never deleted, even marked safe: $($o.outcome), $($o.reason)"
    }
    Check (Test-Path -LiteralPath (Join-Path $t35 'tracked.txt')) '  the tracked file is still there'
    Check (Test-Path -LiteralPath (Join-Path $outside 'precious.txt')) "  and the folder the linked target/ points at"

    # #321: review build output runs when named, never under -AllSafe, and only while nothing
    # keeps it. 42 (open issue) and 51 (written today, no issue) are named; 43 gets a session, and a
    # build writes to 84, whose verdict was review and is review still (#350).
    $allSafeDry = Join-Path $root 'allsafe-dry-321.json'
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $planPath, '-PlanHash', $plan.planHash, '-AllSafe', '-DryRun', '-Report', $allSafeDry)
    $asd = @(([IO.File]::ReadAllText($allSafeDry, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    Check ($r.Code -eq 0 -and -not ($asd | Where-Object { $_.id -in @((TgId 42), (TgId 43), (TgId 51), (TgId 84)) })) "-AllSafe never takes review build output: $(@($asd | Where-Object { $_.kind -eq 'worktree-target' } | ForEach-Object { Split-Path -Leaf (Split-Path -Parent $_.path) }) -join ', ')"
    $state42 = Get-WorktreeState $wt[42]
    $agentsBefore321 = Get-Content -LiteralPath $agents -Raw
    $with43 = @($agentsBefore321 | ConvertFrom-Json | ForEach-Object { $_ }) + [pscustomobject]@{ pid = 999995; id = 'f43f43f4'; sessionId = 'f43f43f4-0000-4000-8000-000000000043'; name = 'Started late (#43)'; cwd = $wt[43]; kind = 'background'; status = 'busy'; startedAt = 0 }
    Write-Utf8 $agents (ConvertTo-Json -Depth 4 -InputObject @($with43))
    $ids321 = Join-Path $root 'ids-321.txt'
    Write-Utf8 (Join-Path $wt[84] 'target\debug\newer.exe') 'x'
    Write-Utf8 $ids321 ((@((TgId 42), (TgId 51), (TgId 43), (TgId 84), (WtId 12))) -join "`n")
    $dry321 = Join-Path $root 'dry-321.json'
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $planPath, '-PlanHash', $plan.planHash, '-IdsFile', $ids321, '-DryRun', '-Report', $dry321)
    $d321 = @(([IO.File]::ReadAllText($dry321, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    Check ($r.Code -eq 0 -and @($d321 | Where-Object { $_.outcome -eq 'would-run' }).Count -eq 2 -and (Test-Path -LiteralPath (Join-Path $wt[42] 'target'))) "a dry run of named review build output would clear two and clears none: $(@($d321 | ForEach-Object { $_.outcome }) -join ', ')"
    $rep321 = Join-Path $root 'report-321.json'
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $planPath, '-PlanHash', $plan.planHash, '-IdsFile', $ids321, '-Report', $rep321)
    if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
    $res321 = @(([IO.File]::ReadAllText($rep321, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    function Out321([string]$Id) { $res321 | Where-Object { $_.id -eq $Id } | Select-Object -First 1 }
    Check ((-not (Test-Path -LiteralPath (Join-Path $wt[42] 'target'))) -and (Out321 (TgId 42)).outcome -eq 'done') "a named target/ on an open issue is deleted: $((Out321 (TgId 42)).outcome), $((Out321 (TgId 42)).reason)"
    $now42 = Get-WorktreeState $wt[42]
    Check ((Test-Path -LiteralPath $wt[42]) -and $now42.Head -eq $state42.Head -and $now42.Branch -eq $state42.Branch -and $now42.Status -eq $state42.Status) "  ...and its worktree stays as it was: $($now42.Branch) [$($now42.Status)]"
    Check ((-not (Test-Path -LiteralPath (Join-Path $wt[51] 'target'))) -and (Out321 (TgId 51)).outcome -eq 'done') "a named target/ written today, tied to no issue, is deleted: $((Out321 (TgId 51)).outcome)"
    $o = Out321 (TgId 43)
    Check ((Test-Path -LiteralPath (Join-Path $wt[43] 'target')) -and $o.outcome -eq 'skipped' -and $o.reason -match 'Now keep: A Claude session is open') "a named review target/ that a session started in since is kept: $($o.outcome), $($o.reason)"
    $o = Out321 (TgId 84)
    Check ((Test-Path -LiteralPath (Join-Path $wt[84] 'target\debug\newer.exe')) -and $o.outcome -eq 'skipped' -and $o.reason -match 'Written since the plan') "one a build wrote to since the plan is kept, though a yes would take a fresh one: $($o.outcome), $($o.reason)"
    $o = Out321 (WtId 12)
    Check ((Test-Path -LiteralPath $wt[12]) -and $o.outcome -eq 'refused') "a review worktree named the same way is refused: $($o.outcome), $($o.reason)"
    Write-Utf8 $agents $agentsBefore321

    # #300: the honest plan's new safe items run, each re-derived from live state.
    $state53 = Get-WorktreeState $wt[53]
    $ids300 = Join-Path $root 'ids-300.txt'
    Write-Utf8 $ids300 ((@((WtId 46), (WtId 52), (TgId 38), (TgId 53), (TgId 54), (CacheId $cacheFor55), (CacheId $cacheForGone))) -join "`n")
    $rep300 = Join-Path $root 'report-300.json'
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $planPath, '-PlanHash', $plan.planHash, '-IdsFile', $ids300, '-Report', $rep300)
    if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
    $res300 = @(([IO.File]::ReadAllText($rep300, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    function Out300([string]$Id) { $res300 | Where-Object { $_.id -eq $Id } | Select-Object -First 1 }
    Check ((-not (Test-Path -LiteralPath $wt[46])) -and (Out300 (WtId 46)).outcome -eq 'done') "the squash-merged worktree is removed: $((Out300 (WtId 46)).outcome), $((Out300 (WtId 46)).reason)"
    Check ((& git -C $repo branch --list 'issue-46') -match 'issue-46') '  ...with git worktree remove, so its branch and commit are kept'
    Check ((-not (Test-Path -LiteralPath $wt[52])) -and (Out300 (WtId 52)).outcome -eq 'done') "the worktree behind a leftover claim is removed: $((Out300 (WtId 52)).outcome), $((Out300 (WtId 52)).reason)"
    foreach ($n in 38, 53, 54) {
        Check ((-not (Test-Path -LiteralPath (Join-Path $wt[$n] 'target'))) -and (Test-Path -LiteralPath (Join-Path $wt[$n] 'feature.txt')) -and (Out300 (TgId $n)).outcome -eq 'done') "the target/ of $n goes and its work stays: $((Out300 (TgId $n)).outcome), $((Out300 (TgId $n)).reason)"
    }
    $now53 = Get-WorktreeState $wt[53]
    Check ($now53.Head -eq $state53.Head -and $now53.Status -eq $state53.Status) "  ...53's HEAD and status are as they were: $($now53.Head.Substring(0, 8)) [$($now53.Status)]"
    Check ([bool](Get-LockLine 54)) "  ...and 54's lock is left as it was, since only its target/ went"
    foreach ($c in $cacheFor55, $cacheForGone) {
        Check ((-not (Test-Path -LiteralPath $c)) -and (Out300 (CacheId $c)).outcome -eq 'done') "the fresh cache $(Split-Path -Leaf $c) is deleted: $((Out300 (CacheId $c)).outcome), $((Out300 (CacheId $c)).reason)"
    }
    Check (Test-Path -LiteralPath (Join-Path $wt[55] 'notes.txt')) '  ...and the worktree it was built for keeps its uncommitted file'

    # And what still holds work, forged safe: the live re-check keeps every one.
    $ids300f = Join-Path $root 'ids-300-forged.txt'
    Write-Utf8 $ids300f ((@((WtId 47), (WtId 48), (WtId 53), (CacheId $cacheFor32), (CacheId $cacheForMain), (CacheId $cacheUnknown))) -join "`n")
    $rep300f = Join-Path $root 'report-300-forged.json'
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $forgedPath, '-PlanHash', $forged.planHash, '-IdsFile', $ids300f, '-Report', $rep300f)
    if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
    $res300 = @(([IO.File]::ReadAllText($rep300f, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    foreach ($case in @(
        @{ id = (WtId 47); path = $wt[47]; why = 'No merged pull request'; what = 'a commit after the merged PR' },
        @{ id = (WtId 48); path = $wt[48]; why = 'uncommitted'; what = "an uncommitted file beside a merged PR's head" },
        @{ id = (WtId 53); path = $wt[53]; why = 'not in origin/main'; what = 'unmerged work behind a leftover claim' },
        @{ id = (CacheId $cacheFor32); path = $cacheFor32; why = 'Claude session is open'; what = 'a session in the worktree a cache was built for' },
        @{ id = (CacheId $cacheForMain); path = $cacheForMain; why = 'main checkout'; what = 'a cache built from a main checkout' },
        @{ id = (CacheId $cacheUnknown); path = $cacheUnknown; why = 'no dep-info'; what = 'a fresh cache that names nothing' }
    )) {
        $o = Out300 $case.id
        Check ((Test-Path -LiteralPath $case.path) -and $o.outcome -eq 'skipped' -and $o.reason -match $case.why) "$($case.what) is never removed, even forged safe: $($o.outcome), $($o.reason)"
    }

    # A forged path: the plan names a main checkout's target/, or any folder at all. The hash
    # matches, and the executor still goes by what git says is a worktree.
    $aimed = [IO.File]::ReadAllText($forgedPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $spare = @($aimed.items | Where-Object { $_.kind -eq 'worktree-target' })
    $spare[0].path = Join-Path $repo 'target'
    $spare[1].path = $outside
    $spare[2].path = Join-Path $outside 'target'
    New-Item -ItemType Directory -Path (Join-Path $outside 'target') -Force | Out-Null
    $aimed.planHash = Get-PlanHash @($aimed.items | ForEach-Object { $_ })
    $aimedPath = Join-Path $root 'aimed.json'
    Write-Utf8 $aimedPath (ConvertTo-Json -InputObject $aimed -Depth 20)
    $aimedIds = Join-Path $root 'aimed-ids.txt'
    Write-Utf8 $aimedIds (@($spare[0].id, $spare[1].id, $spare[2].id) -join "`n")
    $aimedReport = Join-Path $root 'aimed-report.json'
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $aimedPath, '-PlanHash', $aimed.planHash, '-IdsFile', $aimedIds, '-Report', $aimedReport)
    $ar = @(([IO.File]::ReadAllText($aimedReport, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    Check (Test-Path -LiteralPath (Join-Path $rootTarget 'debug\app.exe')) "a plan aimed at a main checkout's target/ deletes nothing: $($ar[0].outcome), $($ar[0].reason)"
    Check (Test-Path -LiteralPath (Join-Path $outside 'precious.txt')) "a plan aimed at another folder deletes nothing: $($ar[1].outcome), $($ar[1].reason)"
    Check (Test-Path -LiteralPath (Join-Path $outside 'target')) "a plan aimed at a target/ outside any worktree deletes nothing: $($ar[2].outcome), $($ar[2].reason)"
    Check (@($ar | Where-Object { $_.outcome -ne 'skipped' }).Count -eq 0) '  ...and all three are skipped'

    # ------------------------------------------------------------ #302: what phase 3 reads again

    # 56, 57 and 58 are clean and closed, and the honest plan calls each safe. Phase 3 reads the
    # repo's claims and issue states once, on 56. Then, before 57 is checked, a stand-in hook
    # starts a session in 57 and writes a file in 58: a change after phase 1, and after the
    # repo was read. Each worktree's own reads must still see it.
    foreach ($n in 56..60) { Check ((Item (WtId $n)).verdict -eq 'safe') "the inventory calls app-$n safe" }
    $hookCalls = Join-Path $root 'hook-calls.txt'
    $hook = Join-Path $root 'before-worktree.ps1'
    Write-Utf8 $hook @'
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
    $env:SWEEP_TEST_BEFORE_WORKTREE = $hook
    $env:SWEEP_TEST_HOOK_CALLS = $hookCalls
    $env:SWEEP_TEST_HOOK_SESSION = $wt[57]
    $env:SWEEP_TEST_HOOK_FILE = Join-Path $wt[58] 'late.txt'
    $agentsBefore302 = Get-Content -LiteralPath $agents -Raw
    $ids302 = Join-Path $root 'ids-302.txt'
    Write-Utf8 $ids302 ((@((WtId 56), (WtId 57), (WtId 58))) -join "`n")
    $rep302 = Join-Path $root 'report-302.json'
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $planPath, '-PlanHash', $plan.planHash, '-IdsFile', $ids302, '-RepoTtlSeconds', '600', '-Report', $rep302)
    if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
    $report302 = [IO.File]::ReadAllText($rep302, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $res302 = @($report302.results | ForEach-Object { $_ })
    function Out302([string]$Id) { $res302 | Where-Object { $_.id -eq $Id } | Select-Object -First 1 }
    $seen = @(Get-Content -LiteralPath $hookCalls | ForEach-Object { ConvertTo-NormPath $_ })
    Check ($seen.Count -eq 3 -and $seen[0] -eq (ConvertTo-NormPath $wt[56]) -and $seen[1] -eq (ConvertTo-NormPath $wt[57])) "phase 3 takes 56 first, and the hook changes 57 and 58 after it: $($seen -join ', ')"
    $o = Out302 (WtId 56)
    Check ((-not (Test-Path -LiteralPath $wt[56])) -and $o.outcome -eq 'done') "control: 56, unchanged, is removed: $($o.outcome), $($o.reason)"
    $o = Out302 (WtId 57)
    Check ((Test-Path -LiteralPath $wt[57]) -and $o.outcome -eq 'skipped' -and $o.reason -match 'Claude session is open') "a session started in a worktree after phase 1 keeps it: $($o.outcome), $($o.reason)"
    $o = Out302 (WtId 58)
    Check ((Test-Path -LiteralPath (Join-Path $wt[58] 'late.txt')) -and $o.outcome -eq 'skipped' -and $o.reason -match 'uncommitted') "a file written in a worktree after phase 1 keeps it: $($o.outcome), $($o.reason)"
    $phases302 = @($report302.phases | ForEach-Object { $_ })
    $p3 = $phases302 | Where-Object { $_.name -eq 'worktrees' } | Select-Object -First 1
    Check ((@($phases302 | ForEach-Object { $_.name }) -join ',') -eq 'plan,re-check,caches,targets,project caches,worktrees,branches,sessions,report') "the report times each phase: $(@($phases302 | ForEach-Object { '{0} {1} ms' -f $_.name, $_.ms }) -join ', ')"
    Check ($p3.reads.claims -eq 1 -and $p3.reads.issueReads -eq 1) "phase 3 read the repo's claims and issue states once for three worktrees: claims $($p3.reads.claims), issue reads $($p3.reads.issueReads)"
    Check ($p3.reads.worktreeLists -eq 3 -and $p3.reads.processTables -eq 3 -and $p3.reads.sessionLists -eq 3 -and $p3.reads.worktreeGit -eq 3) "  ...and each worktree's HEAD and lock, git state, processes and sessions once each: $(($p3.reads.PSObject.Properties | ForEach-Object { "$($_.Name) $($_.Value)" }) -join ', ')"
    Check (@($res302 | Where-Object { $null -eq $_.checkMs -or $_.checkMs -gt $_.ms }).Count -eq 0 -and $report302.repoTtlSeconds -eq 600) "  ...and each result says how long its re-check took: $(@($res302 | ForEach-Object { "$($_.checkMs) of $($_.ms) ms" }) -join ', ')"
    Write-Utf8 $agents $agentsBefore302

    # 59 and 60, with the window at 0: before 60 is checked its issue is reopened, so the
    # issue states read again on 60 find it open, and it stays.
    Remove-Item -LiteralPath $hookCalls
    Remove-Item Env:SWEEP_TEST_HOOK_SESSION, Env:SWEEP_TEST_HOOK_FILE
    $env:SWEEP_TEST_HOOK_REOPEN = '60'
    Write-Utf8 $ids302 ((@((WtId 59), (WtId 60))) -join "`n")
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $planPath, '-PlanHash', $plan.planHash, '-IdsFile', $ids302, '-RepoTtlSeconds', '0', '-Report', $rep302)
    if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
    $report302 = [IO.File]::ReadAllText($rep302, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $res302 = @($report302.results | ForEach-Object { $_ })
    $o = Out302 (WtId 59)
    Check ((-not (Test-Path -LiteralPath $wt[59])) -and $o.outcome -eq 'done') "control: 59 is removed: $($o.outcome), $($o.reason)"
    $o = Out302 (WtId 60)
    Check ((Test-Path -LiteralPath $wt[60]) -and $o.outcome -eq 'skipped' -and $o.reason -match 'is open') "an issue reopened mid-sweep keeps its worktree once the window is up: $($o.outcome), $($o.reason)"
    $p3 = @($report302.phases | ForEach-Object { $_ }) | Where-Object { $_.name -eq 'worktrees' } | Select-Object -First 1
    Check ($p3.reads.claims -eq 2 -and $p3.reads.issueReads -eq 2) "  ...the repo was read again for each worktree: claims $($p3.reads.claims), issue reads $($p3.reads.issueReads)"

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
    $ids324 = Join-Path $root 'ids-324.txt'
    $rep324 = Join-Path $root 'report-324.json'
    Remove-Item Env:SWEEP_TEST_BEFORE_WORKTREE
    Write-Utf8 $ids324 ((@((WtId 61), (WtId 66), (WtId 67))) -join "`n")
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $forgedPath, '-PlanHash', $forged.planHash, '-IdsFile', $ids324, '-Report', $rep324)
    if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
    $res324 = @(([IO.File]::ReadAllText($rep324, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    function Out324([int]$N) { $res324 | Where-Object { $_.id -eq (WtId $N) } | Select-Object -First 1 }
    $o = Out324 61
    Check ((Test-Path -LiteralPath (Join-Path $wt[61] '.env')) -and (Test-Path -LiteralPath (Join-Path $wt[61] 'renders\shot.png')) -and $o.outcome -eq 'skipped' -and $o.reason -match '\.env') "forged safe, the .env and the render stay: $($o.outcome), $($o.reason)"
    foreach ($n in 66, 67) { $o = Out324 $n; Check ((Test-Path -LiteralPath $wt[$n]) -and $o.outcome -eq 'skipped') "forged safe, app-$n stays: $($o.outcome), $($o.reason)" }

    # The honest plan. 63's .env appears before the sweep starts, so phase 1 sees it. 64's appears
    # after phase 1, as phase 3 comes to it (the hook's second call, after 62).
    Add-Ignored 63 '.env' "KEY=late`n"
    if (Test-Path -LiteralPath $hookCalls) { Remove-Item -LiteralPath $hookCalls }
    Remove-Item Env:SWEEP_TEST_HOOK_REOPEN
    $env:SWEEP_TEST_BEFORE_WORKTREE = $hook
    $env:SWEEP_TEST_HOOK_FILE = Join-Path $wt[64] '.env'
    Write-Utf8 $ids324 ((@((WtId 62), (WtId 63), (WtId 64), (WtId 65))) -join "`n")
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $planPath, '-PlanHash', $plan.planHash, '-IdsFile', $ids324, '-Report', $rep324)
    if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
    $res324 = @(([IO.File]::ReadAllText($rep324, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    foreach ($n in 62, 65) { $o = Out324 $n; Check ((-not (Test-Path -LiteralPath $wt[$n])) -and $o.outcome -eq 'done') "control: app-$n is removed: $($o.outcome), $($o.reason)" }
    $o = Out324 63
    Check ((Test-Path -LiteralPath (Join-Path $wt[63] '.env')) -and $o.outcome -eq 'skipped' -and $o.reason -match '\.env') "an .env that appears after the plan keeps the worktree: $($o.outcome), $($o.reason)"
    $o = Out324 64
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
    $filmId = "cache:$(ConvertTo-NormPath $cacheFilm)"; $lateId = "cache:$(ConvertTo-NormPath $cacheLate)"
    Check ((Item $filmId).verdict -eq 'keep' -and (Item $filmId).reason -match 'showcase/canopy\.mov' -and (Item $lateId).verdict -eq 'safe') "a cache with a film in it is kept: $((Item $filmId).reason)"
    $studioTarget = Item "repo-target:$(ConvertTo-NormPath (Join-Path $studio 'target'))"
    Check ($studioTarget.verdict -eq 'keep' -and $studioTarget.reason -match 'showcase/canopy\.mkv' -and $studioTarget.reason -match 'would delete them too') "a main checkout with a film in its target/ isn't told to cargo clean it: $($studioTarget.reason)"

    # #350: a build starts between the plan and the delete. The hook runs once a folder has passed
    # phase 1, as its turn to go comes, and writes what a compile does. The folder beside it, which
    # nobody touched, is the control.
    $coldRoot = "repo-target:$(ConvertTo-NormPath (Join-Path $cold 'target'))"; $coldEngine = "repo-target:$(ConvertTo-NormPath (Join-Path $cold 'engine\target'))"
    foreach ($id in $coldRoot, $coldEngine) { Check ((Item $id).verdict -eq 'safe' -and (Item $id).reason -match 'last written 10 days ago') "an idle main checkout's $((Item $id).label) is safe: $((Item $id).verdict), $((Item $id).reason)" }
    $hook350 = Join-Path $root 'build-starts.ps1'
    Write-Utf8 $hook350 @'
param([string]$Path)
if ($Path -match 'cold.engine|app-82') { [IO.File]::WriteAllText((Join-Path $Path 'debug\deps\libnew.rmeta'), 'x') }
'@
    $env:SWEEP_TEST_BEFORE_FOLDER = $hook350
    $ids350 = Join-Path $root 'ids-350.txt'; $rep350 = Join-Path $root 'report-350.json'
    Write-Utf8 $ids350 (@($coldRoot, $coldEngine, (TgId 82), (TgId 83)) -join "`n")
    $r = Invoke-Sweep 'execute.ps1' @('-Plan', $planPath, '-PlanHash', $plan.planHash, '-IdsFile', $ids350, '-Report', $rep350)
    if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
    Remove-Item Env:SWEEP_TEST_BEFORE_FOLDER
    $res350 = @(([IO.File]::ReadAllText($rep350, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    function Out350([string]$Id) { $res350 | Where-Object { $_.id -eq $Id } | Select-Object -First 1 }
    foreach ($case in @(
        @{ id = $coldEngine; dir = (Join-Path $cold 'engine\target'); what = "a main checkout's" },
        @{ id = (TgId 82); dir = (Join-Path $wt[82] 'target'); what = "a kept worktree's" }
    )) {
        $o = Out350 $case.id
        Check ((Test-Path -LiteralPath (Join-Path $case.dir 'debug\deps\lib.rlib')) -and $o.outcome -eq 'skipped' -and $o.reason -match 'Now review: .+ 0 h ago') "a build that starts between the plan and the delete keeps $($case.what) target/: $($o.outcome), $($o.reason)"
    }
    foreach ($case in @(@{ id = $coldRoot; dir = $cold }, @{ id = (TgId 83); dir = $wt[83] })) {
        $o = Out350 $case.id
        Check ((-not (Test-Path -LiteralPath (Join-Path $case.dir 'target'))) -and (Test-Path -LiteralPath (Join-Path $case.dir 'README.md')) -and $o.outcome -eq 'done') "control: $($o.label), where none did, goes: $($o.outcome), $($o.reason)"
    }

    # ------------------------------------------------------------ #352: incremental/ under a build

    # A target/ being built is never trimmed: not when the build starts between the plan and the
    # delete, nor when the plan is forged, for one built just now or one a process is running in.
    function TrimId([int]$N) { "target-trim:$(ConvertTo-NormPath (Join-Path $wt[$N] 'target'))" }
    function Has-Trim([int]$N) { Test-Path -LiteralPath (Join-Path $wt[$N] 'target\debug\incremental\app-1abc\dep-graph.bin') }
    foreach ($n in 85, 86) { Check ((Item (TgId $n)).verdict -eq 'review' -and (Item (TrimId $n)).verdict -eq 'safe' -and (Item (TrimId $n)).sizeBytes -eq 4096) "app-$n's target/, 3 days old, is at review and its incremental/ is safe: $((Item (TrimId $n)).reason)" }
    Check ((Item (TrimId 87)).verdict -eq 'keep') "  ...and one written just now keeps its own: $((Item (TrimId 87)).reason)"
    $hook352 = Join-Path $root 'build-starts-352.ps1'
    Write-Utf8 $hook352 @'
param([string]$Path)
if ($Path -match 'app-85') { [IO.File]::WriteAllText((Join-Path $Path 'debug\deps\libnew.rmeta'), 'x') }
'@
    $rep352 = Join-Path $root 'report-352.json'; $ids352 = Join-Path $root 'ids-352.txt'
    function Invoke-352([string]$Of, [string]$Hash, [string[]]$Named) {
        Write-Utf8 $ids352 ($Named -join "`n")
        $r = Invoke-Sweep 'execute.ps1' @('-Plan', $Of, '-PlanHash', $Hash, '-IdsFile', $ids352, '-Report', $rep352)
        if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
        return @(([IO.File]::ReadAllText($rep352, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    }
    function Out352([string]$Id) { $res352 | Where-Object { $_.id -eq $Id } | Select-Object -First 1 }
    $env:SWEEP_TEST_BEFORE_FOLDER = $hook352
    $res352 = @(Invoke-352 $planPath $plan.planHash @((TrimId 85), (TrimId 86), (TrimId 87)))
    Remove-Item Env:SWEEP_TEST_BEFORE_FOLDER
    $o = Out352 (TrimId 85)
    Check ((Has-Trim 85) -and $o.outcome -eq 'skipped' -and $o.reason -match 'Now keep: .+ 0 h ago') "a build that starts between the plan and the trim keeps incremental/: $($o.outcome), $($o.reason)"
    $o = Out352 (TrimId 86)
    Check (-not (Has-Trim 86) -and (Test-Path -LiteralPath (Join-Path $wt[86] 'target\debug\deps\lib.rlib')) -and $o.outcome -eq 'done') "control: where none did it goes, and the rest of the target/ stays: $($o.outcome), $($o.reason)"
    $o = Out352 (TrimId 87)
    Check ((Has-Trim 87) -and $o.outcome -eq 'refused') "one at keep can't be named into going: $($o.outcome), $($o.reason)"

    # 33 has a process running from its target/.
    Add-Incremental $t33
    $forged352 = [IO.File]::ReadAllText($planPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $as33 = (Item (TrimId 85)) | ConvertTo-Json -Depth 12 | ConvertFrom-Json
    $as33.id = TrimId 33; $as33.path = $t33; $as33.evidence.worktreePath = $wt[33]
    $forged352.items = @($forged352.items | ForEach-Object { $_ }) + $as33
    foreach ($i in $forged352.items) { $i.verdict = 'safe'; $i.reason = 'forged' }
    $forged352.planHash = Get-PlanHash $forged352.items
    $forgedPath352 = Join-Path $root 'forged-352.json'
    Write-Utf8 $forgedPath352 (ConvertTo-Json -InputObject $forged352 -Depth 20)
    $res352 = @(Invoke-352 $forgedPath352 $forged352.planHash @((TrimId 87), (TrimId 33)))
    foreach ($case in @(@{ n = 87; why = 'Now keep: .+ 0 h ago'; what = 'one built just now' }, @{ n = 33; why = 'Now keep: In use by'; what = 'one a process is running in' })) {
        $o = Out352 (TrimId $case.n)
        Check ((Has-Trim $case.n) -and $o.outcome -eq 'skipped' -and $o.reason -match $case.why) "forged safe, $($case.what) is not trimmed: $($o.outcome), $($o.reason)"
    }

    # Forged safe, by id, so nothing but the live check stands between.
    $ids348 = Join-Path $root 'ids-348.txt'
    $rep348 = Join-Path $root 'report-348.json'
    function Invoke-348([string]$Of, [string]$Hash, [string[]]$Named) {
        Write-Utf8 $ids348 ($Named -join "`n")
        $r = Invoke-Sweep 'execute.ps1' @('-Plan', $Of, '-PlanHash', $Hash, '-IdsFile', $ids348, '-Report', $rep348)
        if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
        return @(([IO.File]::ReadAllText($rep348, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    }
    function Out348([string]$Id) { $res348 | Where-Object { $_.id -eq $Id } | Select-Object -First 1 }
    Remove-Item Env:SWEEP_TEST_BEFORE_WORKTREE
    $res348 = @(Invoke-348 $forgedPath $forged.planHash @((WtId 71), (TgId 71), (WtId 72), $filmId))
    foreach ($case in @(
            @{ id = (WtId 71); file = (Join-Path $wt[71] 'target\showcase\orrery.mkv'); why = 'showcase/orrery\.mkv'; what = 'a worktree with a film in its target/' },
            @{ id = (TgId 71); file = (Join-Path $wt[71] 'target\debug\deps\lib.rlib'); why = 'Now keep: .+showcase/orrery\.mkv'; what = 'that target/ on its own' },
            @{ id = (WtId 72); file = (Join-Path $wt[72] 'engine\target\showcase\take.wav'); why = 'engine/target/showcase/take\.wav'; what = 'a worktree with a take in engine/target' },
            @{ id = $filmId; file = (Join-Path $cacheFilm 'showcase\canopy.mov'); why = 'Now keep: .+showcase/canopy\.mov'; what = 'a cache with a film in it' }
        )) {
        $o = Out348 $case.id
        Check ((Test-Path -LiteralPath $case.file) -and $o.outcome -eq 'skipped' -and $o.reason -match $case.why) "forged safe, $($case.what) is refused whole: $($o.outcome), $($o.reason)"
    }

    # The honest plan. 76's film appears before the sweep starts. 75's and the cache's appear after
    # phase 1 passed them, as phase 2 comes to each folder: the last look has to see them.
    Add-Ignored 76 'target\showcase\late.mov'
    $hook348 = Join-Path $root 'before-folder.ps1'
    Write-Utf8 $hook348 @'
param([string]$Path)
if ($Path -notmatch 'app-75|target-late') { return }
[void][IO.Directory]::CreateDirectory((Join-Path $Path 'showcase'))
[IO.File]::WriteAllText((Join-Path $Path 'showcase\late.mov'), 'film')
'@
    $env:SWEEP_TEST_BEFORE_FOLDER = $hook348
    $res348 = @(Invoke-348 $planPath $plan.planHash @((WtId 73), (TgId 74), (WtId 75), (TgId 76), $lateId))
    $o = Out348 (WtId 73)
    Check ((-not (Test-Path -LiteralPath $wt[73])) -and $o.outcome -eq 'done') "control: the worktree with only cargo's output is removed: $($o.outcome), $($o.reason)"
    $o = Out348 (TgId 74)
    Check ((-not (Test-Path -LiteralPath (Join-Path $wt[74] 'target'))) -and (Test-Path -LiteralPath (Join-Path $wt[74] 'feature.txt')) -and $o.outcome -eq 'done') "control: a target/ with only cargo's output goes, and its worktree stays: $($o.outcome), $($o.reason)"
    $o = Out348 (WtId 75)
    Check ((Test-Path -LiteralPath (Join-Path $wt[75] 'target\showcase\late.mov')) -and $o.outcome -eq 'skipped' -and $o.reason -match 'target/showcase/late\.mov') "a film that appears after phase 1 keeps the worktree and its target/: $($o.outcome), $($o.reason)"
    $o = Out348 (TgId 76)
    Check ((Test-Path -LiteralPath (Join-Path $wt[76] 'target\showcase\late.mov')) -and $o.outcome -eq 'skipped' -and $o.reason -match 'showcase/late\.mov') "one that appears after the plan keeps a target/: $($o.outcome), $($o.reason)"
    $o = Out348 $lateId
    Check ((Test-Path -LiteralPath (Join-Path $cacheLate 'showcase\late.mov')) -and $o.outcome -eq 'skipped' -and $o.reason -match 'showcase/late\.mov') "one that appears after phase 1 keeps a cache: $($o.outcome), $($o.reason)"
}
finally {
    foreach ($p in @($byName, $byImage, $liveClaude, $otherProgram)) { if ($p -and -not $p.HasExited) { $p.Kill(); $p.WaitForExit(5000) | Out-Null } }
    Remove-Item Env:SWEEP_TEST_AGENTS -ErrorAction SilentlyContinue
    Remove-Item Env:SWEEP_TEST_ISSUES -ErrorAction SilentlyContinue
    Remove-Item Env:SWEEP_TEST_MERGED -ErrorAction SilentlyContinue
    Remove-Item Env:SWEEP_TEST_CLAUDE -ErrorAction SilentlyContinue
    Remove-Item Env:SWEEP_TEST_CALLS -ErrorAction SilentlyContinue
    foreach ($v in 'SWEEP_TEST_BEFORE_WORKTREE', 'SWEEP_TEST_BEFORE_FOLDER', 'SWEEP_TEST_HOOK_CALLS', 'SWEEP_TEST_HOOK_SESSION', 'SWEEP_TEST_HOOK_FILE', 'SWEEP_TEST_HOOK_REOPEN') { Remove-Item "Env:$v" -ErrorAction SilentlyContinue }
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
