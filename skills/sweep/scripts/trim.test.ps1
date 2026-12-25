<#
.SYNOPSIS
  Proves Sweep trims incremental/ from recent build output, and nothing else in it (#352).

.DESCRIPTION
  Against throwaway repos. A target/ last written 3 days ago stays at review, and its incremental/
  folders, across profiles and target triples, are a safe item of their own whose bytes the target/'s
  size leaves out. One written today has them at keep. One idle for a week goes whole, and one that
  is kept (a session, a film) stays whole: neither has a trim.

  A trim deletes only those folders. The target/ still reads as written when it was, so its week isn't
  started over. A plan forged to trim a target/ being built, one a session is in, a worktree's as a
  main checkout's, or a folder that is no target/, deletes nothing. A build that starts as its turn
  comes keeps everything. Naming the target/ beside its trim takes both, counted once. A run to a
  free-space goal comes to trims only after every folder that can go whole.

  With cargo on the machine, a real workspace with a real dependency: after a trim an unchanged
  build compiles nothing, and a changed one compiles the workspace's crates and not the dependency.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/trim.test.ps1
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
    if ($code -ne 0) { Write-Host ($out -join "`n") -ForegroundColor DarkGray }
    return [pscustomobject]@{ Code = $code; Out = ($out -join "`n") }
}
function Write-Utf8([string]$Path, [string]$Text) {
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
    [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding $false))
}
function Read-Json([string]$Path) { [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json }
# Deepest first: setting a file's time leaves its folder's alone, and making one doesn't.
function Set-Age([string]$Dir, [double]$Days) {
    $at = (Get-Date).AddDays(-$Days)
    foreach ($e in @(Get-ChildItem -LiteralPath $Dir -Recurse -Force | Sort-Object { $_.FullName.Length } -Descending) + (Get-Item -LiteralPath $Dir)) { $e.LastWriteTime = $at }
}
# Build output as cargo lays it out, in three profiles: 3 x 2048 bytes built, 3 x 5000 incremental.
$profiles = 'debug', 'release', 'wasm32-unknown-unknown\debug'
function New-Target([string]$Dir, [double]$Days) {
    Write-Utf8 "$Dir\.rustc_info.json" '{}'
    foreach ($p in $profiles) {
        Write-Utf8 "$Dir\$p\.fingerprint\dep-1\invoked.timestamp" ''
        Write-Utf8 "$Dir\$p\deps\libdep.rlib" ('x' * 2048)
        Write-Utf8 "$Dir\$p\incremental\game-1abc\s-1\query-cache.bin" ('x' * 5000)
    }
    Set-Age $Dir $Days
}

$root = Join-Path ([IO.Path]::GetTempPath()) ('sweep-trim-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$away = "$root-away"
New-Item -ItemType Directory -Path $root, $away | Out-Null
$root = (Get-Item -LiteralPath $root).FullName; $away = (Get-Item -LiteralPath $away).FullName
Write-Host "SWEEP trim test in $root" -ForegroundColor Cyan
try {
    # ------------------------------------------------------------ the root

    $origin = "$away\origin.git"
    G $away init --quiet --bare --initial-branch=main $origin
    $repo = "$root\game"
    G $root clone --quiet $origin $repo
    foreach ($kv in @('user.email', 'sweep-test@example.invalid'), @('user.name', 'Sweep test'), @('commit.gpgsign', 'false')) { G $repo config $kv[0] $kv[1] }
    # A workspace of two crates, and a dependency from a registry kept in the repo, so cargo needs no network.
    Write-Utf8 "$repo\.gitignore" "target/`n"
    Write-Utf8 "$repo\Cargo.toml" "[workspace]`nmembers = ['app', 'rules']`nresolver = '2'`n"
    Write-Utf8 "$repo\app\Cargo.toml" "[package]`nname = 'app'`nversion = '0.1.0'`nedition = '2021'`n[dependencies]`nrules = { path = '../rules' }`ndep = '1.0.0'`n"
    Write-Utf8 "$repo\app\src\main.rs" "fn main() { println!(`"{}`", rules::one() + dep::two()); }`n"
    Write-Utf8 "$repo\rules\Cargo.toml" "[package]`nname = 'rules'`nversion = '0.1.0'`nedition = '2021'`n"
    Write-Utf8 "$repo\rules\src\lib.rs" "pub fn one() -> i32 { 1 }`n"
    Write-Utf8 "$repo\vendor\dep\Cargo.toml" "[package]`nname = 'dep'`nversion = '1.0.0'`nedition = '2021'`n"
    Write-Utf8 "$repo\vendor\dep\src\lib.rs" "pub fn two() -> i32 { 2 }`n"
    Write-Utf8 "$repo\vendor\dep\.cargo-checksum.json" '{"files":{}}'
    Write-Utf8 "$repo\.cargo\config.toml" "[source.crates-io]`nreplace-with = 'here'`n[source.here]`ndirectory = 'vendor'`n"
    G $repo add -A
    G $repo commit --quiet -m 'start'
    G $repo push --quiet origin main
    G $repo remote set-head origin main
    $dirs = [ordered]@{}
    foreach ($n in 7..12) { G $repo worktree add --quiet -b "issue-$n" "$root\game-$n" main; $dirs["wt$n"] = "$root\game-$n\target" }
    foreach ($n in 'recent', 'today', 'idle', 'session', 'studio', 'both', 'cargo') { G $root clone --quiet $origin "$root\$n"; $dirs[$n] = "$root\$n\target" }
    New-Target $dirs.wt7 3        # an open issue's: the ordinary case
    New-Target $dirs.wt8 4        # a build starts in it as its turn comes
    New-Target $dirs.wt9 0.5      # built today
    New-Target $dirs.wt10 5       # for the goal
    New-Target $dirs.wt11 3; G $repo worktree lock --reason 'mine' "$root\game-11"
    New-Target $dirs.wt12 0.2; Write-Utf8 "$root\game-12\notes.txt" 'work'   # a closed issue's: whole, and the newest
    New-Target $dirs.recent 3     # a main checkout's
    New-Target $dirs.today 0.1
    New-Target $dirs.idle 10
    New-Target $dirs.session 3
    New-Target $dirs.studio 3; Write-Utf8 "$($dirs.studio)\showcase\film.mkv" 'film'; Set-Age $dirs.studio 3
    New-Target $dirs.both 2
    Write-Utf8 "$away\precious\keep.txt" 'mine'
    # What only looks like cargo's isn't found: one with no .fingerprint or lock beside it, one deeper
    # in deps/, and a link of that name, which is never followed.
    $odd = "$away\odd\target"
    foreach ($f in 'debug\.fingerprint\x', 'debug\incremental\a', 'debug\deps\.fingerprint\x', 'debug\deps\incremental\a', 'songs\incremental\a', 'release\.fingerprint\x') { Write-Utf8 "$odd\$f" 'x' }
    & cmd.exe /c mklink /J "$odd\release\incremental" "$away\precious" | Out-Null
    $f = @(Get-IncrementalFolders $odd)
    Check (($f -join ', ') -eq 'debug/incremental') "only what cargo keeps beside its own .fingerprint is found, and no link: $($f -join ', ')"

    $cargo = Get-Command cargo -ErrorAction SilentlyContinue
    function Invoke-Cargo([string]$Do = 'build') {
        $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        Push-Location "$root\cargo"
        $was = $env:CARGO_TARGET_DIR, $env:CARGO_INCREMENTAL
        # Asked for by name: cargo keeps no incremental state where CI is set.
        $env:CARGO_TARGET_DIR = $null; $env:CARGO_INCREMENTAL = '1'
        try { $out = @(& cargo $Do --offline -v 2>&1 | ForEach-Object { "$_" }); $code = $LASTEXITCODE }
        finally { $env:CARGO_TARGET_DIR, $env:CARGO_INCREMENTAL = $was; Pop-Location; $ErrorActionPreference = $prev }
        $of = { param($word) (@($out | ForEach-Object { if ($_ -match "^\s*$word (\w+) v") { $Matches[1] } } | Sort-Object) -join ', ') }
        return [pscustomobject]@{ Code = $code; compiled = (& $of 'Compiling'); fresh = (& $of 'Fresh'); Out = ($out -join "`n") }
    }
    if ($cargo) {
        $b = Invoke-Cargo
        Check ($b.Code -eq 0 -and $b.compiled -eq 'app, dep, rules' -and @(Get-ChildItem "$($dirs.cargo)\debug\incremental" -Recurse -File).Count) "a real workspace builds: $($b.compiled)"
        if ($b.Code -ne 0) { Write-Host $b.Out -ForegroundColor DarkGray }
        # Only folders' and cargo's own times matter to Sweep; the sources' and outputs' are cargo's to compare.
        foreach ($e in @(Get-ChildItem -LiteralPath $dirs.cargo -Recurse -Force) + (Get-Item -LiteralPath $dirs.cargo) + @(Get-ChildItem -LiteralPath "$root\cargo" -Recurse -File -Force | Where-Object { $_.FullName -notmatch '\\(\.git|target)\\' })) { $e.LastWriteTime = $e.LastWriteTime.AddDays(-3) }
    }
    else { Write-Host '  --    no cargo here, so the real build is left out' -ForegroundColor Yellow }

    $env:SWEEP_TEST_AGENTS = "$away\agents.json"
    Write-Utf8 $env:SWEEP_TEST_AGENTS (ConvertTo-Json -InputObject @([ordered]@{ pid = 999991; sessionId = 'sess-a'; name = 'Playing'; cwd = "$root\session"; kind = 'background'; status = 'idle'; startedAt = 0 }))
    $env:SWEEP_TEST_ISSUES = "$away\issues.json"; Write-Utf8 $env:SWEEP_TEST_ISSUES '{ "7": "OPEN", "8": "OPEN", "9": "OPEN", "10": "OPEN", "11": "OPEN", "12": "CLOSED" }'

    # ------------------------------------------------------------ the plan

    $planPath = "$away\plan.json"
    $inv = Invoke-Sweep 'inventory.ps1' @('-Root', $root, '-Out', $planPath, '-SkipClaudeData', '-SkipBranches', '-SkipProjectCaches')
    Check ($inv.Code -eq 0) 'the inventory writes a plan'
    $plan = Read-Json $planPath
    $items = @($plan.items | ForEach-Object { $_ })
    function Whole([string]$N) { $items | Where-Object { $_.kind -in 'worktree-target', 'repo-target' -and (ConvertTo-NormPath $_.path) -eq (ConvertTo-NormPath $dirs[$N]) } }
    function TrimId([string]$N) { "target-trim:$(ConvertTo-NormPath $dirs[$N])" }
    function Trim([string]$N) { $items | Where-Object { $_.id -eq (TrimId $N) } }

    foreach ($n in 'wt7', 'recent') {
        $w = Whole $n; $t = Trim $n
        Check ($w.verdict -eq 'review' -and $w.reason -match '3 days ago' -and $t.verdict -eq 'safe' -and $t.reason -match 'last written 3 days ago') "a 3-day-old target/ ($($w.kind)) is at review, and its incremental/ is safe on its own: $($t.label), $($t.reason)"
        Check ((@($t.evidence.folders) -join ', ') -eq 'debug/incremental, release/incremental, wasm32-unknown-unknown/debug/incremental') "  ...across profiles and triples: $(@($t.evidence.folders) -join ', ')"
        Check ($t.sizeBytes -eq 15000 -and $w.sizeBytes -eq 6146 -and $w.evidence.trimBytes -eq 15000 -and $t.evidence.targetId -eq $w.id) "  ...with each byte counted once: $($w.sizeBytes) built, $($t.sizeBytes) incremental"
    }
    $wtItem = $items | Where-Object { $_.kind -eq 'worktree' -and $_.label -eq 'game-7' }
    Check ($wtItem.evidence.targetBytes -eq 21146) "  ...and the worktree's own size leaves out both: $($wtItem.evidence.targetBytes)"
    foreach ($n in 'wt9', 'today') { Check ((Whole $n).verdict -eq 'review' -and (Trim $n).verdict -eq 'keep' -and (Trim $n).reason -match 'h ago') "one written today keeps its incremental/: $((Trim $n).reason)" }
    foreach ($c in @('idle', 'safe'), @('wt12', 'safe'), @('session', 'keep'), @('studio', 'keep'), @('wt11', 'keep')) { Check ((Whole $c[0]).verdict -eq $c[1] -and -not (Trim $c[0]) -and $null -eq (Whole $c[0]).evidence.trimBytes) "$($c[0]), a target/ at $($c[1]), is one item with no trim" }
    if ($cargo) { Check ((Whole 'cargo').verdict -eq 'review' -and (Trim 'cargo').verdict -eq 'safe') "the real build, aged 3 days, is at review with a safe trim: $((Whole 'cargo').verdict), $((Whole 'cargo').reason) $((Trim 'cargo').reason) [$(@((Whole 'cargo').evidence.foreignSample) -join ', ')]" }
    $tally = $plan.totals.byKind.'target-trim'
    $sum = 0; foreach ($i in $items) { if ($i.kind -eq 'target-trim' -and $i.verdict -eq 'safe') { $sum += $i.sizeBytes } }
    Check ($tally.count -gt $tally.safeCount -and $tally.safeBytes -eq $sum) "the plan totals them apart: $($tally.safeCount) safe of $($tally.count)"

    function Invoke-Plan([string]$Path, [string[]]$Ids, [string[]]$More) {
        $n = [guid]::NewGuid().ToString('N').Substring(0, 6)
        $rep = "$away\report-$n.json"; $how = @($More | Where-Object { $_ })
        if ($Ids) { Write-Utf8 "$away\ids-$n.txt" ($Ids -join "`n"); $how += @('-IdsFile', "$away\ids-$n.txt") }
        [void](Invoke-Sweep 'execute.ps1' (@('-Plan', $Path, '-PlanHash', (Read-Json $Path).planHash, '-Report', $rep) + $how))
        return Read-Json $rep
    }
    function Outcome($Report, [string]$Id) { $Report.results | Where-Object { $_.id -eq $Id } | Select-Object -First 1 }
    function Has-Incremental([string]$N) { return @($profiles | Where-Object { Test-Path -LiteralPath "$($dirs[$N])\$_\incremental\game-1abc\s-1\query-cache.bin" }).Count }
    function Has-Built([string]$N) { return @($profiles | Where-Object { Test-Path -LiteralPath "$($dirs[$N])\$_\deps\libdep.rlib" }).Count }

    # ------------------------------------------------------------ a dry run, then the forged plan

    $r = Invoke-Plan $planPath @() @('-AllSafe', '-DryRun')
    $o = Outcome $r (TrimId 'wt7')
    Check ($o.outcome -eq 'would-run' -and $o.reason -match '^delete debug/incremental, release/incremental, .+ in ' -and (Has-Incremental 'wt7') -eq 3) "a dry run names the folders and deletes nothing: $($o.reason)"

    $forged = Read-Json $planPath
    $like = Trim 'recent'
    $extra = foreach ($c in @(
            @{ path = $dirs.session; repo = "$root\session" },
            @{ path = $dirs.studio; repo = "$root\studio" },
            @{ path = $dirs.wt11; repo = $repo; wt = "$root\game-11" },
            @{ path = $dirs.wt10; repo = $repo },
            @{ path = "$($dirs.recent)\debug"; repo = "$root\recent" },
            @{ path = "$away\precious"; repo = "$root\recent" }
        )) {
        $f = $like | ConvertTo-Json -Depth 12 | ConvertFrom-Json
        $f.id = "target-trim:$(ConvertTo-NormPath $c.path)"; $f.path = $c.path; $f.evidence.repoPath = $c.repo; $f.evidence.worktreePath = $c.wt
        $f
    }
    # wt10's own honest trim is in the plan too: the forged one, which calls it a main checkout's, stands in for it.
    $forged.items = @($forged.items | Where-Object { $_.id -ne (TrimId 'wt10') }) + @($extra)
    foreach ($i in $forged.items) { $i.verdict = 'safe'; $i.reason = 'forged' }
    $forged.planHash = Get-PlanHash $forged.items
    $forgedPath = "$away\forged.json"
    Write-Utf8 $forgedPath (ConvertTo-Json -InputObject $forged -Depth 20)
    $r = Invoke-Plan $forgedPath (@($extra | ForEach-Object { $_.id }) + (TrimId 'wt9') + (TrimId 'today'))
    foreach ($c in @(
            @{ id = (TrimId 'wt9'); why = 'Now keep: Its target/ was written 12 h ago'; what = "a worktree's built today" },
            @{ id = (TrimId 'today'); why = 'Now keep: Its target/ was written 2 h ago'; what = "a main checkout's built today" },
            @{ id = (TrimId 'session'); why = 'session is open in it'; what = 'one with a session in it' },
            @{ id = (TrimId 'studio'); why = "cargo didn't make"; what = 'one with a film in it' },
            @{ id = (TrimId 'wt11'); why = 'locked: mine'; what = 'one in a locked worktree' },
            @{ id = (TrimId 'wt10'); why = 'refusing'; what = "a worktree's, called a main checkout's" },
            @{ id = $extra[4].id; why = 'Not a target/ folder'; what = "a profile's folder" },
            @{ id = $extra[5].id; why = 'Not a target/ folder'; what = 'a folder somewhere else' }
        )) { $o = Outcome $r $c.id; Check ($o.outcome -eq 'skipped' -and $o.reason -match $c.why) "forged safe, $($c.what) is not trimmed: $($o.reason)" }
    Check (@('wt9', 'today', 'session', 'studio', 'wt11', 'wt10', 'recent' | Where-Object { (Has-Incremental $_) -ne 3 }).Count -eq 0) '  ...and every one still has its incremental/'

    # ------------------------------------------------------------ the honest one

    $env:SWEEP_TEST_BEFORE_FOLDER = "$away\build.ps1"
    Write-Utf8 $env:SWEEP_TEST_BEFORE_FOLDER ('param($dir) if ($dir -like ''*game-8*'') { [IO.File]::WriteAllText("$dir\debug\deps\new.rmeta", ''x'') }' + "`n")
    $before = @{}; foreach ($n in 'wt7', 'recent') { $before[$n] = Get-BuildLastWrite $dirs[$n] }
    $ids = @('wt7', 'wt8', 'recent' | ForEach-Object { TrimId $_ }) + (Whole 'both').id + (TrimId 'both')
    if ($cargo) { $ids += TrimId 'cargo' }
    $r = Invoke-Plan $planPath $ids
    Remove-Item Env:SWEEP_TEST_BEFORE_FOLDER
    foreach ($n in 'wt7', 'recent') {
        $o = Outcome $r (TrimId $n)
        Check ($o.outcome -eq 'done' -and (Has-Incremental $n) -eq 0 -and (Has-Built $n) -eq 3 -and -not (Test-Path -LiteralPath "$($dirs[$n])\debug\incremental")) "a trim takes incremental/ from every profile, and leaves what is built: $($o.reason)"
        Check ((Get-BuildLastWrite $dirs[$n]) -eq $before[$n]) "  ...and the target/ still reads as last written $($before[$n].ToString('yyyy-MM-dd HH:mm')), so its week goes on"
    }
    $o = Outcome $r (TrimId 'wt8')
    Check ($o.outcome -eq 'skipped' -and $o.reason -match '0 h ago' -and (Has-Incremental 'wt8') -eq 3) "a build that starts as its turn comes keeps all of it: $($o.reason)"
    $o = Outcome $r (Whole 'both').id
    Check ($o.outcome -eq 'done' -and $o.sizeBytes -eq 21146 -and -not (Outcome $r (TrimId 'both')) -and -not (Test-Path -LiteralPath $dirs.both)) "a target/ named beside its trim goes whole, as one result of $($o.sizeBytes) bytes"

    if ($cargo) {
        Check ((Outcome $r (TrimId 'cargo')).outcome -eq 'done' -and -not (Test-Path "$($dirs.cargo)\debug\incremental")) "the real one is trimmed: $((Trim 'cargo').sizeBytes) bytes"
        $b = Invoke-Cargo
        Check ($b.Code -eq 0 -and -not $b.compiled -and $b.fresh -eq 'app, dep, rules') "  ...and cargo build, with nothing changed, compiles nothing: fresh $($b.fresh)"
        Write-Utf8 "$root\cargo\rules\src\lib.rs" "pub fn one() -> i32 { 3 }`n"
        $b = Invoke-Cargo
        Check ($b.Code -eq 0 -and $b.compiled -eq 'app, rules' -and $b.fresh -eq 'dep') "  ...and with a crate changed, compiles the workspace's and no dependency: compiled $($b.compiled); fresh $($b.fresh)"
        # Where a compile writes changed in cargo 1.100, and a trim relies on seeing one.
        [void](Invoke-Cargo 'check')
        Set-Age $dirs.cargo 3
        Write-Utf8 "$root\cargo\rules\src\lib.rs" "pub fn one() -> i32 { 4 }`n"
        $b = Invoke-Cargo 'check'
        $age = ((Get-Date) - (Get-BuildLastWrite $dirs.cargo)).TotalMinutes
        Check ($b.Code -eq 0 -and $age -lt 5) "a cargo check that just ended shows as a write, with $(& cargo --version): $([math]::Round($age, 1)) min ago"
    }

    # ------------------------------------------------------------ to a goal: whole folders first

    # 50 GB free, 20 more for each target/ that goes whole, and 5 for wt10's trim. wt12's was built today
    # and wt10's 5 days ago, and still wt12's goes first.
    $env:SWEEP_TEST_FREE = "$away\free.ps1"
    Write-Utf8 $env:SWEEP_TEST_FREE "`$f = 50GB; foreach (`$d in '$($dirs.idle)', '$($dirs.wt12)') { if (-not (Test-Path -LiteralPath `$d)) { `$f += 20GB } }; if (-not (Test-Path -LiteralPath '$($dirs.wt10)\debug\incremental')) { `$f += 5GB }; [int64]`$f`n"
    $r = Invoke-Plan $planPath @() @('-UntilFreeGb', '85')
    $done = @($r.results | Where-Object { $_.outcome -eq 'done' } | ForEach-Object { $_.id })
    Check ($r.goal.reached -and ($done -join '|') -eq (@((Whole 'idle').id, (Whole 'wt12').id) -join '|') -and (Has-Incremental 'wt10') -eq 3 -and $r.goal.leftCount -ge 1) "a goal the whole folders meet takes no trim, though one is older: $($r.goal.leftCount) left alone"
    $r = Invoke-Plan $planPath @() @('-UntilFreeGb', '95')
    $o = Outcome $r (TrimId 'wt10')
    Check ($r.goal.reached -and $o.outcome -eq 'done' -and $o.reason -match 'incremental/' -and (Has-Incremental 'wt10') -eq 0 -and (Has-Built 'wt10') -eq 3) "one they don't meet goes on to the trims, oldest first: $($o.reason)"
}
finally {
    Remove-Item Env:SWEEP_TEST_AGENTS, Env:SWEEP_TEST_ISSUES, Env:SWEEP_TEST_FREE, Env:SWEEP_TEST_BEFORE_FOLDER -ErrorAction SilentlyContinue
    if (-not $Keep) {
        $link = "$away\odd\target\release\incremental"
        if (Test-Path -LiteralPath $link) { [IO.Directory]::Delete($link, $false) }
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
