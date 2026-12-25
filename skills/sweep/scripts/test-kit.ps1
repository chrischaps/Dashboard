<#
.SYNOPSIS
  What the parts of the executor's test share (#357): a throwaway repo, its seams, and a run.

.DESCRIPTION
  One script used to prove all of execute.ps1, against one repo of 60 worktrees, and ran close to
  its time limit. It is six parts now, one to a subject, each with a repo of its own holding only
  the worktrees that subject needs, so they can run side by side:

    execute.test.ps1        a plan forged to call everything safe, sessions, links, the hash
    locks.test.ps1          whose lock still holds a worktree
    kept-targets.test.ps1   the old target/ of a worktree that stays
    fresh-targets.test.ps1  recent build output: a yes, a build that starts, a trim
    closed-work.test.ps1    what a closed issue leaves behind, and what phase 3 reads again
    held-files.test.ps1     files git ignores, and files cargo didn't make

  A part dot-sources this file, calls New-TestRoot, and does the rest in a try whose finally calls
  Remove-TestRoot; Exit-Test ends it. The functions here read four variables that a part sets by
  these names: $root, $repo, $wt (issue number to worktree path) and $plan (the honest plan).

  Whatever part a check is in, the plan and the executor are the real ones. Only sessions, issue
  states and merged pull requests come from files, by the SWEEP_TEST_* seams in lib.ps1.
#>
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib.ps1')
$failures = New-Object System.Collections.ArrayList
$passes = 0
$runs = 0
$started = New-Object System.Collections.ArrayList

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
function Write-Utf8([string]$Path, [string]$Text) {
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
    [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding $false))
}
function Read-Json([string]$Path) { [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json }
function New-Junction([string]$Link, [string]$Target) { & cmd.exe /c mklink /J "$Link" "$Target" | Out-Null }

# ------------------------------------------------------------ the root, and the end of it

function New-TestRoot([string]$Name) {
    Remove-Item Env:SWEEP_TEST_* -ErrorAction SilentlyContinue
    $dir = Join-Path ([IO.Path]::GetTempPath()) ("sweep-$Name-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $dir | Out-Null
    Write-Host "SWEEP $Name test in $dir" -ForegroundColor Cyan
    return $dir
}
# A process the test needs alive. Remove-TestRoot ends it.
function Start-TestProcess([string]$File, [string[]]$With) {
    $p = Start-Process -FilePath $File -ArgumentList $With -WindowStyle Hidden -PassThru
    [void]$started.Add($p)
    return $p
}
function Remove-TestRoot([switch]$Keep) {
    foreach ($p in $started) { if (-not $p.HasExited) { $p.Kill(); $p.WaitForExit(5000) | Out-Null } }
    Remove-Item Env:SWEEP_TEST_* -ErrorAction SilentlyContinue
    if (-not $Keep) { & cmd.exe /c rd /s /q "$root" 2>$null | Out-Null }
}
function Exit-Test {
    Write-Host ''
    if ($failures.Count) {
        Write-Host ("{0} passed, {1} FAILED" -f $passes, $failures.Count) -ForegroundColor Red
        exit 1
    }
    Write-Host ("{0} passed" -f $passes) -ForegroundColor Green
    exit 0
}

# ------------------------------------------------------------ the repo and its worktrees

# A repo laid out like a game's, with a local bare origin: $root\app and $root\origin.git.
function New-TestRepo {
    $origin = Join-Path $root 'origin.git'
    $dir = Join-Path $root 'app'
    G $root init --quiet --bare --initial-branch=main $origin
    G $root clone --quiet $origin $dir
    G $dir config user.email 'sweep-test@example.invalid'
    G $dir config user.name 'Sweep test'
    G $dir config commit.gpgsign false
    Write-Utf8 "$dir\README.md" "app`n"
    # Anchored, as a game repo's is: only engine/'s own .gitignore covers engine/target (#255).
    Write-Utf8 "$dir\.gitignore" "/target/`nnode_modules/`n__pycache__/`nbook/`nrenders/`n.env`n.claude/settings.local.json`n"
    # mdBook's output is known by the book.toml beside it (#324).
    Write-Utf8 "$dir\docs\book.toml" "[book]`n"
    # Ignored, so it's in the main checkout only. Claude Code copies it into its worktrees.
    Write-Utf8 "$dir\.claude\settings.local.json" "{ `"permissions`": {} }`n"
    Write-Utf8 "$dir\Cargo.toml" "[workspace]`n"
    # The engine subtree, which builds in its own engine/target.
    Write-Utf8 "$dir\engine\Cargo.toml" "[workspace]`n"
    Write-Utf8 "$dir\engine\.gitignore" "/target/`n"
    # A folder called target beside a manifest, which git tracks: source, not build output.
    Write-Utf8 "$dir\tools\Cargo.toml" "[package]`n"
    Write-Utf8 "$dir\tools\target\triple.json" "{}`n"
    G $dir add -A
    G $dir commit --quiet -m 'start'
    G $dir push --quiet origin main
    G $dir remote set-head origin main
    return $dir
}
# A worktree on branch issue-<n> for each number.
function New-TestWorktrees([int[]]$Numbers) {
    $made = @{}
    foreach ($n in $Numbers) {
        $made[$n] = Join-Path $root "wt\app-$n"
        G $repo worktree add --quiet -b "issue-$n" $made[$n] main
    }
    return $made
}
# One tied to no issue: its branch and folder name no number.
function New-UntiedWorktree([string]$Name) {
    $dir = Join-Path $root "wt\$Name"
    G $repo worktree add --quiet -b "spike/$Name" $dir main
    return $dir
}
function New-Commit([int]$N, [string]$Message, [string]$File = 'feature.txt') {
    Write-Utf8 (Join-Path $wt[$N] $File) "$Message`n"
    G $wt[$N] add -A
    G $wt[$N] commit --quiet -m $Message
}
function New-Claim([int]$N) { G $repo push --quiet origin "main:refs/heads/claim/issue-$N" }
function Get-WorktreeState([string]$Dir) {
    [pscustomobject]@{
        Head = (& git -C $Dir rev-parse HEAD)
        Branch = (& git -C $Dir symbolic-ref --short HEAD)
        Status = (@(& git -C $Dir status --porcelain --untracked-files=normal) -join '|')
    }
}
function Test-SameState($A, $B) { $A.Head -and $A.Head -eq $B.Head -and $A.Branch -eq $B.Branch -and $A.Status -eq $B.Status }

# Locks (#256). The pid of a process that has exited, for a session that is gone.
function Get-DeadPid {
    $p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', 'exit' -WindowStyle Hidden -PassThru
    $p.WaitForExit()
    return $p.Id
}
function Lock-Worktree([int]$N, [string]$Reason) { G $repo worktree lock --reason $Reason $wt[$N] }
function Get-LockLine([int]$N) {
    $at = $false
    foreach ($l in @(& git -C $repo worktree list --porcelain)) {
        if ($l -like 'worktree *') { $at = ((ConvertTo-NormPath $l.Substring(9)) -eq (ConvertTo-NormPath $wt[$N])) }
        elseif ($at -and $l -like 'locked*') { return $l }
    }
    return $null
}

# ------------------------------------------------------------ build output

function New-FreshTarget([string]$Dir, [int]$Bytes = 1) { Write-Utf8 (Join-Path $Dir 'target\debug\new.exe') ('x' * $Bytes) }
# Build output nobody has written to for a while, the kind a kept worktree should give up.
function New-OldTarget([string]$Dir, [int]$Days = 7) {
    $t = Join-Path $Dir 'target'
    Write-Utf8 "$t\debug\deps\lib.rlib" ('x' * 2048)
    $then = (Get-Date).AddDays(-$Days)
    foreach ($p in "$t\debug\deps\lib.rlib", "$t\debug\deps", "$t\debug", $t) { (Get-Item -LiteralPath $p).LastWriteTime = $then }
    return $t
}
# A cache written just now, with the dep-info cargo leaves, naming what it built.
function New-FreshCache([string]$Name, [string[]]$Sources) {
    $c = Join-Path $root $Name
    Write-Utf8 "$c\debug\deps\app.rlib" ('x' * 1024)
    Write-Utf8 "$c\.rustc_info.json" '{}'
    if ($Sources) {
        $esc = @($Sources | ForEach-Object { $_ -replace ' ', '\ ' })
        Write-Utf8 "$c\debug\app.d" ("$c\debug\app.exe: " + ($esc -join ' ') + "`n")
    }
    return $c
}

# ------------------------------------------------------------ the seams

function Set-Agents([object[]]$List) {
    $env:SWEEP_TEST_AGENTS = Join-Path $root 'agents.json'
    Write-Utf8 $env:SWEEP_TEST_AGENTS (ConvertTo-Json -Depth 4 -InputObject @($List | Where-Object { $_ }))
}
# A background session with a live pid, as `claude agents --json` gives it.
function New-Session([int]$N, [string]$Name, [string]$Cwd, [string]$Status) {
    [ordered]@{ pid = 999900 + $N; id = "abcdef$N"; sessionId = "abcdef$N-0000-4000-8000-0000000000$N"; name = $Name; cwd = $Cwd; kind = 'background'; status = $Status; startedAt = 0 }
}
# A number in neither list is an issue that can't be read.
function Set-Issues([int[]]$Closed, [int[]]$Open) {
    $map = [ordered]@{}
    foreach ($n in $Closed) { $map["$n"] = 'CLOSED' }
    foreach ($n in $Open) { $map["$n"] = 'OPEN' }
    $env:SWEEP_TEST_ISSUES = Join-Path $root 'issues.json'
    Write-Utf8 $env:SWEEP_TEST_ISSUES (ConvertTo-Json -InputObject $map)
}
# Heads of merged pull requests: sha to number.
function Set-Merged($Map) {
    $env:SWEEP_TEST_MERGED = Join-Path $root 'merged.json'
    Write-Utf8 $env:SWEEP_TEST_MERGED (ConvertTo-Json -InputObject $Map)
}
function Set-Hook([ValidateSet('WORKTREE', 'FOLDER')][string]$Before, [string]$Body) {
    $file = Join-Path $root "before-$Before.ps1"
    Write-Utf8 $file $Body
    Set-Item "Env:SWEEP_TEST_BEFORE_$Before" $file
}
function Clear-Hooks { Remove-Item Env:SWEEP_TEST_BEFORE_*, Env:SWEEP_TEST_HOOK_* -ErrorAction SilentlyContinue }

# ------------------------------------------------------------ the plan, and a run of it

function Invoke-Sweep([string]$Script, [string[]]$ScriptArgs) {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot $Script) @ScriptArgs 2>&1 | ForEach-Object { "$_" }
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prev
    if ($code -ne 0) { Write-Host ($out -join "`n") -ForegroundColor DarkGray }
    return [pscustomobject]@{ Code = $code; Out = ($out -join "`n") }
}
function Read-Plan([string]$Path) {
    $body = Read-Json $Path
    return [pscustomobject]@{ Path = $Path; Hash = $body.planHash; Totals = $body.totals; Items = @($body.items | ForEach-Object { $_ }) }
}
# The honest plan. $More is what else the inventory is told.
function Get-TestPlan([string[]]$More = @()) {
    $path = Join-Path $root 'plan.json'
    $r = Invoke-Sweep 'inventory.ps1' (@('-Root', $root, '-Out', $path) + $More)
    Check ($r.Code -eq 0 -and (Test-Path -LiteralPath $path)) 'the inventory writes a plan'
    return Read-Plan $path
}
# A plan someone edited, with the hash made right again, so only the live re-check stands between.
function Save-Plan([string]$Name, $Body) {
    $Body.planHash = Get-PlanHash @($Body.items | ForEach-Object { $_ })
    $path = Join-Path $root "$Name.json"
    Write-Utf8 $path (ConvertTo-Json -InputObject $Body -Depth 20)
    return Read-Plan $path
}
# Every item marked safe: what a model retyping the plan could hand the executor.
function New-ForgedPlan([object[]]$Add = @()) {
    $body = Read-Json $plan.Path
    $body.items = @($body.items | ForEach-Object { $_ }) + $Add
    foreach ($i in $body.items) {
        $i.verdict = 'safe'
        $i.reason = 'forged'
        if ($i.action) { $i.action.manual = $false }
    }
    return Save-Plan 'forged' $body
}
# Runs the executor on the ids named, or with -AllSafe when none are. A run that was refused has no
# Report and no Results.
function Invoke-Execute($Of, [string[]]$Ids = @(), [string[]]$More = @()) {
    $script:runs++
    $report = Join-Path $root "report-$runs.json"
    $which = @('-AllSafe')
    if ($Ids.Count) {
        $file = Join-Path $root "ids-$runs.txt"
        Write-Utf8 $file ($Ids -join "`n")
        $which = @('-IdsFile', $file)
    }
    $r = Invoke-Sweep 'execute.ps1' (@('-Plan', $Of.Path, '-PlanHash', $Of.Hash, '-Report', $report) + $which + $More)
    $body = $(if ($r.Code -eq 0) { Read-Json $report })
    return [pscustomobject]@{ Code = $r.Code; Out = $r.Out; ReportPath = $report; Report = $body; Results = @($body.results | Where-Object { $_ }) }
}
function Outcome($Ran, [string]$Id) { $Ran.Results | Where-Object { $_.id -eq $Id } | Select-Object -First 1 }

function Item([string]$Id) { $plan.Items | Where-Object { $_.id -eq $Id } | Select-Object -First 1 }
function WtId([int]$N) { "worktree:$(ConvertTo-NormPath $wt[$N])" }
function TgId([int]$N) { "worktree-target:$(ConvertTo-NormPath (Join-Path $wt[$N] 'target'))" }
function TrimId([int]$N) { "target-trim:$(ConvertTo-NormPath (Join-Path $wt[$N] 'target'))" }
function CacheId([string]$Path) { "cache:$(ConvertTo-NormPath $Path)" }
function RepoTargetId([string]$Path) { "repo-target:$(ConvertTo-NormPath $Path)" }

# The plan the schema checks: what signald would refuse a whole run over.
function Test-SafeTargets {
    $safe = @($plan.Items | Where-Object { $_.kind -eq 'worktree-target' -and $_.verdict -eq 'safe' })
    Check ($safe.Count -gt 0 -and @($safe | Where-Object { $_.evidence.ignored -ne $true -or $_.evidence.isLink -or $_.evidence.trackedCount -ne 0 -or ($_.evidence.hoursSinceWrite -lt 168 -and ($_.evidence.claimLive -or ($_.evidence.worktreeVerdict -ne 'safe' -and -not $_.evidence.issueClosed -and ($_.evidence.issueNumber -or $_.evidence.hoursSinceWrite -lt 24)))) -or ($_.evidence.locked -and $_.evidence.lockPidAlive -ne $false) -or @($_.evidence.usedBy).Count -or @($_.evidence.liveSessions).Count }).Count -eq 0) "the $($safe.Count) safe target/ items all carry the evidence the schema requires"
    $tally = $plan.Totals.byKind.'worktree-target'
    Check ($tally.safeCount -eq $safe.Count -and $tally.safeBytes -eq [int64](($safe | ForEach-Object { $_.sizeBytes } | Measure-Object -Sum).Sum)) "  ...and the plan totals them apart: $($tally.safeCount) items, $($tally.safeBytes) bytes"
}
