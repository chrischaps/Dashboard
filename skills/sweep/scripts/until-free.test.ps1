<#
.SYNOPSIS
  Proves a run to a free-space goal takes the oldest safe build output first, and only enough (#351).

.DESCRIPTION
  Against a throwaway root whose drive is a stand-in (SWEEP_TEST_FREE): it has 50 GB free, and each
  folder that goes gives 20 GB. `execute.ps1 -UntilFreeGb` takes the folder written longest ago,
  whichever kind it is, reads the drive again, and stops at the goal with the rest untouched. At the
  goal already, it takes nothing. Short of it with nothing safe left, it says so.

  It never takes a worktree, even a safe one, nor build output held at review or keep, even when
  they are named. A build that starts as its folder's turn comes keeps the folder.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/until-free.test.ps1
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
function Write-Utf8([string]$Path, [string]$Text) {
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
    [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding $false))
}
function Read-Json([string]$Path) { [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json }
# Build output as cargo lays it out, last written $Days ago. Deepest first: setting a file's time
# leaves its folder's alone, and making one doesn't.
function New-Target([string]$Dir, [double]$Days, [string]$Extra) {
    Write-Utf8 "$Dir\CACHEDIR.TAG" "Signature: 8a477f597d28d172789f06886806bc55`n# This file is a cache directory tag created by cargo.`n"
    Write-Utf8 "$Dir\.rustc_info.json" '{}'
    Write-Utf8 "$Dir\debug\deps\lib.rlib" ('x' * 2048)
    if ($Extra) { Write-Utf8 "$Dir\$Extra" 'mine' }
    $at = (Get-Date).AddDays(-$Days)
    foreach ($e in @(Get-ChildItem -LiteralPath $Dir -Recurse -Force | Sort-Object { $_.FullName.Length } -Descending) + (Get-Item -LiteralPath $Dir)) { $e.LastWriteTime = $at }
}

$root = Join-Path ([IO.Path]::GetTempPath()) ('sweep-goal-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$away = "$root-away"
New-Item -ItemType Directory -Path $root, $away | Out-Null
$root = (Get-Item -LiteralPath $root).FullName; $away = (Get-Item -LiteralPath $away).FullName
Write-Host "SWEEP until-free test in $root" -ForegroundColor Cyan
try {
    # ------------------------------------------------------------ the root

    $origin = "$away\origin.git"
    G $away init --quiet --bare --initial-branch=main $origin
    $repo = "$root\game"
    G $root clone --quiet $origin $repo
    foreach ($kv in @('user.email', 'sweep-test@example.invalid'), @('user.name', 'Sweep test'), @('commit.gpgsign', 'false')) { G $repo config $kv[0] $kv[1] }
    Write-Utf8 "$repo\Cargo.toml" "[workspace]`n"
    Write-Utf8 "$repo\.gitignore" "target/`n"
    Write-Utf8 "$repo\engine\Cargo.toml" "[workspace]`n"
    G $repo add -A
    G $repo commit --quiet -m 'start'
    G $repo push --quiet origin main
    G $repo remote set-head origin main
    # A worktree on an open issue, and one whose issue is closed and holds nothing: safe, whole.
    G $repo worktree add --quiet -b issue-7 "$root\game-7" main
    G $repo worktree add --quiet -b issue-8 "$root\game-8" main
    G $root clone --quiet $origin "$root\studio"
    G $root clone --quiet $origin "$root\recent"

    $dirs = [ordered]@{
        building = "$root\target-building"      # 50 days, and a build starts in it as its turn comes
        engine   = "$repo\engine\target"        # 40
        cache    = "$root\target-old"           # 30
        worktree = "$root\game-7\target"        # 20
        main     = "$repo\target"               # 10
        studio   = "$root\studio\target"        # 60, with a film in it
        recent   = "$root\recent\target"        # 3
    }
    New-Target $dirs.building 50; New-Target $dirs.engine 40; New-Target $dirs.cache 30
    New-Target $dirs.worktree 20; New-Target $dirs.main 10; New-Target $dirs.recent 3
    New-Target $dirs.studio 60 'showcase\film.mkv'

    $env:SWEEP_TEST_AGENTS = "$away\agents.json"; Write-Utf8 $env:SWEEP_TEST_AGENTS '[]'
    $env:SWEEP_TEST_ISSUES = "$away\issues.json"; Write-Utf8 $env:SWEEP_TEST_ISSUES '{ "7": "OPEN", "8": "CLOSED" }'
    # The drive: 50 GB free, and 20 GB more for each of these folders that is gone.
    $env:SWEEP_TEST_FREE = "$away\free.ps1"
    Write-Utf8 $env:SWEEP_TEST_FREE ('$gone = @(' + ((@($dirs.Values) | ForEach-Object { "'$_'" }) -join ', ') + ') | Where-Object { -not (Test-Path -LiteralPath $_) }' + "`n" + '[int64](50GB + 20GB * @($gone).Count)' + "`n")
    # And a build that begins in one of them just as it is about to be checked.
    $env:SWEEP_TEST_BEFORE_FOLDER = "$away\build.ps1"
    Write-Utf8 $env:SWEEP_TEST_BEFORE_FOLDER ('param($dir) if ($dir -like ''*target-building'') { [IO.File]::WriteAllText("$dir\debug\deps\new.rmeta", ''x'') }' + "`n")

    $planPath = "$away\plan.json"
    $inv = Invoke-Sweep 'inventory.ps1' @('-Root', $root, '-Out', $planPath, '-SkipClaudeData', '-SkipBranches', '-SkipProjectCaches')
    if ($inv.Code -ne 0) { Write-Host $inv.Out }
    $plan = Read-Json $planPath
    $items = @($plan.items | ForEach-Object { $_ })
    $id = @{}
    foreach ($k in $dirs.Keys) { $id[$k] = ($items | Where-Object { $_.path -and (ConvertTo-NormPath $_.path) -eq (ConvertTo-NormPath $dirs[$k]) } | Select-Object -First 1).id }
    $id.closed = ($items | Where-Object { $_.kind -eq 'worktree' -and (Split-Path -Leaf $_.path) -eq 'game-8' }).id
    $verdicts = @($dirs.Keys | ForEach-Object { $k = $_; "$k $(($items | Where-Object { $_.id -eq $id[$k] }).verdict)" }) -join ', '
    Check ($verdicts -eq 'building safe, engine safe, cache safe, worktree safe, main safe, studio keep, recent review') "the plan: $verdicts"
    Check (($items | Where-Object { $_.id -eq $id.closed }).verdict -eq 'safe') '  ...and a worktree that is safe whole'

    function Invoke-Goal([double]$Gb, [string[]]$Named, [string[]]$More) {
        $rep = "$away\report-$([guid]::NewGuid().ToString('N').Substring(0, 6)).json"
        $how = @('-UntilFreeGb', $Gb.ToString([Globalization.CultureInfo]::InvariantCulture)) + @($More | Where-Object { $_ })
        if ($Named) { Write-Utf8 "$away\ids.txt" ($Named -join "`n"); $how += @('-IdsFile', "$away\ids.txt") }
        $r = Invoke-Sweep 'execute.ps1' (@('-Plan', $planPath, '-PlanHash', $plan.planHash, '-Report', $rep, '-Progress', "$away\progress.json") + $how)
        $report = $(if (Test-Path -LiteralPath $rep) { Read-Json $rep } else { $null })
        $results = @($report.results | Where-Object { $_ })
        return [pscustomobject]@{ Code = $r.Code; Out = $r.Out; goal = $report.goal; results = $results; done = @($results | Where-Object { $_.outcome -eq 'done' } | ForEach-Object { $x = $_.id; $id.Keys | Where-Object { $id[$_] -eq $x } }) }
    }
    function Left { return @($dirs.Keys | Where-Object { Test-Path -LiteralPath $dirs[$_] }) -join ', ' }
    $all = @($dirs.Keys) -join ', '

    # ------------------------------------------------------------ nothing to do, and nothing done

    $r = Invoke-Goal 50
    Check ($r.Code -eq 0 -and $r.goal.reached -and $r.results.Count -eq 0 -and $r.goal.leftCount -eq 5 -and (Left) -eq $all) "with the goal's space free already, nothing goes: $($r.goal.leftCount) safe left alone"
    $r = Invoke-Goal 95 @() @('-DryRun')
    Check ($r.Code -eq 0 -and @($r.results | Where-Object { $_.outcome -eq 'would-run' }).Count -ge 4 -and (Left) -eq $all) "a dry run names what would go and deletes nothing: $(@($r.results | ForEach-Object { $_.label }) -join ', ')"
    $r = Invoke-Goal 0
    Check ($r.Code -ne 0 -and $r.Out -match 'above 0' -and (Left) -eq $all) 'a goal of 0 is refused'
    $r = Invoke-Goal 95 @() @('-AllBranches')
    Check ($r.Code -ne 0 -and (Left) -eq $all) '  ...and so is one beside -AllBranches'

    # ------------------------------------------------------------ only what was named, and only safe

    # The dry run above ran the hook too, so the plan's date for it is already past.
    $r = Invoke-Goal 500 @($id.recent, $id.studio, $id.closed)
    Check (@($r.results | Where-Object { $_.outcome -eq 'refused' }).Count -eq 3 -and -not $r.goal.reached -and (Left) -eq $all -and (Test-Path -LiteralPath "$root\game-8")) "named, a target/ at review, one with a film in it and a safe worktree are all refused: $(@($r.results | ForEach-Object { $_.outcome }) -join ', ')"

    # ------------------------------------------------------------ oldest first, and only enough

    $r = Invoke-Goal 95
    Check (($r.done -join ', ') -eq 'engine, cache, worktree') "95 GB takes three of the four, oldest write first, whatever kind each is: $($r.done -join ', ')"
    Check ($r.goal.reached -and $r.goal.leftCount -eq 1 -and $r.goal.leftBytes -gt 0 -and (Left) -eq 'building, main, studio, recent') "  ...and stops there, with the newest safe one untouched: $(Left)"
    $b = $r.results | Where-Object { $_.id -eq $id.building }
    Check ($b.outcome -eq 'skipped' -and $b.reason -match 'Written since the plan') "  ...a build that starts as its turn comes keeps its folder: $($b.reason)"
    Check ((Test-Path -LiteralPath "$root\game-7\Cargo.toml") -and (Test-Path -LiteralPath "$repo\engine\Cargo.toml")) '  ...and the checkouts stay'
    $p = Read-Json "$away\progress.json"
    Check ($p.phase -eq 'reporting' -and $p.total -eq 5) "  ...with progress written as it went: $($p.phase), of $($p.total)"

    # ------------------------------------------------------------ not enough to be had

    $r = Invoke-Goal 500
    Check (($r.done -join ', ') -eq 'main' -and -not $r.goal.reached -and $r.goal.leftCount -eq 0) "500 GB can't be met: it takes the last safe one and says it fell short: $($r.done -join ', '), reached $($r.goal.reached)"
    Check ((Left) -eq 'building, studio, recent' -and (Test-Path -LiteralPath "$($dirs.studio)\showcase\film.mkv") -and (Test-Path -LiteralPath "$root\game-8\Cargo.toml")) "  ...the film, this week's build and the safe worktree stay: $(Left)"
}
finally {
    Remove-Item Env:SWEEP_TEST_AGENTS, Env:SWEEP_TEST_ISSUES, Env:SWEEP_TEST_FREE, Env:SWEEP_TEST_BEFORE_FOLDER -ErrorAction SilentlyContinue
    if (-not $Keep) {
        foreach ($top in $root, $away) {
            Get-ChildItem -LiteralPath $top -Recurse -Force -File | ForEach-Object { $_.IsReadOnly = $false }
            [IO.Directory]::Delete($top, $true)
        }
    }
}

Write-Host ''
if ($failures.Count) {
    Write-Host ("{0} passed, {1} FAILED" -f $passes, $failures.Count) -ForegroundColor Red
    exit 1
}
Write-Host ("{0} passed" -f $passes) -ForegroundColor Green
exit 0
