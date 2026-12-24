<#
.SYNOPSIS
  Proves Sweep never takes a failed `claude agents --json` for "no sessions", and never stops
  a session that went back to work (#325).

.DESCRIPTION
  Puts a stand-in `claude.cmd` first on PATH, so the real read runs: its exit code, its stderr
  and what it prints. It answers `agents --json` from agents.json, or fails while a file called
  `fail` is beside it, and logs every `stop`.

  The read: a non-zero exit (even one that printed a good list), no output, prose, an object,
  a list of anything but objects, and no `claude` at all are each a failure that says why. An
  empty list is an answer, and means no sessions.

  The plan, against a throwaway repo: with the read failing, no worktree, target/, pruned
  record or fresh cache that a session could be using is `safe`, no session is listed, and a
  warning gives the cause. With a good but empty list, they are safe.

  The executor, on a plan made while the read worked: with it failing, everything is skipped
  and nothing stopped, and so is a review target/ named by id (#321), whose yes covers a
  rebuild and not a delete under a session nobody could look for. A session that turns busy
  after phase 1 is skipped while an idle one beside it is stopped; and a read that starts
  failing mid-sweep skips the next worktree and every session left.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/sessions.test.ps1
#>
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
function Write-Utf8([string]$Path, [string]$Text) { [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding $false)) }
function Read-Json([string]$Path) { [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json }
function Invoke-Sweep([string]$Script, [string[]]$ScriptArgs) {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot $Script) @ScriptArgs 2>&1 | ForEach-Object { "$_" }
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prev
    if ($code -ne 0) { Write-Host ($out -join "`n") -ForegroundColor DarkGray }
}

$root = Join-Path ([IO.Path]::GetTempPath()) ('sweep-sessions-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$bin = Join-Path $root 'bin'
New-Item -ItemType Directory -Path $bin | Out-Null
Write-Host "SWEEP sessions test in $root" -ForegroundColor Cyan
$path = $env:PATH
$seams = 'SWEEP_TEST_AGENTS', 'SWEEP_TEST_CLAUDE', 'SWEEP_TEST_ISSUES', 'SWEEP_TEST_BEFORE_WORKTREE', 'SWEEP_TEST_HOOK_BIN', 'SWEEP_TEST_HOOK_DO'
foreach ($v in $seams) { Remove-Item "Env:$v" -ErrorAction SilentlyContinue }
try {
    # ------------------------------------------------------------ the stand-in claude

    $agents = Join-Path $bin 'agents.json'
    $fail = Join-Path $bin 'fail'
    $stops = Join-Path $bin 'stops.txt'
    Write-Utf8 (Join-Path $bin 'claude.cmd') (@(
        '@echo off'
        'if "%1"=="stop" goto stop'
        'type "%~dp0agents.json"'
        'if exist "%~dp0fail" goto fail'
        'exit /b 0'
        ':fail'
        'echo Not logged in 1>&2'
        'exit /b 1'
        ':stop'
        'echo %2>>"%~dp0stops.txt"'
        'exit /b 0'
    ) -join "`r`n")
    $env:PATH = "$bin;$path"
    function Set-Agents([string]$Text) { Write-Utf8 $agents $Text }
    function Set-Failing([bool]$On) { if ($On) { Write-Utf8 $fail 'x' } else { Remove-Item -LiteralPath $fail -ErrorAction SilentlyContinue } }
    function Get-Stops { if (Test-Path -LiteralPath $stops) { @(Get-Content -LiteralPath $stops | ForEach-Object { $_.Trim() }) } }

    # ------------------------------------------------------------ the read itself

    $none = @{ ById = @{}; ByParent = @{} }
    $one = '[{"id":"aaaaaaaa","sessionId":"aaaaaaaa-1","name":"#1 One","cwd":"C:\\x","kind":"background","status":"idle","startedAt":0}]'
    Set-Agents $one
    $r = Get-ClaudeSessions $none
    Check (-not $r.Failure -and @($r.Sessions).Count -eq 1 -and $r.Sessions[0].issueNumber -eq 1) "a good list is read: $(@($r.Sessions).Count) session"
    Set-Agents '[]'
    $r = Get-ClaudeSessions $none
    Check ($null -eq $r.Failure -and @($r.Sessions).Count -eq 0) 'an empty list is an answer: no sessions, and no failure'
    foreach ($case in @(
        @{ text = ''; why = 'printed nothing'; what = 'no output' },
        @{ text = 'Update available. Run claude update.'; why = "didn't print a list.*Update available"; what = 'prose' },
        @{ text = '{"error":"boom"}'; why = "didn't print a list.*boom"; what = 'an object' },
        @{ text = '[{"id":"aaaa'; why = "didn't print a list"; what = 'a list cut short' },
        @{ text = '["aaaaaaaa"]'; why = "didn't print a list"; what = 'a list of strings' }
    )) {
        Set-Agents $case.text
        $r = Get-ClaudeSessions $none
        Check ($r.Failure -match $case.why -and @($r.Sessions).Count -eq 0) "$($case.what) is a failure: $($r.Failure)"
    }
    Set-Agents $one; Set-Failing $true
    $r = Get-ClaudeSessions $none
    Check ($r.Failure -match 'exited 1.*Not logged in' -and @($r.Sessions).Count -eq 0) "a non-zero exit is a failure, though it printed a good list: $($r.Failure)"
    Set-Failing $false
    $env:PATH = "$env:SystemRoot\System32"
    $r = Get-ClaudeSessions $none
    $env:PATH = "$bin;$path"
    Check ($r.Failure -match "didn't run" -and @($r.Sessions).Count -eq 0) "no claude at all is a failure: $($r.Failure)"

    # ------------------------------------------------------------ a repo, and what a session could use

    $origin = Join-Path $root 'origin.git'
    $repo = Join-Path $root 'app'
    G $root init --quiet --bare --initial-branch=main $origin
    G $root clone --quiet $origin $repo
    G $repo config user.email 'sweep-test@example.invalid'
    G $repo config user.name 'Sweep test'
    G $repo config commit.gpgsign false
    Write-Utf8 (Join-Path $repo '.gitignore') "/target/`n"
    G $repo add -A
    G $repo commit --quiet -m 'start'
    G $repo push --quiet origin main
    G $repo remote set-head origin main
    # 1 and 2: clean and closed. 3: closed, with an unmerged commit and a target/. 4: its issue is
    # open, so its target/ waits at review for a yes. 5: closed, and its folder is gone.
    $wt = @{}
    foreach ($n in 1..5) {
        $wt[$n] = Join-Path $root "wt\app-$n"
        G $repo worktree add --quiet -b "issue-$n" $wt[$n] main
    }
    Write-Utf8 (Join-Path $wt[3] 'feature.txt') "a feature`n"
    G $wt[3] add -A
    G $wt[3] commit --quiet -m 'unmerged work'
    foreach ($n in 3, 4) {
        New-Item -ItemType Directory -Path (Join-Path $wt[$n] 'target\debug') | Out-Null
        Write-Utf8 (Join-Path $wt[$n] 'target\debug\app.exe') 'x'
    }
    Remove-Item -LiteralPath $wt[5] -Recurse -Force
    # A cache built today for 3, safe only because nobody is in 3; and a week-old one, which no
    # session has a say in.
    $fresh = Join-Path $root 'target-for-3'
    $old = Join-Path $root 'target-old'
    foreach ($c in $fresh, $old) {
        New-Item -ItemType Directory -Path (Join-Path $c 'debug') | Out-Null
        Write-Utf8 (Join-Path $c '.rustc_info.json') '{}'
    }
    Write-Utf8 (Join-Path $fresh 'debug\app.d') "$fresh\debug\app.exe: $(Join-Path $wt[3] 'src\main.rs')`n"
    foreach ($p in (Join-Path $old '.rustc_info.json'), (Join-Path $old 'debug'), $old) { (Get-Item -LiteralPath $p).LastWriteTime = (Get-Date).AddDays(-7) }

    $env:SWEEP_TEST_ISSUES = Join-Path $root 'issues.json'
    Write-Utf8 $env:SWEEP_TEST_ISSUES '{ "1": "CLOSED", "2": "CLOSED", "3": "CLOSED", "4": "OPEN", "5": "CLOSED", "6": "CLOSED", "7": "CLOSED" }'
    function New-Row([string]$Id, [string]$Name, [string]$Status) {
        [pscustomobject]@{ id = $Id; sessionId = "$Id-0000-4000-8000-000000000000"; name = $Name; cwd = $repo; kind = 'background'; status = $Status; startedAt = 0 }
    }
    $idle = ConvertTo-Json -InputObject @((New-Row 'aaaaaaa6' '#6 Works again' 'idle'), (New-Row 'aaaaaaa7' '#7 Stays idle' 'idle'))
    $busy = ConvertTo-Json -InputObject @((New-Row 'aaaaaaa6' '#6 Works again' 'busy'), (New-Row 'aaaaaaa7' '#7 Stays idle' 'idle'))
    Write-Utf8 (Join-Path $bin 'busy.json') $busy

    function WtId([int]$N) { "worktree:$(ConvertTo-NormPath $wt[$N])" }
    function TgId([int]$N) { "worktree-target:$(ConvertTo-NormPath (Join-Path $wt[$N] 'target'))" }
    function CacheId([string]$C) { "cache:$(ConvertTo-NormPath $C)" }
    $s6 = 'session:aaaaaaa6-0000-4000-8000-000000000000'
    $s7 = 'session:aaaaaaa7-0000-4000-8000-000000000000'
    function New-Plan([string]$Name) {
        $out = Join-Path $root "$Name.json"
        Invoke-Sweep 'inventory.ps1' @('-Root', $root, '-Out', $out, '-SkipClaudeData')
        return Read-Json $out
    }
    function Get-Item1($Plan, [string]$Id) { $Plan.items | Where-Object { $_.id -eq $Id } | Select-Object -First 1 }
    $dependent = @((WtId 1), (WtId 2), (WtId 5), (TgId 3), (CacheId $fresh))

    # ------------------------------------------------------------ the plan

    Set-Agents '[]'
    $empty = New-Plan 'plan-empty'
    foreach ($id in $dependent) { Check ((Get-Item1 $empty $id).verdict -eq 'safe') "control: with no sessions open, safe: $(Split-Path -Leaf $id)" }

    Set-Agents $idle; Set-Failing $true
    $blind = New-Plan 'plan-blind'
    foreach ($id in $dependent) {
        $i = Get-Item1 $blind $id
        Check ($i.verdict -eq 'review' -and $i.reason -match 'Claude session') "with claude agents failing, review: $(Split-Path -Leaf $id): $($i.reason)"
    }
    $safe = @($blind.items | Where-Object { $_.verdict -eq 'safe' } | ForEach-Object { $_.id })
    Check ($safe.Count -eq 1 -and $safe[0] -eq (CacheId $old)) "only the week-old cache, which no session has a say in, is still safe: $($safe -join ', ')"
    Check (@($blind.items | Where-Object { $_.kind -eq 'session' }).Count -eq 0) 'no session is listed'
    Check ((@($blind.warnings) -join ' ') -match "Couldn't read Claude sessions.*exited 1.*Not logged in") "the plan says why: $(@($blind.warnings) -join ' ')"
    Check ((Get-Item1 $blind (WtId 1)).evidence.sessionsKnown -eq $false) 'and its evidence says the sessions are unknown'

    Set-Failing $false
    $plan = New-Plan 'plan'
    foreach ($id in $dependent + $s6 + $s7) { Check ((Get-Item1 $plan $id).verdict -eq 'safe') "control: with the sessions read, safe: $(Split-Path -Leaf $id)" }
    Check ((Get-Item1 $plan (TgId 4)).verdict -eq 'review') "control: the open issue's target/ waits for a yes"

    # ------------------------------------------------------------ the executor

    function Invoke-Execute([string]$Name, [string[]]$RunIds) {
        $ids = Join-Path $root "$Name-ids.txt"; $rep = Join-Path $root "$Name-report.json"
        Write-Utf8 $ids ($RunIds -join "`n")
        Invoke-Sweep 'execute.ps1' @('-Plan', (Join-Path $root 'plan.json'), '-PlanHash', $plan.planHash, '-IdsFile', $ids, '-Report', $rep)
        return Read-Json $rep
    }
    function Out-Of($Report, [string]$Id) { $Report.results | Where-Object { $_.id -eq $Id } | Select-Object -First 1 }

    # The read fails from the start.
    Set-Failing $true
    $rep = Invoke-Execute 'blind' ($dependent + $s6 + $s7 + (TgId 4))
    foreach ($id in $dependent + $s6 + $s7) {
        $o = Out-Of $rep $id
        Check ($o.outcome -eq 'skipped' -and $o.reason -match "Claude session") "with the read failing at execution, skipped: $(Split-Path -Leaf $id): $($o.reason)"
    }
    $o = Out-Of $rep (TgId 4)
    Check ($o.outcome -eq 'skipped' -and $o.reason -match "Couldn't read Claude sessions") "and so is a review target/ named by id: $($o.reason)"
    $there = @($wt[1], $wt[2], (Join-Path $wt[3] 'target'), (Join-Path $wt[4] 'target'), $fresh) | Where-Object { -not (Test-Path -LiteralPath $_) }
    Check (@($there).Count -eq 0) "every folder is still there $(@($there) -join ', ')"
    Check (@(Get-Stops).Count -eq 0) 'and nothing was stopped'

    # 6 goes back to work while the worktrees are being removed; 7 stays idle.
    $hook = Join-Path $root 'hook.ps1'
    Write-Utf8 $hook @'
if ($env:SWEEP_TEST_HOOK_DO -eq 'busy') { Copy-Item -LiteralPath "$env:SWEEP_TEST_HOOK_BIN\busy.json" -Destination "$env:SWEEP_TEST_HOOK_BIN\agents.json" -Force }
if ($env:SWEEP_TEST_HOOK_DO -eq 'fail') { [IO.File]::WriteAllText("$env:SWEEP_TEST_HOOK_BIN\fail", 'x') }
'@
    $env:SWEEP_TEST_BEFORE_WORKTREE = $hook
    $env:SWEEP_TEST_HOOK_BIN = $bin
    Set-Failing $false
    $env:SWEEP_TEST_HOOK_DO = 'busy'
    $rep = Invoke-Execute 'busy' @((WtId 1), $s6, $s7)
    $o = Out-Of $rep (WtId 1)
    Check ($o.outcome -eq 'done' -and -not (Test-Path -LiteralPath $wt[1])) "control: the worktree before it is removed: $($o.outcome), $($o.reason)"
    $o = Out-Of $rep $s6
    Check ($o.outcome -eq 'skipped' -and $o.reason -match 'busy now') "a session that turns busy mid-sweep is skipped: $($o.outcome), $($o.reason)"
    $o = Out-Of $rep $s7
    Check ($o.outcome -eq 'done') "control: the idle one beside it is stopped: $($o.outcome), $($o.reason)"
    Check ((@(Get-Stops) -join ',') -eq 'aaaaaaa7') "claude stop ran once, for the idle one: $(@(Get-Stops) -join ', ')"

    # The read works in phase 1, then starts failing right before 2 is looked at again.
    Set-Agents $idle
    $env:SWEEP_TEST_HOOK_DO = 'fail'
    $rep = Invoke-Execute 'late' @((WtId 2), $s7)
    $o = Out-Of $rep (WtId 2)
    Check ($o.outcome -eq 'skipped' -and $o.reason -match "Couldn't read Claude sessions" -and (Test-Path -LiteralPath $wt[2])) "a read that fails mid-sweep keeps the worktree in hand: $($o.outcome), $($o.reason)"
    $o = Out-Of $rep $s7
    Check ($o.outcome -eq 'skipped' -and $o.reason -match 'left running.*Not logged in') "and leaves an idle session running: $($o.outcome), $($o.reason)"
    Check (@(Get-Stops).Count -eq 1) 'nothing more was stopped'
}
finally {
    $env:PATH = $path
    foreach ($v in $seams) { Remove-Item "Env:$v" -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host ''
if ($failures.Count) {
    Write-Host "$($failures.Count) failed, $passes passed" -ForegroundColor Red
    exit 1
}
Write-Host "all $passes passed" -ForegroundColor Green
exit 0
