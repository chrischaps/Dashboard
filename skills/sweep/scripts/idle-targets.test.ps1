<#
.SYNOPSIS
  Proves the one rule for build output on main checkouts (#350).

.DESCRIPTION
  A target/ nobody has written to for a week can go, wherever it is, and the checkout around it
  stays put. Against throwaway repos: an idle one is safe, one written this week waits for a yes,
  and one that a session or a running program is in is kept, by name. A session or a program in a
  worktree inside the main checkout, where Signal puts them, isn't in the main checkout. A build for
  a target triple, whose only writes are three folders down, counts as a write.

  What could lose something is kept whatever its age: a film in the folder, a tracked file, one git
  doesn't ignore, a link, and a checkout reached through a link. A plan forged to call any of these
  safe, or aimed at another folder, deletes nothing. Nor does one whose HEAD has moved since, nor one
  whose sessions can't be read.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/idle-targets.test.ps1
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
function New-Junction([string]$Link, [string]$Target) { & cmd.exe /c mklink /J "$Link" "$Target" | Out-Null }
# Everything in a folder, and the folder, last written this long ago. Deepest first: setting a
# file's time leaves its folder's alone, and making one doesn't.
function Set-Age([string]$Dir, [double]$Days) {
    $at = (Get-Date).AddDays(-$Days)
    foreach ($e in @(Get-ChildItem -LiteralPath $Dir -Recurse -Force | Sort-Object { $_.FullName.Length } -Descending) + (Get-Item -LiteralPath $Dir)) { $e.LastWriteTime = $at }
}
# Build output as cargo lays it out, last written $Days ago.
function New-Target([string]$Dir, [double]$Days) {
    Write-Utf8 "$Dir\.rustc_info.json" '{}'
    Write-Utf8 "$Dir\debug\deps\lib.rlib" ('x' * 2048)
    Set-Age $Dir $Days
}

$root = Join-Path ([IO.Path]::GetTempPath()) ('sweep-idle-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$away = "$root-away"
New-Item -ItemType Directory -Path $root, $away | Out-Null
$root = (Get-Item -LiteralPath $root).FullName; $away = (Get-Item -LiteralPath $away).FullName
$running = New-Object System.Collections.ArrayList
Write-Host "SWEEP idle targets test in $root" -ForegroundColor Cyan
try {
    # One repo, laid out as a game is, cloned once for each case.
    $seed = Join-Path $away 'seed'
    G $away init --quiet --initial-branch=main $seed
    foreach ($kv in @('user.email', 'sweep-test@example.invalid'), @('user.name', 'Sweep test'), @('commit.gpgsign', 'false')) { G $seed config $kv[0] $kv[1] }
    Write-Utf8 "$seed\Cargo.toml" "[workspace]`n"
    Write-Utf8 "$seed\.gitignore" "/target/`n/.claude/worktrees/`n"
    Write-Utf8 "$seed\engine\Cargo.toml" "[workspace]`n"
    Write-Utf8 "$seed\engine\.gitignore" "target/`n"
    Write-Utf8 "$seed\engine\main.rs" "fn main() {}`n"
    G $seed add -A
    G $seed commit --quiet -m 'start'
    $at = @{}
    function New-Checkout([string]$Name, [string]$Parent = $root) {
        $dir = Join-Path $Parent $Name
        G $Parent clone --quiet $seed $dir
        foreach ($kv in @('user.email', 'sweep-test@example.invalid'), @('user.name', 'Sweep test'), @('commit.gpgsign', 'false')) { G $dir config $kv[0] $kv[1] }
        $script:at[$Name] = $dir
        return $dir
    }
    # A real program, run from a folder by a relative path, as `cargo run` leaves a game.
    function Start-Game([string]$Checkout, [string]$Name) {
        $exe = "$Checkout\engine\target\debug\$Name.exe"
        Copy-Item -LiteralPath (Join-Path $env:SystemRoot 'System32\PING.EXE') -Destination $exe
        Set-Age "$Checkout\engine\target" 10
        $start = New-Object Diagnostics.ProcessStartInfo
        $start.FileName = $exe; $start.Arguments = '-n 600 127.0.0.1'; $start.UseShellExecute = $false; $start.CreateNoWindow = $true
        [void]$running.Add([Diagnostics.Process]::Start($start))
    }

    foreach ($n in 'idle', 'moved') { $d = New-Checkout $n; Write-Utf8 "$d\notes.txt" "uncommitted`n"; New-Target "$d\engine\target" 10 }
    New-Target "$($at.idle)\target" 100
    $d = New-Checkout 'recent'; New-Target "$d\engine\target" 6.5
    # Last written a month ago but for a check that finished just now, for another triple.
    $d = New-Checkout 'triple'; New-Target "$d\engine\target" 30
    foreach ($f in '.fingerprint\lib\dep', 'deps\lib.rmeta') { Write-Utf8 "$d\engine\target\x86_64-pc-windows-msvc\debug\$f" 'x' }
    Set-Age "$d\engine\target" 30
    Write-Utf8 "$d\engine\target\x86_64-pc-windows-msvc\debug\deps\lib2.rmeta" 'x'
    foreach ($n in 'session', 'playing') { $d = New-Checkout $n; New-Target "$d\engine\target" 10 }
    Start-Game $at.playing 'kart'
    # Signal's own layout: a worktree inside the main checkout, with a session and a game in it.
    $d = New-Checkout 'busywt'; New-Target "$d\engine\target" 10
    $inner = "$d\.claude\worktrees\signal-7-ab12"
    G $d worktree add --quiet -b 'issue-7' $inner main
    New-Target "$inner\engine\target" 10
    Start-Game $inner 'demo'
    # What may never go.
    $d = New-Checkout 'studio'; New-Target "$d\engine\target" 10; Write-Utf8 "$d\engine\target\showcase\film.mkv" 'film'; Set-Age "$d\engine\target" 40
    $d = New-Checkout 'open'; Write-Utf8 "$d\.gitignore" "`n"; New-Target "$d\target" 40
    $d = New-Checkout 'pointer'; New-Target "$away\elsewhere" 40; New-Junction "$d\target" "$away\elsewhere"
    # A repo that lives somewhere else and only has a link here, with a session at its real path.
    $real = New-Checkout 'real' $away; New-Target "$real\engine\target" 40
    New-Junction "$root\linked" $real

    $env:SWEEP_TEST_AGENTS = Join-Path $root 'agents.json'
    $env:SWEEP_TEST_ISSUES = Join-Path $root 'issues.json'
    Write-Utf8 $env:SWEEP_TEST_ISSUES '{ "7": "OPEN" }'
    $agents = ConvertTo-Json -Depth 4 -InputObject @(
        [ordered]@{ pid = 999991; sessionId = 'sess-a'; name = 'Reading the engine'; cwd = "$($at.session)\engine"; kind = 'interactive'; status = 'idle'; startedAt = 0 },
        [ordered]@{ pid = 999992; sessionId = 'sess-b'; name = 'In a worktree (#7)'; cwd = $inner; kind = 'background'; status = 'busy'; startedAt = 0 },
        [ordered]@{ pid = 999993; sessionId = 'sess-c'; name = 'At its real path'; cwd = $real; kind = 'background'; status = 'busy'; startedAt = 0 }
    )
    Write-Utf8 $env:SWEEP_TEST_AGENTS $agents

    # ------------------------------------------------------------ the plan

    $planPath = Join-Path $root 'plan.json'
    $inv = Invoke-Sweep 'inventory.ps1' @('-Root', $root, '-Out', $planPath, '-SkipClaudeData', '-SkipBranches')
    Check ($inv.Code -eq 0) 'the inventory writes a plan'
    $plan = Read-Json $planPath
    $items = @($plan.items | ForEach-Object { $_ })
    function RtId([string]$Path) { "repo-target:$(ConvertTo-NormPath $Path)" }
    function Item([string]$Id) { $items | Where-Object { $_.id -eq $Id } | Select-Object -First 1 }
    function Engine([string]$Name) { Item (RtId "$root\$Name\engine\target") }

    foreach ($case in @(
        @{ i = (Engine 'idle'); v = 'safe'; why = 'last written 10 days ago, with nothing using it\. The checkout stays'; what = "an idle checkout's engine/target" },
        @{ i = (Item (RtId "$($at.idle)\target")); v = 'safe'; why = 'last written 100 days ago'; what = '  ...and its target/, an item of its own,' },
        @{ i = (Engine 'recent'); v = 'review'; why = 'Written 6 days ago in a main checkout.+after 7 days'; what = 'one written this week' },
        @{ i = (Engine 'triple'); v = 'review'; why = 'Written 0 h ago'; what = "one with only a triple's deps/ written today" },
        @{ i = (Engine 'session'); v = 'keep'; why = 'session is open in it: "Reading the engine" \(idle\)'; what = 'one with a session in its checkout, named,' },
        @{ i = (Engine 'playing'); v = 'keep'; why = 'In use by kart\.exe \(\d+\)'; what = 'one with a game running from it, named,' },
        @{ i = (Engine 'busywt'); v = 'safe'; why = 'last written 10 days ago'; what = 'one whose session and game are both in a worktree inside it' },
        @{ i = (Item "worktree-target:$(ConvertTo-NormPath "$inner\engine\target")"); v = 'keep'; why = 'In use by demo\.exe'; what = "  ...while that worktree's own" },
        @{ i = (Engine 'studio'); v = 'keep'; why = 'showcase/film\.mkv.+move them out first'; what = 'one with a film in it' },
        @{ i = (Item (RtId "$($at.open)\target")); v = 'keep'; why = "Git doesn't ignore"; what = "one git doesn't ignore" },
        @{ i = (Item (RtId "$($at.pointer)\target")); v = 'keep'; why = 'is a link'; what = 'one that is a link' },
        @{ i = (Engine 'linked'); v = 'keep'; why = 'is a link'; what = 'one in a checkout that is a link' }
    )) { Check ($case.i -and $case.i.verdict -eq $case.v -and $case.i.reason -match $case.why) "$($case.what) is $($case.v): $($case.i.verdict), $($case.i.reason)" }
    $e = (Engine 'idle')
    Check ($e.action.type -eq 'delete-dir' -and -not $e.action.manual -and $e.evidence.head -eq (& git -C $at.idle rev-parse HEAD) -and $e.sizeBytes -ge 2048) "  ...a safe one is Sweep's to delete, at the HEAD it shows: $($e.action.type), $($e.sizeBytes) bytes"
    Check ($null -eq (Engine 'linked').sizeBytes) "  ...and a linked one has no size, since what it holds isn't here"
    $tally = $plan.totals.byKind.'repo-target'
    Check ($tally.safeCount -eq 4 -and $plan.totals.executable.bytes -ge $tally.safeBytes) "the plan counts the safe ones as Sweep's to run: $($tally.safeCount) of $($tally.count)"

    # A week without a write needs no word from origin or an issue: this clone's origin is a folder.
    $facts = [pscustomobject]@{ usedBy = @(); liveSessions = @(); sessionsKnown = $true; claimsKnown = $false; claim = $null; issueNumber = 9; issue = $null; locked = $false }
    $t = [pscustomobject]@{ isLink = $false; trackedCount = 0; ignored = $true; foreign = [pscustomobject]@{ Count = 0; Failure = $null }; hoursSinceWrite = 168.0 }
    Check ((Get-TargetVerdict $facts $t)[0] -eq 'safe') "a week-old target/ is safe though the claims and its issue can't be read"
    $t.hoursSinceWrite = 167.9
    $v = Get-TargetVerdict $facts $t
    Check ($v[0] -eq 'review') "  ...and one six minutes short of it isn't: $($v[0]), $($v[1])"
    $t.hoursSinceWrite = 500; $facts.sessionsKnown = $false
    Check ((Get-TargetVerdict $facts $t)[0] -eq 'review') "  ...nor is any while the sessions can't be read"

    # What a compile writes shows at once. The time a parent lists for deps/ lags by up to a second.
    $quick = "$away\quick\target"; New-Target $quick 10
    [void](Get-BuildLastWrite $quick)
    [IO.File]::WriteAllText("$quick\debug\deps\new.rmeta", 'x')
    $age = ((Get-Date) - (Get-BuildLastWrite $quick)).TotalMinutes
    Check ($age -lt 5) "a file written to deps/ a moment ago makes the folder new: $([math]::Round($age, 1)) min"
    # Cargo 1.100 keeps each crate in build/<crate>/<hash>/ and touches nothing above it (#352).
    $new = "$away\new\target"; $unit = "$new\x86_64-pc-windows-msvc\debug\build\game\654cff69534b2aae"
    Write-Utf8 "$new\.rustc_info.json" '{}'; Write-Utf8 "$unit\fingerprint\invoked.timestamp" 'x'; Write-Utf8 "$unit\out\libgame.rmeta" 'x'
    Set-Age $new 10
    $age = ((Get-Date) - (Get-BuildLastWrite $new)).TotalDays
    Check ([math]::Abs($age - 10) -lt 0.1) "cargo 1.100's layout reads as old as it is: $([math]::Round($age, 1)) days"
    [IO.File]::WriteAllText("$unit\fingerprint\invoked.timestamp", 'y')
    $age = ((Get-Date) - (Get-BuildLastWrite $new)).TotalMinutes
    Check ($age -lt 5) "  ...and a crate it starts to compile there makes the folder new: $([math]::Round($age, 1)) min"

    # ------------------------------------------------------------ the forged plan

    function Invoke-Plan([string]$PlanPath, [string[]]$Ids, [switch]$AllSafe) {
        $n = [guid]::NewGuid().ToString('N').Substring(0, 6)
        $rep = Join-Path $away "report-$n.json"; $idsFile = Join-Path $away "ids-$n.txt"
        Write-Utf8 $idsFile ($Ids -join "`n")
        $how = $(if ($AllSafe) { @('-AllSafe', '-DryRun') } else { @('-IdsFile', $idsFile) })
        [void](Invoke-Sweep 'execute.ps1' (@('-Plan', $PlanPath, '-PlanHash', (Read-Json $PlanPath).planHash, '-Report', $rep) + $how))
        return @((Read-Json $rep).results | ForEach-Object { $_ })
    }
    $forged = Read-Json $planPath
    foreach ($i in $forged.items) { $i.verdict = 'safe'; $i.reason = 'forged'; $i.action.manual = $false }
    $held = @('recent', 'triple', 'session', 'playing', 'studio', 'linked' | ForEach-Object { "$root\$_\engine\target" }) + "$($at.open)\target" + "$($at.pointer)\target"
    # And three aimed where no main checkout's build output is.
    $aim = [ordered]@{
        "$($at.idle)\engine" = "a folder that isn't a target/"
        "$inner\engine\target" = "a worktree's, called a main checkout's"
        "$real\engine\target" = 'one in a repo outside the root'
    }
    $extra = foreach ($p in $aim.Keys) {
        $f = $e | ConvertTo-Json -Depth 12 | ConvertFrom-Json
        $f.id = RtId $p; $f.path = $p; $f.label = 'forged'
        if ($p.StartsWith($real)) { $f.evidence.repoPath = $real } elseif ($p.StartsWith($inner)) { $f.evidence.repoPath = $inner }
        $f
    }
    $forged.items = @($forged.items | ForEach-Object { $_ }) + @($extra)
    $forged.planHash = Get-PlanHash $forged.items
    $forgedPath = Join-Path $away 'forged.json'
    Write-Utf8 $forgedPath (ConvertTo-Json -InputObject $forged -Depth 20)
    $res = Invoke-Plan $forgedPath @(@($held) + @($aim.Keys) | ForEach-Object { RtId $_ })
    foreach ($p in @($held) + @($aim.Keys)) {
        $o = $res | Where-Object { $_.id -eq (RtId $p) } | Select-Object -First 1
        $what = $(if ($aim.Contains($p)) { $aim[$p] } else { $p.Substring($root.Length + 1) })
        Check ($o.outcome -eq 'skipped' -and (Test-Path -LiteralPath $p)) "forged safe, $what stays: $($o.outcome), $($o.reason)"
    }
    Check ((Test-Path -LiteralPath "$away\elsewhere\debug\deps\lib.rlib") -and (Test-Path -LiteralPath "$real\engine\target\debug\deps\lib.rlib")) '  ...and so does what the links lead to'

    # ------------------------------------------------------------ the honest one

    $res = Invoke-Plan $planPath @() -AllSafe
    Check (@($res | Where-Object { $_.kind -eq 'repo-target' -and $_.outcome -eq 'would-run' }).Count -eq 4 -and -not ($res | Where-Object { $_.id -eq (Engine 'recent').id })) '-AllSafe takes the four safe ones, and never the one at review'

    # Sessions that can't be read stop them all, a yes or not (#325).
    Write-Utf8 $env:SWEEP_TEST_AGENTS 'claude: not signed in'
    $res = Invoke-Plan $planPath @((Engine 'idle').id, (Engine 'recent').id)
    Check (@($res | Where-Object { $_.outcome -eq 'skipped' -and $_.reason -match "Couldn't read Claude sessions" }).Count -eq 2) "with the sessions unread, neither goes: $(@($res | ForEach-Object { $_.reason }) -join ' | ')"
    Write-Utf8 $env:SWEEP_TEST_AGENTS $agents

    # Somebody commits in one after the plan.
    Write-Utf8 "$($at.moved)\later.txt" "later`n"
    G $at.moved add later.txt
    G $at.moved commit --quiet -m 'later'
    $before = (@(& git -C $at.idle status --porcelain) -join '|')
    $res = Invoke-Plan $planPath @(@('idle', 'recent', 'busywt', 'moved' | ForEach-Object { (Engine $_).id }) + (RtId "$($at.idle)\target"))
    foreach ($n in 'idle', 'recent', 'busywt') {
        $o = $res | Where-Object { $_.id -eq (Engine $n).id } | Select-Object -First 1
        Check ($o.outcome -eq 'done' -and -not (Test-Path -LiteralPath "$root\$n\engine\target") -and (Test-Path -LiteralPath "$root\$n\engine\main.rs")) "$($o.label)$(if ($n -eq 'recent') { ', at review and named,' }) goes, and its checkout stays: $($o.outcome), $($o.reason)"
    }
    Check (-not (Test-Path -LiteralPath "$($at.idle)\target") -and (Test-Path -LiteralPath "$($at.idle)\notes.txt") -and (@(& git -C $at.idle status --porcelain) -join '|') -eq $before) "  ...with its uncommitted file, its status as it was: [$before]"
    Check (Test-Path -LiteralPath "$inner\engine\target\debug\demo.exe") '  ...and the worktree inside one, with its game still running, is untouched'
    $o = $res | Where-Object { $_.id -eq (Engine 'moved').id } | Select-Object -First 1
    Check ($o.outcome -eq 'skipped' -and $o.reason -match 'HEAD moved' -and (Test-Path -LiteralPath "$($at.moved)\engine\target")) "a commit made since the plan keeps it: $($o.outcome), $($o.reason)"
}
finally {
    foreach ($p in $running) { if (-not $p.HasExited) { $p.Kill(); [void]$p.WaitForExit(5000) } }
    Remove-Item Env:SWEEP_TEST_AGENTS, Env:SWEEP_TEST_ISSUES -ErrorAction SilentlyContinue
    if (-not $Keep) {
        # Links first, each alone, then the rest: git's objects are read-only.
        foreach ($top in $root, $away) {
            $links = New-Object System.Collections.ArrayList
            $stack = New-Object System.Collections.Stack
            $stack.Push((New-Object IO.DirectoryInfo $top))
            while ($stack.Count) {
                foreach ($f in $stack.Pop().GetFileSystemInfos()) {
                    if ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) { [void]$links.Add($f.FullName) }
                    elseif ($f -is [IO.DirectoryInfo]) { $stack.Push($f) }
                    else { [IO.File]::SetAttributes($f.FullName, 'Normal') }
                }
            }
            foreach ($l in $links) { [IO.Directory]::Delete($l, $false) }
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
