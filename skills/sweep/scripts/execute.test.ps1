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
    Write-Utf8 (Join-Path $repo '.gitignore') "target/`n"
    G $repo add -A
    G $repo commit --quiet -m 'start'
    G $repo push --quiet origin main
    G $repo remote set-head origin main

    $wts = Join-Path $root 'wt'
    $wt = @{}
    foreach ($n in 11..16) {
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

    # A week-old cache (safe) beside the repos.
    $cache = Join-Path $root 'target-old'
    New-Item -ItemType Directory -Path (Join-Path $cache 'debug') | Out-Null
    Write-Utf8 (Join-Path $cache 'debug\lib.rlib') 'x'
    $old = (Get-Date).AddDays(-7)
    foreach ($p in @((Join-Path $cache 'debug\lib.rlib'), (Join-Path $cache 'debug'), $cache)) { (Get-Item -LiteralPath $p).LastWriteTime = $old }

    # ------------------------------------------------------------ the seams

    $agents = Join-Path $root 'agents.json'
    Write-Utf8 $agents (ConvertTo-Json -Depth 4 -InputObject @(
        [ordered]@{ pid = 999991; sessionId = 'sess-busy-15'; name = 'Fix it (#15)'; cwd = $wt[15]; kind = 'background'; status = 'busy'; startedAt = 0 }
    ))
    $issues = Join-Path $root 'issues.json'
    Write-Utf8 $issues '{ "11": "CLOSED", "12": "CLOSED", "13": "CLOSED", "14": "CLOSED", "15": "CLOSED", "16": "CLOSED" }'
    $env:SWEEP_TEST_AGENTS = $agents
    $env:SWEEP_TEST_ISSUES = $issues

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
    Check ((Item $cacheId).verdict -eq 'safe') 'the inventory calls the old cache safe'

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
    Write-Utf8 $ids ((@((WtId 11), (WtId 12), (WtId 13), (WtId 14), (WtId 15), (WtId 16), 'session:sess-busy-15', $cacheId)) -join "`n")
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
    $o = Outcome $cacheId
    Check ((-not (Test-Path -LiteralPath $cache)) -and $o.outcome -eq 'done') 'control: the week-old cache is deleted'
    Check ($report.counts.done -eq 2 -and $report.counts.skipped -eq 6) "the report counts 2 done and 6 skipped (got $($report.counts.done) and $($report.counts.skipped))"
    Check ($report.planHash -eq $forged.planHash) 'the report names the plan it ran by its hash'
}
finally {
    Remove-Item Env:SWEEP_TEST_AGENTS -ErrorAction SilentlyContinue
    Remove-Item Env:SWEEP_TEST_ISSUES -ErrorAction SilentlyContinue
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
