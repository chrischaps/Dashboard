<#
.SYNOPSIS
  Proves a failed issue-state read says why, retries, and never makes anything safe (#257).

.DESCRIPTION
  Builds a repo beside a local bare origin whose path holds github.com/test/app.git, so the
  inventory takes it for a GitHub repo, with a clean worktree for each of #31, #32 and #33.
  Only `gh` is stood in for (SWEEP_TEST_GH), with the shapes the real one was seen to give:
  exit 1 and the reason on stderr, and, on a number that doesn't resolve, exit 1 with a
  partial answer on stdout. So the real parsing, retries, verdicts and warnings all run.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/issue-states.test.ps1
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
function Write-Utf8([string]$Path, [string]$Text) { [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding $false)) }

$root = Join-Path ([IO.Path]::GetTempPath()) ('sweep-issues-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $root | Out-Null
Write-Host "SWEEP issue-states test in $root" -ForegroundColor Cyan
try {
    # ------------------------------------------------------------ the repo and its origin

    $origin = ((Join-Path $root 'github.com\test\app.git') -replace '\\', '/')
    $repo = Join-Path $root 'app'
    New-Item -ItemType Directory -Path $origin -Force | Out-Null
    G $root init --quiet --bare --initial-branch=main $origin
    G $root clone --quiet $origin $repo
    G $repo config user.email 'sweep-test@example.invalid'
    G $repo config user.name 'Sweep test'
    G $repo config commit.gpgsign false
    Write-Utf8 (Join-Path $repo 'README.md') "app`n"
    G $repo add -A
    G $repo commit --quiet -m 'start'
    G $repo push --quiet origin main
    G $repo remote set-head origin main
    $wt = @{}
    foreach ($n in 31, 32, 33) {
        $wt[$n] = Join-Path $root "wt\app-$n"
        G $repo worktree add --quiet -b "issue-$n" $wt[$n] main
    }

    # ------------------------------------------------------------ the seams

    $agents = Join-Path $root 'agents.json'
    Write-Utf8 $agents '[]'
    $env:SWEEP_TEST_AGENTS = $agents
    # An empty home, so each inventory skips this machine's Claude data: a `claude purge
    # --dry-run` per deleted project is over a minute a run here, and none of this test's.
    $realHome = $env:USERPROFILE
    $env:USERPROFILE = Join-Path $root 'home'
    New-Item -ItemType Directory -Path (Join-Path $env:USERPROFILE '.claude\projects') -Force | Out-Null
    Write-Utf8 (Join-Path $env:USERPROFILE '.claude.json') '{ "projects": {} }'

    # The stand-in `gh`. The script of answers is a file: one line per call, the last repeating.
    #   ok         every number asked is CLOSED
    #   down       exit 1, and the reason on stderr
    #   silent     exit 1, and nothing anywhere
    #   garbage    exit 0, and something that isn't JSON
    #   partial33  #33 doesn't resolve, as GitHub says it: exit 1, partial answer on stdout
    #   busy32     #32 errors with something other than NOT_FOUND, the rest are answered
    $script_ = Join-Path $root 'gh-answers.txt'
    $calls = Join-Path $root 'gh-calls.txt'
    $fake = Join-Path $root 'gh.ps1'
    Write-Utf8 $fake @'
$query = @($args | Where-Object { "$_" -like 'query=*' })[0]
$nums = @([regex]::Matches($query, 'n(\d+): issueOrPullRequest') | ForEach-Object { [int]$_.Groups[1].Value })
$prior = @(if (Test-Path -LiteralPath $env:SWEEP_TEST_GH_CALLS) { Get-Content -LiteralPath $env:SWEEP_TEST_GH_CALLS })
Add-Content -LiteralPath $env:SWEEP_TEST_GH_CALLS -Value ($nums -join ',')
$answers = @(Get-Content -LiteralPath $env:SWEEP_TEST_GH_ANSWERS)
$mode = $answers[[math]::Min($prior.Count, $answers.Count - 1)]
function Node([int]$N, [bool]$Gone) { if ($Gone) { "`"n$N`":null" } else { "`"n$N`":{`"__typename`":`"Issue`",`"state`":`"CLOSED`",`"title`":`"test #$N`",`"closedAt`":null}" } }
function Answer($Gone, $Errors) {
    $nodes = @($nums | ForEach-Object { Node $_ ($Gone -contains $_) }) -join ','
    $e = $(if ($Errors) { ",`"errors`":[$Errors]" } else { '' })
    "{`"data`":{`"repository`":{$nodes}}$e}"
}
switch ($mode) {
    'ok'      { Answer @() $null; exit 0 }
    'down'    { Write-Error 'HTTP 502: Bad Gateway (https://api.github.com/graphql)'; exit 1 }
    'silent'  { exit 1 }
    'garbage' { '<html>a captive portal</html>'; exit 0 }
    'partial33' {
        if ($nums -notcontains 33) { Answer @() $null; exit 0 }
        Answer @(33) '{"type":"NOT_FOUND","path":["repository","n33"],"message":"Could not resolve to an issue or pull request with the number of 33."}'
        Write-Error 'gh: Could not resolve to an issue or pull request with the number of 33.'
        exit 1
    }
    'busy32' {
        if ($nums -notcontains 32) { Answer @() $null; exit 0 }
        Answer @(32) '{"type":"SERVICE_UNAVAILABLE","path":["repository","n32"],"message":"Something went wrong while executing your query."}'
        Write-Error 'gh: Something went wrong while executing your query.'
        exit 1
    }
}
'@
    $env:SWEEP_TEST_GH = $fake
    $env:SWEEP_TEST_GH_ANSWERS = $script_
    $env:SWEEP_TEST_GH_CALLS = $calls

    # One inventory, on the given answers. Returns the plan, and the calls gh took, which are the
    # issue states' alone: branches.test.ps1 has the branches (#337).
    function Plan([string[]]$Answers) {
        Write-Utf8 $script_ ($Answers -join "`n")
        Remove-Item -LiteralPath $calls -ErrorAction SilentlyContinue
        $path = Join-Path $root ('plan-' + [guid]::NewGuid().ToString('N').Substring(0, 6) + '.json')
        $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'inventory.ps1') -Root $root -Out $path -SkipBranches *> $null
        $ErrorActionPreference = $prev
        $p = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8) | ConvertFrom-Json
        return [pscustomobject]@{
            Path = $path; Hash = $p.planHash; Plan = $p
            Items = @($p.items | ForEach-Object { $_ })
            Warnings = @($p.warnings | Where-Object { $_ -match 'issue' })
            Calls = @(if (Test-Path -LiteralPath $calls) { Get-Content -LiteralPath $calls })
        }
    }
    function Wt($P, [int]$N) { $id = "worktree:$(ConvertTo-NormPath $wt[$N])"; $P.Items | Where-Object { $_.id -eq $id } | Select-Object -First 1 }

    # ------------------------------------------------------------ a read that never comes back

    $p = Plan @('down')
    Check ($p.Calls.Count -eq 3) "a failed read is tried three times, no more: $($p.Calls.Count)"
    Check ($p.Warnings.Count -eq 1 -and $p.Warnings[0] -match 'HTTP 502: Bad Gateway') "the warning names the cause: $($p.Warnings -join ' / ')"
    Check ($p.Warnings[0] -match 'test/app' -and $p.Warnings[0] -match 'after 3 tries') '  ...and the repo, and how many tries it took'
    foreach ($n in 31, 32, 33) {
        $i = Wt $p $n
        Check ($i.verdict -eq 'review' -and $i.reason -match "Couldn't read the state of #$n") "the clean worktree of #$n stays in review: $($i.verdict), $($i.reason)"
    }

    $p = Plan @('silent')
    Check ($p.Warnings[0] -match 'exited 1') "a read that fails silently says so: $($p.Warnings -join ' / ')"
    $p = Plan @('garbage')
    Check ($p.Warnings[0] -match "wasn't JSON" -and $p.Warnings[0] -match 'captive portal') "an answer that isn't JSON says so: $($p.Warnings -join ' / ')"
    Check ((Wt $p 31).verdict -eq 'review') '  ...and its worktree stays in review'

    # ------------------------------------------------------------ a blip

    $p = Plan @('down', 'ok')
    Check ($p.Calls.Count -eq 2) "a read that fails once is tried once more: $($p.Calls.Count)"
    Check ($p.Warnings.Count -eq 0) "  ...and leaves no warning: $($p.Warnings -join ' / ')"
    foreach ($n in 31, 32, 33) { Check ((Wt $p $n).verdict -eq 'safe') "  ...and #$n gets its normal verdict: $((Wt $p $n).verdict)" }
    $blip = $p

    # ------------------------------------------------------------ a partial answer

    $p = Plan @('partial33')
    Check ((Wt $p 31).verdict -eq 'safe' -and (Wt $p 32).verdict -eq 'safe') 'a number that does not resolve costs the rest of the repo nothing'
    Check ((Wt $p 33).verdict -eq 'review') "  ...its own worktree stays in review: $((Wt $p 33).reason)"
    Check ($p.Calls.Count -eq 1) "  ...it isn't retried, because that is an answer: $($p.Calls.Count) call"
    Check ($p.Warnings.Count -eq 1 -and $p.Warnings[0] -match '#33' -and $p.Warnings[0] -match 'Could not resolve') "  ...and the warning names it: $($p.Warnings -join ' / ')"

    $p = Plan @('busy32', 'ok')
    Check ($p.Calls.Count -eq 2 -and $p.Calls[1] -eq '32') "a retry asks only for what is still unread: $($p.Calls -join ' then ')"
    Check ((Wt $p 31).verdict -eq 'safe' -and (Wt $p 32).verdict -eq 'safe' -and $p.Warnings.Count -eq 0) '  ...and the answers of both calls count'

    $p = Plan @('busy32')
    Check ((Wt $p 31).verdict -eq 'safe' -and (Wt $p 32).verdict -eq 'review') 'a number that keeps failing holds only its own worktree'
    Check ($p.Warnings.Count -eq 1 -and $p.Warnings[0] -match 'Something went wrong') "  ...and the warning says what GitHub said: $($p.Warnings -join ' / ')"

    # ------------------------------------------------------------ the phases

    $phases = @($blip.Plan.phases | ForEach-Object { $_ })
    $sum = [int64](($phases | ForEach-Object { $_.ms } | Measure-Object -Sum).Sum)
    Check ($phases.Count -gt 5 -and @($phases | Where-Object { $_.name -isnot [string] -or $_.ms -lt 0 }).Count -eq 0) "a plan reports each phase: $($phases.Count) of them"
    Check (@($phases | Where-Object { $_.name -eq 'issue states' }).Count -eq 1) '  ...one of them the issue states'
    Check ((@($phases | Where-Object { $_.name -eq 'issue states' })[0].ms) -ge 1000) '  ...whose time holds the backoff of the retry'
    Check ($sum -le $blip.Plan.durationMs -and ($blip.Plan.durationMs - $sum) -lt 1000) "  ...and they add up to the run: $sum of $($blip.Plan.durationMs) ms"

    # ------------------------------------------------------------ the executor

    # A plan made while reads worked, run while they don't: the re-check can't read the state
    # either, so nothing goes.
    Write-Utf8 $script_ 'down'
    $ids = Join-Path $root 'ids.txt'
    Write-Utf8 $ids "worktree:$(ConvertTo-NormPath $wt[31])"
    $report = Join-Path $root 'report.json'
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'execute.ps1') -Plan $blip.Path -PlanHash $blip.Hash -IdsFile $ids -Report $report *> $null
    $ErrorActionPreference = $prev
    $o = @(([IO.File]::ReadAllText($report, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })[0]
    Check ((Test-Path -LiteralPath $wt[31]) -and $o.outcome -eq 'skipped' -and $o.reason -match "Couldn't read the state") "the executor removes nothing it can't read: $($o.outcome), $($o.reason)"

    # And the same plan once the read is back: the control, so that can't pass by doing nothing.
    Write-Utf8 $script_ 'ok'
    Remove-Item -LiteralPath $report
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'execute.ps1') -Plan $blip.Path -PlanHash $blip.Hash -IdsFile $ids -Report $report *> $null
    $ErrorActionPreference = $prev
    $o = @(([IO.File]::ReadAllText($report, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })[0]
    Check ((-not (Test-Path -LiteralPath $wt[31])) -and $o.outcome -eq 'done') "control: with the read back, it goes: $($o.outcome), $($o.reason)"
}
finally {
    if ($realHome) { $env:USERPROFILE = $realHome }
    foreach ($v in 'SWEEP_TEST_AGENTS', 'SWEEP_TEST_GH', 'SWEEP_TEST_GH_ANSWERS', 'SWEEP_TEST_GH_CALLS') { Remove-Item "Env:$v" -ErrorAction SilentlyContinue }
    if (-not $Keep) { & cmd.exe /c rd /s /q "$root" 2>$null | Out-Null }
}

Write-Host ''
if ($failures.Count) {
    Write-Host ("{0} passed, {1} FAILED" -f $passes, $failures.Count) -ForegroundColor Red
    exit 1
}
Write-Host ("{0} passed" -f $passes) -ForegroundColor Green
exit 0
