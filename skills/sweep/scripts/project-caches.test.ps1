<#
.SYNOPSIS
  Proves a cold Unity Library or node_modules is offered, never taken unasked (#353).

.DESCRIPTION
  Under a temp root it makes Unity projects and node projects, last written 90 days ago.

  Listed, always at review: a Library beside Assets and ProjectSettings, with the editor version
  in the reason, also some folders down, in a folder with a space and an &, and with the
  UnityLockfile a crash left behind; and a git-ignored node_modules beside a package.json and a
  lockfile, with the command that installs it again, and with pnpm's hard links told of.

  Not listed: one written this month, a Library without Unity's own databases, or without the
  folders beside it, or that git tracks; a node_modules with no lockfile, no package.json, that
  git tracks or doesn't ignore, or in no repo; and one in a worktree that is safe to remove,
  which goes with it. One in a worktree that stays is listed, its bytes counted once.

  Kept: a project whose lock file is held, as an open editor holds it, one a process names, and
  one with a Claude session in its repo.

  The executor: -AllSafe takes none of them, nor does a plan forged to call them safe. Named,
  they go, and nothing beside them, nor what a junction in one points at. Named, but opened,
  written, or with the sessions unreadable since the plan, they stay. So does one written as its
  turn to go comes, though its parent still lists the old time (#360). A path forged to name a
  folder that isn't one, sits outside the root, or is reached through a link is refused.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/project-caches.test.ps1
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
# The two levels Get-LastWrite reads, then the folder.
function Set-Old([string]$Dir, [int]$Days = 90) {
    $when = (Get-Date).AddDays(-$Days)
    $link = [IO.FileAttributes]::ReparsePoint
    foreach ($e in (New-Object IO.DirectoryInfo $Dir).GetFileSystemInfos()) {
        if ($e.Attributes -band $link) { continue }
        if ($e -is [IO.DirectoryInfo]) { foreach ($ee in $e.GetFileSystemInfos()) { if (-not ($ee.Attributes -band $link)) { $ee.LastWriteTime = $when } } }
        $e.LastWriteTime = $when
    }
    [IO.Directory]::SetLastWriteTime($Dir, $when)
}
function CacheId([string]$Path) { "project-cache:$(ConvertTo-NormPath $Path)" }
function Of($List, [string]$Path) { $List | Where-Object { $_.id -eq (CacheId $Path) } | Select-Object -First 1 }

$root = Join-Path ([IO.Path]::GetTempPath()) ('sweep-projects-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$away = "$root-away"
New-Item -ItemType Directory -Path $root | Out-Null
Write-Host "SWEEP project caches test in $root" -ForegroundColor Cyan
$held = $null; $busy = $null

# A Unity project as an editor leaves it. Returns its Library.
function New-Unity([string]$Name, [int]$Days = 90) {
    $p = Join-Path $root $Name
    Write-Utf8 "$p\Assets\Scenes\Main.unity" "a scene somebody made`n"
    Write-Utf8 "$p\ProjectSettings\ProjectVersion.txt" "m_EditorVersion: 6000.2.14f1`nm_EditorVersionWithRevision: 6000.2.14f1 (43d04cd1df69)`n"
    Write-Utf8 "$p\Library\ArtifactDB" 'x'
    Write-Utf8 "$p\Library\PackageCache\com.unity.x\package.json" '{}'
    Set-Old "$p\Library" $Days
    return "$p\Library"
}
function New-Repo([string]$Name, [string]$Ignore = "node_modules/`n") {
    $r = Join-Path $root $Name
    G $root init --quiet --initial-branch=main $r
    G $r config user.email 'sweep-test@example.invalid'
    G $r config user.name 'Sweep test'
    G $r config commit.gpgsign false
    Write-Utf8 "$r\.gitignore" $Ignore
    return $r
}
# A node project in a folder that exists or not. Returns its node_modules.
function New-Node([string]$Dir, [string]$Lock = 'package-lock.json', [int]$Days = 90) {
    Write-Utf8 "$Dir\package.json" '{}'
    if ($Lock) { Write-Utf8 "$Dir\$Lock" '{}' }
    Write-Utf8 "$Dir\node_modules\left-pad\index.js" ('x' * 5000)
    Set-Old "$Dir\node_modules" $Days
    return "$Dir\node_modules"
}

try {
    $env:SWEEP_TEST_AGENTS = "$away\agents.json"
    $env:SWEEP_TEST_ISSUES = "$away\issues.json"
    Write-Utf8 $env:SWEEP_TEST_ISSUES '{ "7": "CLOSED" }'

    # ------------------------------------------------------------ Unity projects

    $game = New-Unity 'game'
    # A crash leaves the lock file, and nobody holds it.
    Write-Utf8 "$root\game\Temp\UnityLockfile" ''
    $deep = New-Unity 'clients\acme\r&d game'
    $late = New-Unity 'game-late'
    $opened = New-Unity 'game-opened'
    $written = New-Unity 'game-written'
    $importing = New-Unity 'game-importing'
    $restored = New-Unity 'game-restored'
    $open = New-Unity 'game-open'
    Write-Utf8 "$root\game-open\Temp\UnityLockfile" ''
    $held = [IO.File]::Open("$root\game-open\Temp\UnityLockfile", 'Open', 'ReadWrite', 'None')

    $fresh = New-Unity 'game-fresh' 40
    $noDb = New-Unity 'game-nodb'
    [IO.File]::Delete("$noDb\ArtifactDB"); Set-Old $noDb
    $books = Join-Path $root 'books\Library'
    Write-Utf8 "$books\ArtifactDB" "a list of artifacts`n"; Set-Old $books
    [void](New-Repo 'game-tracked' "Temp/`n")
    $trackedLib = New-Unity 'game-tracked'
    G "$root\game-tracked" add -A
    G "$root\game-tracked" commit --quiet -m 'the Library too'

    # ------------------------------------------------------------ node projects

    $r = New-Repo 'app'
    $app = New-Node $r 'pnpm-lock.yaml'
    # pnpm's layout, and a junction out of it.
    Write-Utf8 "$app\.pnpm\a@1\node_modules\a\index.js" 'x'
    Write-Utf8 "$app\.modules.yaml" 'x'
    $outside = "$away\linked-package"
    Write-Utf8 "$outside\precious.txt" "somebody's own package`n"
    # Below the two levels Get-LastWrite reads: a new link there is a write, as it should be.
    [void][IO.Directory]::CreateDirectory("$app\.pnpm\node_modules")
    [void](New-Item -ItemType Junction -Path "$app\.pnpm\node_modules\a" -Target "$app\.pnpm\a@1\node_modules\a")
    [void](New-Item -ItemType Junction -Path "$app\.pnpm\a@1\node_modules\mine" -Target $outside)
    Set-Old $app
    $web = New-Node "$root\app\web"
    G $r add -A
    G $r commit --quiet -m 'an app'

    $installing = New-Node (New-Repo 'app-installing')
    [void][IO.Directory]::CreateDirectory("$installing\left-pad\lib"); Set-Old $installing

    $noLock = New-Node (New-Repo 'app-nolock') $null
    $noPackage = New-Node (New-Repo 'app-nopackage')
    [IO.File]::Delete("$root\app-nopackage\package.json")
    $notIgnored = New-Node (New-Repo 'app-notignored' "dist/`n")
    $trackedNode = New-Node (New-Repo 'app-tracked')
    G "$root\app-tracked" add -f -A
    G "$root\app-tracked" commit --quiet -m 'node_modules too'
    $noRepo = New-Node "$root\app-norepo"
    $recent = New-Node (New-Repo 'app-recent') 'package-lock.json' 59

    # A session at the root of a repo works on the frontend/ below it.
    [void](New-Repo 'app-session')
    $inSession = New-Node "$root\app-session\frontend"
    $inProcess = New-Node (New-Repo 'app-process')
    $busy = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-Command', "`"Start-Sleep -Seconds 600 # $root\app-process\server.js`"") -WindowStyle Hidden -PassThru
    $sessions = ConvertTo-Json -Compress -InputObject @([ordered]@{ pid = 999991; id = 'a1a1a1a1'; sessionId = 'a1a1a1a1-0000-4000-8000-000000000001'; name = 'Frontend work'; cwd = "$root\app-session"; kind = 'interactive'; status = 'idle'; startedAt = 0 })
    Write-Utf8 $env:SWEEP_TEST_AGENTS $sessions

    # ------------------------------------------------------------ in worktrees

    # One on a closed issue, clean and merged, which goes whole; and one with work in it.
    G $root clone --quiet --bare $r "$away\origin.git"
    G $r remote add origin "$away\origin.git"
    G $r fetch --quiet origin
    G $r remote set-head origin main
    G $r worktree add --quiet -b issue-7 "$root\app-7"
    G $r worktree add --quiet -b issue-8 "$root\app-8"
    $inSafe = New-Node "$root\app-7" 'pnpm-lock.yaml'
    G "$root\app-7" checkout --quiet -- .
    $inKept = New-Node "$root\app-8" 'pnpm-lock.yaml'
    Write-Utf8 "$root\app-8\draft.txt" 'not committed'

    # ------------------------------------------------------------ the last write

    # What is written shows at once. The time a parent lists for a folder lags by a second or more.
    $quick = New-Node "$away\quick"
    [void][IO.Directory]::CreateDirectory("$quick\left-pad\lib"); Set-Old $quick
    $age = ((Get-Date) - (Get-LastWrite $quick)).TotalDays
    Check ([math]::Abs($age - 90) -lt 0.1) "a cache nobody touched reads as old as it is: $([math]::Round($age, 1)) days"
    [IO.File]::WriteAllText("$quick\left-pad\lib\new.js", 'x')
    $age = ((Get-Date) - (Get-LastWrite $quick)).TotalMinutes
    Check ([math]::Abs($age) -lt 5) "  ...and a file made two folders down a moment ago makes it new: $([math]::Round($age, 1)) min"

    # ------------------------------------------------------------ the inventory

    $planPath = "$away\plan.json"
    $noneAt = "$away\plan-none.json"
    $r1 = Invoke-Sweep 'inventory.ps1' @('-Root', $root, '-Out', $planPath, '-SkipClaudeData', '-SkipBranches')
    $r2 = Invoke-Sweep 'inventory.ps1' @('-Root', $root, '-Out', $noneAt, '-SkipClaudeData', '-SkipBranches', '-SkipProjectCaches')
    Check ($r1.Code -eq 0 -and $r2.Code -eq 0) 'the inventory writes both plans'
    $plan = Read-Json $planPath
    $all = @($plan.items | ForEach-Object { $_ })
    $caches = @($all | Where-Object { $_.kind -eq 'project-cache' })

    foreach ($c in @(
            @{ path = $game; what = 'a Unity Library, its lock file left by a crash' }, @{ path = $deep; what = 'one three folders down, under a name with & in it' },
            @{ path = $app; what = "pnpm's node_modules" }, @{ path = $web; what = "npm's node_modules in a folder of a repo" }, @{ path = $inKept; what = 'one in a worktree that stays' }
        )) {
        $i = Of $caches $c.path
        Check ($i.verdict -eq 'review' -and $i.sizeBytes -gt 0 -and $i.evidence.lastWriteAt -and [math]::Round($i.evidence.hoursSinceWrite / 24) -eq 90) "$($c.what) is offered for review, with its size and last write: $($i.label), $($i.verdict)"
    }
    Check ((Of $caches $deep).label -eq 'clients/acme/r&d game/Library') "  ...named by its place under the root"
    Check ((Of $caches $game).reason -match 'Unity 6000\.2\.14f1 makes them again.*reimport') "  ...and says a reimport brings it back, and in what version: $((Of $caches $game).reason)"
    Check ((Of $caches $web).reason -match '`npm ci`.*package-lock\.json' -and (Of $caches $web).reason -notmatch 'may free less') "  ...or an install from the lockfile: $((Of $caches $web).reason)"
    Check ((Of $caches $app).reason -match '`pnpm install.*pnpm-lock\.yaml.*may free less than its size') "  ...and for pnpm, that it may free less: $((Of $caches $app).reason)"

    foreach ($c in @(
            @{ path = $open; why = 'open in the Unity editor'; what = 'a project whose lock file is held' }, @{ path = $inProcess; why = 'In use by powershell'; what = 'one a process names' },
            @{ path = $inSession; why = 'Claude session is open'; what = 'one with a session at the root of its repo' }
        )) {
        $i = Of $caches $c.path
        Check ($i.verdict -eq 'keep' -and $i.reason -match $c.why) "$($c.what) is kept: $($i.reason)"
    }

    $unlisted = @(
        @{ path = $fresh; what = 'a Library written 40 days ago' }, @{ path = $noDb; what = "a Library without Unity's databases" }, @{ path = $books; what = 'a Library with no Assets beside it' },
        @{ path = $trackedLib; what = 'a Library git tracks' }, @{ path = $noLock; what = 'a node_modules with no lockfile' }, @{ path = $noPackage; what = 'a node_modules with no package.json' },
        @{ path = $trackedNode; what = 'a node_modules git tracks' }, @{ path = $notIgnored; what = "a node_modules git doesn't ignore" }, @{ path = $noRepo; what = 'a node_modules in no repo' },
        @{ path = $recent; what = 'a node_modules written 59 days ago' }, @{ path = $inSafe; what = 'one in a worktree that is safe to remove' }
    )
    foreach ($c in $unlisted) { Check ($null -eq (Of $caches $c.path)) "$($c.what) isn't offered" }
    Check (@($caches | Where-Object { $_.verdict -eq 'safe' }).Count -eq 0 -and $plan.totals.byKind.'project-cache'.safeCount -eq 0) 'none is ever safe'

    $wt8 = $all | Where-Object { $_.id -eq "worktree:$(ConvertTo-NormPath "$root\app-8")" }
    $none = Read-Json $noneAt
    $wt8Whole = $none.items | Where-Object { $_.id -eq $wt8.id }
    $wt7 = $all | Where-Object { $_.id -eq "worktree:$(ConvertTo-NormPath "$root\app-7")" }
    Check ($wt7.verdict -eq 'safe') "the closed worktree is safe, so its node_modules goes with it: $($wt7.reason)"
    Check ($wt8.verdict -ne 'safe' -and $wt8Whole.sizeBytes -eq $wt8.sizeBytes + (Of $caches $inKept).sizeBytes) "the kept worktree's size leaves its node_modules out: $($wt8Whole.sizeBytes) = $($wt8.sizeBytes) + $((Of $caches $inKept).sizeBytes)"
    Check (@($none.items | Where-Object { $_.kind -eq 'project-cache' }).Count -eq 0) '-SkipProjectCaches lists none'

    # ------------------------------------------------------------ nothing takes one unasked

    $n = 0
    function Invoke-Plan($PlanPath, [string[]]$Rest) {
        $script:n++
        $rep = "$away\report-$n.json"
        [void](Invoke-Sweep 'execute.ps1' (@('-Plan', $PlanPath, '-PlanHash', (Read-Json $PlanPath).planHash, '-Report', $rep) + $Rest))
        return @((Read-Json $rep).results | ForEach-Object { $_ })
    }
    function Get-IdsFile([string[]]$Paths) {
        $f = "$away\ids-$([guid]::NewGuid().ToString('N')).txt"
        Write-Utf8 $f (($Paths | ForEach-Object { CacheId $_ }) -join "`n")
        return $f
    }
    # A plan of these items as somebody might write it by hand, hashed so that it passes.
    function New-Forged([string]$Name, [string[]]$Paths, [string]$Verdict) {
        $forged = Read-Json $planPath
        $model = ConvertTo-Json -InputObject (Of $caches $game) -Depth 12
        $forged.items = @($Paths | ForEach-Object { $i = $model | ConvertFrom-Json; $i.id = CacheId $_; $i.path = $_; $i.label = $_; $i.verdict = $Verdict; $i })
        $forged.planHash = Get-PlanHash $forged.items
        Write-Utf8 "$away\$Name.json" (ConvertTo-Json -InputObject $forged -Depth 12)
        return "$away\$Name.json"
    }
    $offered = @($game, $deep, $late, $opened, $written, $importing, $installing, $restored, $app, $web, $inKept)

    # Only the caches, so the closed worktree is still there for the checks after it.
    $onlyCaches = Read-Json $planPath
    $onlyCaches.items = $caches
    $onlyCaches.planHash = Get-PlanHash $caches
    Write-Utf8 "$away\plan-caches.json" (ConvertTo-Json -InputObject $onlyCaches -Depth 12)
    $res = @(Invoke-Plan "$away\plan-caches.json" @('-AllSafe'))
    Check ($res.Count -eq 0 -and @($offered | Where-Object { -not [IO.Directory]::Exists($_) }).Count -eq 0) '-AllSafe leaves every one alone'
    $res = @(Invoke-Plan (New-Forged 'forged-safe' $offered 'safe') @('-AllSafe'))
    Check ($res.Count -eq $offered.Count -and @($res | Where-Object { $_.outcome -ne 'skipped' -or $_.reason -notmatch '^Now review' }).Count -eq 0 -and @($offered | Where-Object { -not [IO.Directory]::Exists($_) }).Count -eq 0) "a plan forged to call them safe deletes none: $($res[0].reason)"

    # ------------------------------------------------------------ what a plan can't be made to name

    [void](New-Item -ItemType Junction -Path "$root\shortcut" -Target "$root\clients")
    $outsideRoot = "$away\elsewhere\Library"
    [void][IO.Directory]::CreateDirectory("$away\elsewhere\Assets"); [void][IO.Directory]::CreateDirectory("$away\elsewhere\ProjectSettings")
    Write-Utf8 "$outsideRoot\ArtifactDB" 'x'; Set-Old $outsideRoot
    $refused = @(
        @{ path = $noDb; why = 'no Unity asset database' }, @{ path = $books; why = 'no Assets beside it' }, @{ path = $trackedLib; why = 'git tracks' }, @{ path = $noLock; why = 'no lockfile' },
        @{ path = $noPackage; why = 'no package\.json' }, @{ path = $trackedNode; why = 'git tracks' }, @{ path = $notIgnored; why = "doesn't ignore" }, @{ path = $noRepo; why = "doesn't ignore" },
        @{ path = "$root\game\Assets"; why = 'Not a Library' }, @{ path = $outsideRoot; why = 'under the root' }, @{ path = "$root\game\..\game\Library"; why = 'plain path' },
        @{ path = "$root\shortcut\acme\r&d game\Library"; why = 'is a link' }, @{ path = $root; why = 'under the root' }, @{ path = $fresh; why = 'Now keep: Last written 40 days ago' }
    )
    $paths = @($refused | ForEach-Object { $_.path })
    $res = @(Invoke-Plan (New-Forged 'forged-review' $paths 'review') @('-IdsFile', (Get-IdsFile $paths)))
    foreach ($c in $refused) {
        $o = Of $res $c.path
        Check ($o.outcome -eq 'skipped' -and $o.reason -match $c.why -and [IO.Directory]::Exists($c.path)) "a plan naming $($c.path.Replace($root, '').Replace($away, '(away)')) is refused: $($o.outcome), $($o.reason)"
    }

    # ------------------------------------------------------------ named, but not as the plan saw it

    Write-Utf8 $env:SWEEP_TEST_AGENTS 'the service is unavailable'
    $o = Of @(Invoke-Plan $planPath @('-IdsFile', (Get-IdsFile @($game)))) $game
    Check ($o.outcome -eq 'skipped' -and $o.reason -match "Couldn't read Claude sessions" -and [IO.Directory]::Exists($game)) "with the sessions unreadable, one named stays: $($o.reason)"
    Write-Utf8 $env:SWEEP_TEST_AGENTS $sessions

    Write-Utf8 "$root\game-opened\Temp\UnityLockfile" ''
    $held2 = [IO.File]::Open("$root\game-opened\Temp\UnityLockfile", 'Open', 'ReadWrite', 'None')
    Write-Utf8 "$written\LastSceneManagerSetup.txt" 'just now'
    try {
        $dry = @(Invoke-Plan $planPath @('-IdsFile', (Get-IdsFile @($game, $opened)), '-DryRun'))
        Check ((Of $dry $game).outcome -eq 'would-run' -and (Of $dry $game).reason -eq "delete $game" -and (Of $dry $opened).outcome -eq 'skipped' -and [IO.Directory]::Exists($game)) "a dry run names the folder and deletes nothing: $((Of $dry $game).reason)"
        $res = @(Invoke-Plan $planPath @('-IdsFile', (Get-IdsFile @($game, $deep, $app, $web, $inKept, $opened, $written)), '-Progress', "$away\progress.json"))
    }
    finally { $held2.Dispose() }
    Check ((Of $res $opened).outcome -eq 'skipped' -and (Of $res $opened).reason -match 'open in the Unity editor' -and [IO.File]::Exists("$opened\ArtifactDB")) "one opened in the editor since the plan stays: $((Of $res $opened).reason)"
    Check ((Of $res $written).outcome -eq 'skipped' -and (Of $res $written).reason -match 'Last written 0 days ago' -and [IO.File]::Exists("$written\ArtifactDB")) "one written since the plan stays: $((Of $res $written).reason)"

    # ------------------------------------------------------------ written as its turn comes (#360)

    # The hook runs once a folder has passed the first check, right before the last one. $late, which
    # it leaves alone, is the control. $restored gets a time that passes the 60 days but is newer
    # than the plan's, as files put back from a backup have.
    $hook = "$away\write-starts.ps1"
    Write-Utf8 $hook @'
param([string]$Path)
if ($Path -match 'game-importing') { [IO.File]::WriteAllText("$Path\PackageCache\com.unity.x\new.asset", 'x') }
if ($Path -match 'app-installing') { [IO.File]::WriteAllText("$Path\left-pad\lib\new.js", 'x') }
if ($Path -match 'game-restored') { [IO.Directory]::SetLastWriteTime("$Path\PackageCache\com.unity.x", (Get-Date).AddDays(-70)) }
'@
    $env:SWEEP_TEST_BEFORE_FOLDER = $hook
    $res360 = @(Invoke-Plan $planPath @('-IdsFile', (Get-IdsFile @($importing, $installing, $restored, $late))))
    Remove-Item Env:SWEEP_TEST_BEFORE_FOLDER
    foreach ($c in @(
            @{ path = $importing; file = 'PackageCache\com.unity.x\new.asset'; why = 'Now keep: Last written 0 days ago'; what = 'a Library written right before its delete' },
            @{ path = $installing; file = 'left-pad\lib\new.js'; why = 'Now keep: Last written 0 days ago'; what = 'a node_modules written right before its delete' },
            @{ path = $restored; file = 'ArtifactDB'; why = '^Written since the plan'; what = 'one written since the plan, with a time past the 60 days,' }
        )) {
        $o = Of $res360 $c.path
        Check ($o.outcome -eq 'skipped' -and $o.reason -match $c.why -and [IO.File]::Exists("$($c.path)\$($c.file)")) "$($c.what) stays: $($o.outcome), $($o.reason)"
    }
    Check ((Of $res360 $late).outcome -eq 'done' -and -not [IO.Directory]::Exists($late)) "  ...and the one beside them, which nobody wrote to, goes: $((Of $res360 $late).reason)"

    # ------------------------------------------------------------ named, and gone

    foreach ($p in $game, $deep, $app, $web, $inKept) {
        $o = Of $res $p
        Check ($o.outcome -eq 'done' -and -not [IO.Directory]::Exists($p)) "$($p.Replace($root, '')), named, is deleted: $($o.outcome), $($o.reason)"
    }
    Check ([IO.Directory]::Exists($importing)) '  ...and one offered but not named stays'
    Check ([IO.File]::Exists("$root\game\Assets\Scenes\Main.unity") -and [IO.File]::Exists("$root\game\ProjectSettings\ProjectVersion.txt") -and [IO.File]::Exists("$root\app\pnpm-lock.yaml") -and [IO.File]::Exists("$root\app-8\draft.txt")) '  ...and the projects around them are whole'
    Check ([IO.File]::Exists("$outside\precious.txt")) '  ...and so is the package a junction in one pointed at'
    Check ((Invoke-Git $r @('status', '--porcelain')).Out.Count -eq 0) '  ...and git sees no change in the repo'
    Check ((Read-Json "$away\progress.json").done -eq 7) '  ...and the progress file counts them all'
}
finally {
    if ($held) { $held.Dispose() }
    if ($busy -and -not $busy.HasExited) { $busy.Kill() }
    Remove-Item Env:SWEEP_TEST_AGENTS, Env:SWEEP_TEST_ISSUES, Env:SWEEP_TEST_BEFORE_FOLDER -ErrorAction SilentlyContinue
    if (-not $Keep) {
        foreach ($top in $root, $away) {
            if (-not [IO.Directory]::Exists($top)) { continue }
            # git's objects are read-only. A junction makes a pass throw after it is unlinked.
            $stack = New-Object System.Collections.Stack
            $stack.Push((New-Object IO.DirectoryInfo $top))
            while ($stack.Count) {
                foreach ($e in $stack.Pop().GetFileSystemInfos()) {
                    if ($e.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
                    if ($e -is [IO.DirectoryInfo]) { $stack.Push($e) } else { [IO.File]::SetAttributes($e.FullName, 'Normal') }
                }
            }
            foreach ($pass in 1..4) { try { [IO.Directory]::Delete($top, $true); break } catch { } }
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
