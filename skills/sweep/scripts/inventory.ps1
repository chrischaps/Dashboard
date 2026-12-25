<#
.SYNOPSIS
  Sweep inventory: a read-only SweepPlan of stale sessions, worktrees and build caches.

.DESCRIPTION
  Nothing here changes state. It runs `claude agents --json`, git (status, rev-list,
  cherry, worktree list, for-each-ref, ls-remote), `gh api graphql`, `claude purge --dry-run` and
  `robocopy /L`, and writes one JSON object that matches result.schema.json.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File inventory.ps1 -Out plan.json
  powershell -NoProfile -ExecutionPolicy Bypass -File inventory.ps1 -Json
#>
# Strict (#316): a flag this copy doesn't know is an error, not dropped. Signal runs the installed
# copy, and an older one that dropped -SkipClaudeData spent 15 minutes on what it was told to skip.
[CmdletBinding()]
param(
    # The folder the repos are in. Left out: ~/dev, else the first of Signal's roots that's there.
    [string]$Root,
    [string]$Out,
    [switch]$Json,
    [int]$Throttle = 8,
    # Worktrees, one path per line, whose every target/ is its own item even when the worktree is
    # safe to remove (#277). Signal's cleanup on close passes the ones a project limits to
    # their build output, so it can take the target/ and leave the worktree.
    [string]$TargetsForFile,
    # Leave out Claude data for missing paths and its `claude purge` dry runs (#304). Signal's
    # cleanup on close takes only worktrees and their target/, so it has no use for them.
    [switch]$SkipClaudeData,
    # Leave out branches, and the questions to GitHub they take (#337).
    [switch]$SkipBranches,
    # Leave out cold Unity Library and node_modules folders, and the walk that finds them (#353).
    # Signal's cleanup on close never takes one.
    [switch]$SkipProjectCaches,
    # List these branches, local and on origin, and nothing else: a file of `<repo path><tab><branch>`
    # lines (#337). Signal's cleanup on close asks for a closed issue's own branch this way once
    # its worktree is gone. It sizes no folder, so it takes seconds.
    [string]$OnlyBranchesFile
)

. (Join-Path $PSScriptRoot 'lib.ps1')
if (-not $Root) { $Root = Get-DefaultRoot }
$clock = [Diagnostics.Stopwatch]::StartNew()
$warnings = New-Object System.Collections.ArrayList
function Note([string]$m) { if (-not $Json) { Write-Host "  - $m" -ForegroundColor DarkGray } }

# Each phase's time goes in the plan (#257). A new phase ends the one before it, so the
# phases add up to the whole run. $Detail is for the console: the name stays the same from
# run to run, so that two plans can be compared.
$phases = New-Object System.Collections.ArrayList
$phaseName = $null
$phaseStartMs = 0
function Phase([string]$Name, [string]$Detail) {
    $at = $clock.ElapsedMilliseconds
    if ($script:phaseName) { [void]$phases.Add([ordered]@{ name = $script:phaseName; ms = [int64]($at - $script:phaseStartMs) }) }
    $script:phaseName = $Name
    $script:phaseStartMs = $at
    if ($Name) { Note $(if ($Detail) { $Detail } else { $Name }) }
}

Phase 'disk, processes and sessions'
$disk = Get-DiskInfo $Root
$table = Get-ProcessTable
$sessionRead = Get-ClaudeSessions $table
$sessions = @($sessionRead.Sessions)
if ($sessionRead.Failure) {
    [void]$warnings.Add("Couldn't read Claude sessions, so none are listed, and nothing one may be using can be called safe: $($sessionRead.Failure)")
}

$onlyBranches = $null
if ($OnlyBranchesFile) {
    $onlyBranches = New-NameMap
    foreach ($l in [IO.File]::ReadAllLines($OnlyBranchesFile, [Text.Encoding]::UTF8)) {
        $at = $l.IndexOf("`t")
        if ($at -gt 0) { $onlyBranches["$(ConvertTo-NormPath $l.Substring(0, $at))`t$($l.Substring($at + 1))"] = $true }
    }
    $sessions = @()
    $SkipClaudeData = $true
    $SkipProjectCaches = $true
}
# It takes about 15 s, so it runs beside the git reads below, which take longer (#353).
$search = $(if ($SkipProjectCaches) { $null } else { Start-ProjectCacheSearch $Root })

Phase 'repos and worktrees'
$repos = @{}
$worktrees = New-Object System.Collections.ArrayList
foreach ($rp in (Get-MainRepos $Root)) {
    $info = Get-RepoInfo $rp
    $repos[(ConvertTo-NormPath $rp)] = $info
    if ($onlyBranches) { continue }
    foreach ($wt in (Get-Worktrees $rp)) {
        if ($wt.bare) { continue }
        # Every target/ in it, engine/target and its like included (#349).
        $built = @(if (Test-Path -LiteralPath $wt.path -PathType Container) { Get-RepoTargets $wt.path })
        [void]$worktrees.Add([pscustomobject]@{ repo = $info; wt = $wt; targets = $built })
    }
}

# Only what cargo marked as its own: a repo or a folder of notes can have the name too (#326).
$caches = @(Get-ChildItem -LiteralPath $Root -Directory -Filter 'target-*' | Where-Object { -not $onlyBranches } | ForEach-Object { $_.FullName } | Where-Object { -not (Get-NotCargoCacheReason $_) })
$repoTargets = @($repos.Values | Where-Object { -not $onlyBranches } | ForEach-Object {
    $info = $_
    Get-RepoTargets $info.path | ForEach-Object { $_ | Add-Member -NotePropertyName repo -NotePropertyValue $info -PassThru }
})

$liveWorktrees = @($worktrees | Where-Object { Test-Path -LiteralPath $_.wt.path -PathType Container })
$worktreeTargets = @($liveWorktrees | ForEach-Object { $_.targets } | ForEach-Object { $_.path })
$sizeTargets = @($liveWorktrees | ForEach-Object { $_.wt.path }) + $worktreeTargets + $caches + @($repoTargets | ForEach-Object { $_.path })
# The incremental/ folders of each target/ too recent to go whole (#352), sized on their own.
$incremental = @{}
foreach ($p in $worktreeTargets + @($repoTargets | ForEach-Object { $_.path })) {
    if (((Get-Date) - (Get-BuildLastWrite $p)).TotalDays -ge $TargetIdleDays) { continue }
    $folders = @(Get-IncrementalFolders $p)
    if (-not $folders.Count) { continue }
    $incremental[(ConvertTo-NormPath $p)] = $folders
    $sizeTargets += @($folders | ForEach-Object { Join-Path $p ($_ -replace '/', '\') })
}
Phase 'starting folder sizes' ("sizing {0} folders with robocopy (x{1})" -f $sizeTargets.Count, $Throttle)
$sizing = Start-DirSizes $sizeTargets $Throttle

Phase 'claims'
$claimsByRepo = @{}
foreach ($rk in @($worktrees | ForEach-Object { ConvertTo-NormPath $_.repo.path } | Select-Object -Unique)) {
    $c = Get-Claims $repos[$rk].path
    $claimsByRepo[$rk] = $c
    if ($null -eq $c) { [void]$warnings.Add("Couldn't list claims on origin for $($repos[$rk].path).") }
}

Phase 'git state of worktrees' ("git state of {0} worktrees" -f $worktrees.Count)
foreach ($w in $worktrees) {
    $w | Add-Member -NotePropertyName git -NotePropertyValue (Get-WorktreeGit $w.wt $w.repo.defaultRef $w.repo.path)
    $w | Add-Member -NotePropertyName issueNumber -NotePropertyValue (Get-WorktreeIssueNumber $w.wt)
}

# Cold Unity Library and node_modules folders (#353). Only the ones old enough are sized.
$projectCaches = @()
$cacheSizing = $null
if ($search) {
    Phase 'project caches'
    try {
        $projectCaches = @(Wait-ProjectCacheSearch $search | ForEach-Object {
            $f = Get-ProjectCacheFacts $_
            if ($f.cache -and $f.hoursSinceWrite -ge 24 * $ProjectCacheIdleDays) { $f | Add-Member -NotePropertyName path -NotePropertyValue $_ -PassThru }
        })
        $cacheSizing = Start-DirSizes @($projectCaches | ForEach-Object { $_.path }) $Throttle
    } catch { [void]$warnings.Add("Couldn't look for Unity Library and node_modules folders, so none are listed: $($_.Exception.Message)") }
}

# Which repo is a session in? The longest repo or worktree path that contains its cwd.
$places = @($repos.Values | ForEach-Object { [pscustomobject]@{ path = $_.path; repo = $_; linked = $false } }) +
          @($worktrees | ForEach-Object { [pscustomobject]@{ path = $_.wt.path; repo = $_.repo; linked = $true } })
foreach ($s in $sessions) {
    $best = $places | Where-Object { Test-PathWithin $s.cwd $_.path } |
        Sort-Object { (ConvertTo-NormPath $_.path).Length } -Descending | Select-Object -First 1
    $s | Add-Member -NotePropertyName repo -NotePropertyValue $(if ($best) { $best.repo } else { $null })
    $s | Add-Member -NotePropertyName inLinkedWorktree -NotePropertyValue ([bool]($best -and $best.linked))
}

Phase 'issue states'
$issuesByRepo = @{}
foreach ($rk in $repos.Keys) {
    $info = $repos[$rk]
    $nums = @($worktrees | Where-Object { (ConvertTo-NormPath $_.repo.path) -eq $rk } | ForEach-Object { $_.issueNumber }) +
            @($sessions | Where-Object { $_.repo -and (ConvertTo-NormPath $_.repo.path) -eq $rk } | ForEach-Object { $_.issueNumber })
    $nums = @($nums | Where-Object { $_ })
    if ($nums.Count -eq 0) { continue }
    $read = Read-IssueStates $info.owner $info.name $nums
    $issuesByRepo[$rk] = $read.States
    $where = $(if ($info.owner) { "$($info.owner)/$($info.name)" } else { $info.path })
    foreach ($n in $read.Unresolved.Keys) {
        [void]$warnings.Add("#$n isn't an issue in ${where}, so nothing that names it can be called safe: $($read.Unresolved[$n])")
    }
    if ($read.Failure) {
        $unread = @($nums | Select-Object -Unique | Where-Object { -not $read.States.ContainsKey([int]$_) -and -not $read.Unresolved.ContainsKey([int]$_) })
        $tries = $(if ($read.Attempts -gt 1) { " after $($read.Attempts) tries" } else { '' })
        [void]$warnings.Add("Couldn't read issue states for ${where}${tries}, so nothing that names its $($unread.Count) unread number(s) can be called safe: $($read.Failure)")
    }
}

# Squash merges (#300): for each worktree on a closed issue whose commits git can't find in
# the default branch, ask GitHub whether a merged pull request had this HEAD as its head.
Phase 'merged pull requests'
$mergedByRepo = @{}
foreach ($rk in $repos.Keys) {
    $info = $repos[$rk]
    $states = $issuesByRepo[$rk]
    $shas = @($worktrees | Where-Object {
        (ConvertTo-NormPath $_.repo.path) -eq $rk -and $_.git.unmergedCount -gt 0 -and $_.wt.head -and
        $_.issueNumber -and $states -and $states.ContainsKey($_.issueNumber) -and $states[$_.issueNumber].closed
    } | ForEach-Object { $_.wt.head })
    if ($shas.Count -eq 0) { continue }
    $read = Read-MergedPullRequests $info.owner $info.name $shas
    $mergedByRepo[$rk] = $read
    if ($read.Failure) {
        $where = $(if ($info.owner) { "$($info.owner)/$($info.name)" } else { $info.path })
        [void]$warnings.Add("Couldn't read merged pull requests for ${where}, so a squash-merged worktree there stays in review: $($read.Failure)")
    }
}

$missing = @{}
if (-not $SkipClaudeData) {
    Phase 'Claude data for missing paths'
    try {
        $cfg = Get-Content (Join-Path $env:USERPROFILE '.claude.json') -Raw | ConvertFrom-Json
        foreach ($p in $cfg.projects.PSObject.Properties.Name) {
            if (-not (Test-Path -LiteralPath $p)) { $missing[(ConvertTo-NormPath $p)] = $p }
        }
    } catch { [void]$warnings.Add("Couldn't read ~/.claude.json.") }
    foreach ($d in @(Get-ChildItem (Join-Path $env:USERPROFILE '.claude\projects') -Directory -ErrorAction SilentlyContinue)) {
        $f = Get-ChildItem -LiteralPath $d.FullName -Filter *.jsonl -File -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $f) { continue }
        foreach ($line in (Get-Content -LiteralPath $f.FullName -TotalCount 30)) {
            if ($line -match '"cwd":"((?:[^"\\]|\\.)*)"') {
                $cwd = $Matches[1] -replace '\\\\', '\'
                if (-not (Test-Path -LiteralPath $cwd)) { $missing[(ConvertTo-NormPath $cwd)] = $cwd }
                break
            }
        }
    }
}

$targetsFor = @{}
if ($TargetsForFile) {
    foreach ($p in [IO.File]::ReadAllLines($TargetsForFile, [Text.Encoding]::UTF8)) { if ($p.Trim()) { $targetsFor[(ConvertTo-NormPath $p.Trim())] = $true } }
}

# ---------------------------------------------------------------- assemble items

Phase 'waiting for folder sizes'
$sizes = Wait-DirSizes $sizing
if ($cacheSizing) { $more = Wait-DirSizes $cacheSizing; foreach ($k in $more.Keys) { $sizes[$k] = $more[$k] } }
function SizeOf([string]$p) { $r = $sizes[(ConvertTo-NormPath $p)]; if ($r) { return $r.Bytes } else { return $null } }
function FilesOf([string]$p) { $r = $sizes[(ConvertTo-NormPath $p)]; if ($r) { return $r.Files } else { return $null } }
# A target/ held only because it is recent gets its incremental/ folders as an item of their own
# (#352), right after it. Bytes are counted once: what the trim owns comes off the target/, whose
# evidence says how much, since taking the whole target/ takes both.
function Add-TargetItem($Item, $E, $T) {
    $Item.evidence.trimBytes = $null
    [void]$items.Add($Item)
    if ($Item.verdict -ne 'review' -or -not $E.sessionsKnown) { return }
    $folders = @($incremental[(ConvertTo-NormPath $T.path)] | Where-Object { $_ })
    $bytes = [int64]0; $files = [int64]0
    foreach ($f in $folders) { $at = Join-Path $T.path ($f -replace '/', '\'); $bytes += [int64](SizeOf $at); $files += [int64](FilesOf $at) }
    if (-not $bytes) { return }
    $Item.evidence.trimBytes = $bytes
    if ($null -ne $Item.sizeBytes) { $Item.sizeBytes = [math]::Max([int64]0, [int64]$Item.sizeBytes - $bytes) }
    $vr = Get-TrimVerdict $E $T
    $of = $Item.evidence
    [void]$items.Add([ordered]@{
        id = "target-trim:$(ConvertTo-NormPath $T.path)"; kind = 'target-trim'; verdict = $vr[0]; reason = $vr[1]
        label = "$($Item.label)/*/incremental"; path = $T.path; repo = $Item.repo; issue = $Item.issue
        sizeBytes = $bytes; ramBytes = $null
        evidence = [ordered]@{
            targetId = $Item.id; folders = $folders
            repoPath = $of.repoPath; worktreePath = $(if ($Item.kind -eq 'worktree-target') { $of.worktreePath } else { $null }); head = $of.head
            lastWriteAt = $of.lastWriteAt; hoursSinceWrite = $of.hoursSinceWrite; lockReason = $E.lock.reason
            usedBy = $of.usedBy; sessionsKnown = $of.sessionsKnown; liveSessions = $of.liveSessions; files = $files
        }
        action = [ordered]@{ type = 'trim-target'; manual = $false; command = @(); note = 'Only the incremental/ folders: the rest of the target/ stays, with every dependency built.' }
    })
}
$now = Get-Date
$nowMs = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
$items = New-Object System.Collections.ArrayList

Phase 'session verdicts'
foreach ($s in $sessions) {
    $rk = $(if ($s.repo) { ConvertTo-NormPath $s.repo.path } else { $null })
    $issue = $null
    if ($rk -and $s.issueNumber -and $issuesByRepo.ContainsKey($rk) -and $issuesByRepo[$rk].ContainsKey($s.issueNumber)) { $issue = $issuesByRepo[$rk][$s.issueNumber] }
    $dirty = $null
    if ($s.cwd -and (Test-Path -LiteralPath $s.cwd)) {
        $st = Invoke-Git $s.cwd @('status', '--porcelain', '--untracked-files=normal')
        if ($st.Code -eq 0) { $dirty = $st.Out.Count }
    }
    $idleHours = $(if ($s.status -eq 'idle' -and $s.statusSince) { [math]::Round(($nowMs - $s.statusSince) / 3600000, 1) } else { $null })
    $desktop = ($s.kind -eq 'interactive')
    if ($s.status -eq 'unknown') { $v = 'keep'; $why = 'Its status is unknown: claude agents --json gave none.' }
    elseif ($s.status -ne 'idle') { $v = 'keep'; $why = "The session is $($s.status)." }
    elseif ($s.kind -eq 'unknown') { $v = 'keep'; $why = "Its kind is unknown, so it can't be told from a desktop session." }
    elseif (-not $s.stopId) { $v = 'keep'; $why = 'claude agents --json gave no id to stop it by.' }
    elseif (-not $s.issueNumber) { $v = 'keep'; $why = 'Its name has no #N, so it is not tied to an issue.' }
    elseif (-not $s.repo) { $v = 'keep'; $why = "Its cwd isn't inside a repo under $Root, so #$($s.issueNumber) can't be resolved." }
    elseif (-not $issue) { $v = 'review'; $why = "Couldn't read the state of #$($s.issueNumber)." }
    elseif (-not $issue.closed) { $v = 'keep'; $why = "#$($s.issueNumber) is $($issue.state.ToLower())." }
    # Closing a session never touches files. Uncommitted files only hold it back when its
    # cwd is a worktree of its own; a main checkout's changes are shared and can't be
    # pinned on one session, so they're shown as evidence only.
    elseif ($s.inLinkedWorktree -and $null -eq $dirty) { $v = 'review'; $why = "Couldn't read git status in its worktree." }
    elseif ($s.inLinkedWorktree -and $dirty -gt 0) { $v = 'review'; $why = "Its worktree has $dirty uncommitted file(s), which may be its work." }
    else { $v = 'safe'; $why = "Idle, and #$($s.issueNumber) is closed." }
    if ($desktop) {
        $action = [ordered]@{ type = 'close-in-app'; manual = $true; command = @(); note = 'A desktop session: close it in the Claude app.' }
    } elseif (-not $s.stopId) {
        $action = [ordered]@{ type = 'claude-stop'; manual = $true; command = @(); note = 'No id to stop it by: find it with claude agents.' }
    } else {
        $action = [ordered]@{ type = 'claude-stop'; manual = $false; command = @('claude', 'stop', $s.stopId); note = 'Stops the background session; its conversation is kept.' }
    }
    [void]$items.Add([ordered]@{
        id = "session:$(if ($s.sessionId) { $s.sessionId } else { "unknown-$($items.Count)" })"; kind = 'session'; verdict = $v; reason = $why
        label = $s.name; path = $s.cwd
        repo = $(if ($s.repo) { "$($s.repo.owner)/$($s.repo.name)" } else { $null })
        issue = $issue; sizeBytes = $null; ramBytes = $s.treeRssBytes
        evidence = [ordered]@{
            pid = $s.pid; sessionId = $s.sessionId; stopId = $s.stopId; kind = $s.kind; entrypoint = $s.entrypoint; status = $s.status
            idleHours = $idleHours; startedAt = [DateTimeOffset]::FromUnixTimeMilliseconds($s.startedAt).ToString('o')
            rssBytes = $s.rssBytes; treeRssBytes = $s.treeRssBytes; cwdDirtyCount = $dirty; cwdIsLinkedWorktree = $s.inLinkedWorktree
        }
        action = $action
    })
}

Phase 'worktree verdicts'
# What each worktree's verdict read, by path, for the caches built from it (#300).
$factsByPath = @{}
foreach ($w in $worktrees) {
    $rk = ConvertTo-NormPath $w.repo.path
    $claims = $claimsByRepo[$rk]
    $issue = $null
    if ($w.issueNumber -and $issuesByRepo.ContainsKey($rk) -and $issuesByRepo[$rk].ContainsKey($w.issueNumber)) { $issue = $issuesByRepo[$rk][$w.issueNumber] }
    $live = @(Get-SessionsIn $w.wt.path $sessions)
    $lock = Get-WorktreeLock $w.wt $table
    $merged = $mergedByRepo[$rk]
    $mergedPr = $null
    if ($merged -and $w.wt.head -and $merged.Merged.ContainsKey($w.wt.head)) {
        $m = $merged.Merged[$w.wt.head]
        $mergedPr = [ordered]@{ number = $m.number; headRefOid = $w.wt.head; baseRefName = $m.baseRefName; mergedAt = $m.mergedAt }
    }
    $e = [pscustomobject]@{
        locked = $w.wt.locked; lock = $lock; prunable = $w.wt.prunable; git = $w.git; issueNumber = $w.issueNumber; issue = $issue
        claimsKnown = ($null -ne $claims); claim = $(if ($claims -and $w.issueNumber -and $claims.ContainsKey($w.issueNumber)) { $claims[$w.issueNumber] } else { $null })
        sessionsKnown = (-not $sessionRead.Failure); liveSessions = $live; defaultRef = $w.repo.defaultRef; usedBy = @(Get-ProcessesUsing $table $w.wt.path)
        mergedPr = $mergedPr; mergedPrKnown = $(if ($merged) { -not $merged.Failure } else { $null })
    }
    $factsByPath[(ConvertTo-NormPath $w.wt.path)] = $e
    $vr = Get-WorktreeVerdict $e
    $gone = ($w.wt.prunable -or -not $w.git.exists)
    $lockNote = $(if ($lock.stale) { 'git worktree unlock clears the dead lock first; git refuses a locked worktree. ' } else { '' })
    $action = $(if ($gone) {
        [ordered]@{ type = 'worktree-prune'; manual = $false; command = @('git', '-C', $w.repo.path, 'worktree', 'prune'); note = "$($lockNote)Drops the record of a worktree whose folder is gone." }
    } else {
        [ordered]@{ type = 'worktree-remove'; manual = $false; command = @('git', '-C', $w.repo.path, 'worktree', 'remove', $w.wt.path); note = "$($lockNote)git refuses if anything is uncommitted; the branch is kept, as an item of its own once nothing has it checked out." }
    })
    # A worktree that stays has each target/ in it decided on its own (#254, #349). A safe one needs
    # no such item: its target/ goes with it. Bytes are counted once, on whichever item owns them,
    # so the worktree's size leaves out every target/ that has an item, and every total still adds up.
    $targetsOnly = $targetsFor.ContainsKey((ConvertTo-NormPath $w.wt.path))
    $targets = @(if (($vr[0] -ne 'safe' -or $targetsOnly) -and -not $gone) { foreach ($t in $w.targets) { Get-TargetFacts $w.wt.path $t } }) | Where-Object { $_ }
    $targetBytes = $null
    foreach ($t in $targets) {
        $b = $(if ($t.isLink) { $null } else { SizeOf $t.path })
        $t | Add-Member -NotePropertyName bytes -NotePropertyValue $b
        if ($null -ne $b) { $targetBytes = [int64]$targetBytes + [int64]$b }
    }
    $ownBytes = SizeOf $w.wt.path
    if ($null -ne $ownBytes -and $null -ne $targetBytes) { $ownBytes = [math]::Max([int64]0, [int64]$ownBytes - [int64]$targetBytes) }
    # The same goes for a cold node_modules or Library in it (#353), which a safe worktree takes along.
    if ($vr[0] -eq 'safe') { $projectCaches = @($projectCaches | Where-Object { -not (Test-PathWithin $_.path $w.wt.path) }) }
    elseif ($null -ne $ownBytes) {
        foreach ($c in $projectCaches) { if (Test-PathWithin $c.path $w.wt.path) { $ownBytes = [math]::Max([int64]0, [int64]$ownBytes - [int64](SizeOf $c.path)) } }
    }
    [void]$items.Add([ordered]@{
        id = "worktree:$(ConvertTo-NormPath $w.wt.path)"; kind = 'worktree'; verdict = $vr[0]; reason = $vr[1]
        label = (Split-Path -Leaf $w.wt.path); path = $w.wt.path; repo = "$($w.repo.owner)/$($w.repo.name)"
        issue = $issue; sizeBytes = $ownBytes; ramBytes = $null
        evidence = [ordered]@{
            repoPath = $w.repo.path; branch = $w.wt.branch; head = $w.wt.head; detached = $w.wt.detached; locked = $w.wt.locked; lockReason = $lock.reason; lockPid = $lock.pid; lockPidAlive = $lock.pidAlive; prunable = $w.wt.prunable
            exists = $w.git.exists; issueNumber = $w.issueNumber; defaultRef = $w.repo.defaultRef
            dirtyCount = $w.git.dirtyCount; dirtySample = $w.git.dirtySample
            ignoredCount = $w.git.ignoredCount; ignoredSample = $w.git.ignoredSample
            foreignCount = $w.git.foreignCount; foreignBytes = $w.git.foreignBytes; foreignSample = $w.git.foreignSample
            aheadCount = $w.git.aheadCount; unmergedCount = $w.git.unmergedCount; onDefault = $w.git.onDefault
            claimsKnown = $e.claimsKnown; claim = $e.claim; claimLive = (Test-ClaimLive $e); usedBy = $e.usedBy
            mergedPr = $mergedPr
            sessionsKnown = $e.sessionsKnown
            liveSessions = @($live | ForEach-Object { [ordered]@{ sessionId = $_.sessionId; name = $_.name; status = $_.status } })
            lastCommitAt = $w.git.lastCommitAt; lastIndexWriteAt = $w.git.lastIndexWriteAt; files = (FilesOf $w.wt.path); targetBytes = $targetBytes
        }
        action = $action
    })
    $e | Add-Member -NotePropertyName worktreeSafe -NotePropertyValue ($vr[0] -eq 'safe')
    foreach ($target in $targets) {
        $tv = Get-TargetVerdict $e $target
        Add-TargetItem -E $e -T $target -Item ([ordered]@{
            id = "worktree-target:$(ConvertTo-NormPath $target.path)"; kind = 'worktree-target'; verdict = $tv[0]; reason = $tv[1]
            label = "$(Split-Path -Leaf $w.wt.path)/$(if ($target.dir) { "$($target.dir)/" })target"; path = $target.path; repo = "$($w.repo.owner)/$($w.repo.name)"
            issue = $issue; sizeBytes = $target.bytes; ramBytes = $null
            evidence = [ordered]@{
                repoPath = $w.repo.path; worktreePath = $w.wt.path; worktreeVerdict = $vr[0]; worktreeReason = $vr[1]
                branch = $w.wt.branch; head = $w.wt.head; issueNumber = $w.issueNumber
                isLink = $target.isLink; ignored = $target.ignored; trackedCount = $target.trackedCount
                foreignCount = $target.foreign.Count; foreignBytes = $target.foreign.Bytes; foreignSample = $target.foreign.Sample
                lastWriteAt = $target.lastWriteAt
                hoursSinceWrite = $(if ($null -ne $target.hoursSinceWrite) { [math]::Round($target.hoursSinceWrite, 1) } else { $null })
                locked = $w.wt.locked; lockReason = $lock.reason; lockPid = $lock.pid; lockPidAlive = $lock.pidAlive
                issueClosed = [bool]($issue -and $issue.closed)
                claimsKnown = $e.claimsKnown; claim = $e.claim; claimLive = (Test-ClaimLive $e); usedBy = $e.usedBy
                sessionsKnown = $e.sessionsKnown
                liveSessions = @($live | ForEach-Object { [ordered]@{ sessionId = $_.sessionId; name = $_.name; status = $_.status } })
                files = $(if (-not $target.isLink) { FilesOf $target.path } else { $null })
            }
            action = [ordered]@{ type = 'delete-dir'; manual = $false; command = @(); note = 'Only the build output: the worktree, its branch and its files stay, and the next build makes it again.' }
        })
    }
}

Phase 'caches and repo targets'
# The places a cache can have been built from (#300): every worktree, with what its verdict
# read, and every main checkout.
$cachePlaces = @($worktrees | ForEach-Object {
        [pscustomobject]@{ path = $_.wt.path; kind = 'worktree'; label = (Split-Path -Leaf $_.wt.path); facts = $factsByPath[(ConvertTo-NormPath $_.wt.path)] }
    }) + @($repos.Values | ForEach-Object { [pscustomobject]@{ path = $_.path; kind = 'repo'; label = (Get-RepoLabel $_.path $Root); facts = $null } })
foreach ($c in $caches) {
    $last = Get-BuildLastWrite $c
    $owners = @(Resolve-CacheOwners (Get-CacheSources $c) $cachePlaces)
    $e = [pscustomobject]@{ usedBy = @(Get-ProcessesUsing $table $c); hoursSinceWrite = ($now - $last).TotalHours; owners = $owners; foreign = (Get-ForeignFiles $c) }
    $vr = Get-CacheVerdict $e
    [void]$items.Add([ordered]@{
        id = "cache:$(ConvertTo-NormPath $c)"; kind = 'cargo-cache'; verdict = $vr[0]; reason = $vr[1]
        label = (Split-Path -Leaf $c); path = $c; repo = $null; issue = $null
        sizeBytes = (SizeOf $c); ramBytes = $null
        evidence = [ordered]@{
            lastWriteAt = $last.ToString('o'); hoursSinceWrite = [math]::Round($e.hoursSinceWrite, 1); usedBy = $e.usedBy; files = (FilesOf $c)
            foreignCount = $e.foreign.Count; foreignBytes = $e.foreign.Bytes; foreignSample = $e.foreign.Sample
            builtFor = @($owners | ForEach-Object {
                    [ordered]@{ kind = $_.kind; path = $_.path; issueNumber = $(if ($_.facts) { $_.facts.issueNumber } else { $null }); sample = $_.sample; holds = (Get-CacheOwnerHold $_) }
                })
        }
        action = [ordered]@{ type = 'delete-dir'; manual = $false; command = @(); note = 'A build cache; cargo rebuilds it on the next build.' }
    })
}

$rootFull = [IO.Path]::GetFullPath($Root).TrimEnd('\')
foreach ($c in $projectCaches) {
    $use = Get-ProjectCacheUse $c $table $sessionRead
    $vr = Get-ProjectCacheVerdict $c $use
    [void]$items.Add([ordered]@{
        id = "project-cache:$(ConvertTo-NormPath $c.path)"; kind = 'project-cache'; verdict = $vr[0]; reason = $vr[1]
        label = ($c.path.Substring($rootFull.Length).TrimStart('\') -replace '\\', '/'); path = $c.path; repo = $null; issue = $null
        sizeBytes = (SizeOf $c.path); ramBytes = $null
        evidence = [ordered]@{
            cache = $c.cache; projectPath = $c.project; repoPath = $c.repo
            lastWriteAt = $c.lastWriteAt; hoursSinceWrite = [math]::Round($c.hoursSinceWrite, 1)
            unityVersion = $c.unityVersion; lockfile = $c.lockfile; install = $c.install; pnpm = $c.pnpm
            editorOpen = $use.editorOpen; usedBy = $use.usedBy; sessionsKnown = $use.sessionsKnown
            liveSessions = @($use.liveSessions | ForEach-Object { [ordered]@{ sessionId = $_.sessionId; name = $_.name; status = $_.status } })
            files = (FilesOf $c.path)
        }
        action = [ordered]@{ type = 'delete-dir'; manual = $false; command = @(); note = 'Only when you name it: never with the safe items, and never by cleanup on close.' }
    })
}

# A main checkout's build output, by the same rule as a worktree's (#350).
$worktreePaths = @($worktrees | ForEach-Object { $_.wt.path })
$mainFacts = @{}
foreach ($rt in $repoTargets) {
    $info = $rt.repo
    $rk = ConvertTo-NormPath $info.path
    if (-not $mainFacts.ContainsKey($rk)) { $mainFacts[$rk] = Get-MainCheckoutFacts $info.path $worktreePaths $table $sessionRead }
    $e = $mainFacts[$rk]
    $t = Get-TargetFacts $info.path $rt
    if (-not $t) { continue }
    $vr = Get-TargetVerdict $e $t
    Add-TargetItem -E $e -T $t -Item ([ordered]@{
        id = "repo-target:$(ConvertTo-NormPath $t.path)"; kind = 'repo-target'; verdict = $vr[0]; reason = $vr[1]
        label = "$(Get-RepoLabel $info.path $Root)/$(if ($rt.dir) { "$($rt.dir)/" })target"; path = $t.path; repo = "$($info.owner)/$($info.name)"; issue = $null
        sizeBytes = $(if ($t.isLink) { $null } else { SizeOf $t.path }); ramBytes = $null
        evidence = [ordered]@{
            repoPath = $info.path; head = $e.head
            isLink = $t.isLink; ignored = $t.ignored; trackedCount = $t.trackedCount
            foreignCount = $t.foreign.Count; foreignBytes = $t.foreign.Bytes; foreignSample = $t.foreign.Sample
            lastWriteAt = $t.lastWriteAt
            hoursSinceWrite = $(if ($null -ne $t.hoursSinceWrite) { [math]::Round($t.hoursSinceWrite, 1) } else { $null })
            usedBy = $e.usedBy; sessionsKnown = $e.sessionsKnown
            liveSessions = @($e.liveSessions | ForEach-Object { [ordered]@{ sessionId = $_.sessionId; name = $_.name; status = $_.status } })
            files = $(if (-not $t.isLink) { FilesOf $t.path } else { $null })
        }
        action = [ordered]@{ type = 'delete-dir'; manual = $false; command = @(); note = 'Only the build output: the checkout, its branches and its files stay, and the next build there starts cold.' }
    })
}

# Branches (#337), this clone's and, where the signed-in account owns the repo, origin's. Two
# clones of one repo share its branches on origin, so those are listed once, and one checked out
# in either clone is held. A repo that isn't on GitHub has no pull request to prove anything by.
if (-not $SkipBranches) {
    Phase 'branches'
    $clones = @{}
    foreach ($rk in $repos.Keys) {
        if (-not $repos[$rk].owner) { continue }
        $slug = "$($repos[$rk].owner)/$($repos[$rk].name)"
        if (-not $clones.ContainsKey($slug)) { $clones[$slug] = New-Object System.Collections.ArrayList }
        [void]$clones[$slug].Add($repos[$rk])
    }
    # A call to a GitHub that isn't there can take a minute to fail. Two repos in a row without an
    # answer, and the rest aren't asked: forty of those would be most of an hour (#337).
    $silent = 0; $silence = $null
    foreach ($slug in @($clones.Keys | Sort-Object)) {
        $infos = @($clones[$slug] | Sort-Object path)
        # What is asked for, when only some branches are: by name, in any clone of this repo.
        $asked = $null
        if ($onlyBranches) {
            $asked = New-NameMap
            foreach ($info in $infos) {
                $prefix = "$(ConvertTo-NormPath $info.path)`t"
                foreach ($k in $onlyBranches.Keys) { if ($k.StartsWith($prefix, [StringComparison]::Ordinal)) { $asked[$k.Substring($prefix.Length)] = $true } }
            }
            if (-not $asked.Count) { continue }
        }
        $first = $infos[0]
        if ($silent -ge 2) { $pulls = [pscustomobject]@{ DefaultBranch = $null; Mine = $false; Open = @{}; Failure = "not asked, as GitHub didn't answer for the last two repos: $silence"; Reached = $false } }
        else {
            $pulls = Read-RepoPulls $first.owner $first.name
            if ($pulls.Reached) { $silent = 0 } else { $silent++; $silence = $pulls.Failure }
        }
        if ($pulls.Failure) { [void]$warnings.Add("Couldn't read pull requests for ${slug}, so no branch there can be called safe, and the ones on origin aren't listed: $($pulls.Failure)") }

        $found = New-Object System.Collections.ArrayList
        foreach ($info in $infos) {
            $tips = Get-LocalBranches $info.path
            if ($null -eq $tips) { [void]$warnings.Add("Couldn't list the branches of $($info.path)."); continue }
            $held = Get-HeldBranches $info.path
            foreach ($b in @($tips.Keys | Sort-Object -CaseSensitive)) { [void]$found.Add([pscustomobject]@{ where = 'local'; info = $info; branch = $b; head = $tips[$b]; held = $held }) }
        }
        if ($pulls.Mine) {
            $tips = Get-OriginBranches $first.path
            if ($null -eq $tips) { [void]$warnings.Add("Couldn't list the branches of ${slug} on origin.") }
            else {
                $held = Get-HeldInClones @($infos | ForEach-Object { $_.path })
                foreach ($b in @($tips.Keys | Sort-Object -CaseSensitive)) { [void]$found.Add([pscustomobject]@{ where = 'origin'; info = $first; branch = $b; head = $tips[$b]; held = $held }) }
            }
        }
        # Origin's is every clone's; a local one belongs to the clone it was asked for in.
        if ($asked) { $found = @($found | Where-Object { $(if ($_.where -eq 'origin') { $asked.ContainsKey($_.branch) } else { $onlyBranches.ContainsKey("$(ConvertTo-NormPath $_.info.path)`t$($_.branch)") }) }) }

        # GitHub is asked only about branches nothing else decides, and by name only about those
        # whose tip isn't a merged head.
        $bySha = $null; $byName = $null
        if (-not $pulls.Failure) {
            $open = @($found | Where-Object { -not (Test-BranchReserved $_.branch $_.info $pulls) -and -not $pulls.Open.ContainsKey($_.branch) -and -not ($_.held -and $_.held.ContainsKey($_.branch)) })
            $bySha = Read-MergedPullRequests $first.owner $first.name @($open | ForEach-Object { $_.head }) $pulls.DefaultBranch
            $names = New-NameMap
            foreach ($f in $open) { if (-not $bySha.Merged.ContainsKey($f.head)) { $names[$f.branch] = $true } }
            $byName = $(if ($bySha.Failure) { $null } else { Read-MergedByName $first.owner $first.name @($names.Keys) $pulls.DefaultBranch })
            $cause = $(if ($bySha.Failure) { $bySha.Failure } else { $byName.Failure })
            if ($cause) { [void]$warnings.Add("Couldn't read merged pull requests for ${slug}, so a branch there that isn't known to be merged stays in review: $cause") }
        }
        foreach ($f in $found) {
            $e = Get-BranchFacts $f.where $f.info $f.branch $f.head $f.held $pulls $bySha $byName
            $vr = Get-BranchVerdict $e
            $onOrigin = ($f.where -eq 'origin')
            $ref = "refs/heads/$($f.branch)"
            [void]$items.Add([ordered]@{
                id = (Get-BranchId $f.where $f.info $f.branch); kind = 'branch'; verdict = $vr[0]; reason = $vr[1]
                label = $(if ($onOrigin) { "origin/$($f.branch)" } else { $f.branch }); path = $f.info.path; repo = $slug
                issue = $null; sizeBytes = $null; ramBytes = $null
                evidence = [ordered]@{
                    repoPath = $f.info.path; where = $f.where; branch = $f.branch; head = $f.head; defaultBranch = $e.defaultBranch
                    checkoutsKnown = $e.checkoutsKnown; checkedOutIn = $e.checkedOutIn; pullsKnown = $e.pullsKnown; openPull = $e.openPull
                    mergedPr = $e.mergedPr; exactHead = $e.exactHead; inDefault = $e.inDefault; commitsAfter = $e.commitsAfter
                }
                action = $(if ($onOrigin) {
                    [ordered]@{ type = 'branch-delete'; manual = $false; command = @('git', '-C', $f.info.path, 'push', "--force-with-lease=${ref}:$($f.head)", 'origin', ":$ref"); note = 'Deletes the branch on GitHub, only while it is still at this commit.' }
                } else {
                    [ordered]@{ type = 'branch-delete'; manual = $false; command = @('git', '-C', $f.info.path, 'update-ref', '--no-deref', '-d', $ref, $f.head); note = 'Deletes the branch in this clone, only while it is still at this commit.' }
                })
            })
        }
    }
}

# `claude purge <path>` resolves a path to the project that contains it, so a deleted
# worktree's path purges its *main repo's* data. Only a plan that names the missing
# path itself is ever offered, and only for review.
# The dry runs go $Throttle at a time (#304), with progress on the console so a slow run
# isn't read as a stuck one.
if (-not $SkipClaudeData) {
    Phase 'claude purge dry runs' ("claude purge --dry-run on {0} missing paths, {1} at a time" -f $missing.Count, $Throttle)
}
$keys = @($missing.Keys)
$step = [Math]::Max(1, [int][Math]::Ceiling($keys.Count / 10))
$dryRuns = Invoke-PurgeDryRuns -Paths @($keys | ForEach-Object { $missing[$_] }) -Throttle $Throttle -OnDone {
    param($done, $total)
    if ($done % $step -eq 0 -or $done -eq $total) { Note "purge dry runs: $done of $total" }
}
foreach ($k in $keys) {
    $p = $missing[$k]
    $plan = @($dryRuns[$p])
    $refs = @($plan | ForEach-Object { if ($_ -match 'projects\["([^"]+)"\]') { $Matches[1] } })
    $foreign = @($refs | Where-Object { (ConvertTo-NormPath $_) -ne $k })
    if ($foreign.Count -gt 0) { $v = 'keep'; $why = "Purge would resolve to $($foreign[0]), a different project. Never purge this." }
    else { $v = 'review'; $why = 'The project path no longer exists. Purging deletes its transcripts for good.' }
    [void]$items.Add([ordered]@{
        id = "claude-data:$k"; kind = 'claude-data'; verdict = $v; reason = $why
        label = (Split-Path -Leaf $p); path = $p; repo = $null; issue = $null; sizeBytes = $null; ramBytes = $null
        evidence = [ordered]@{ dryRun = @($plan | Where-Object { $_.Trim() }) ; resolvesTo = $refs }
        action = [ordered]@{ type = 'claude-purge'; manual = $true; command = @('claude', 'purge', $p, '--yes'); note = 'Never --all.' }
    })
}

# ---------------------------------------------------------------- totals and output

Phase 'totals'
function SumOf($sel, [string]$field) { [int64](($sel | ForEach-Object { $_[$field] } | Where-Object { $_ } | Measure-Object -Sum).Sum) }
$byVerdict = [ordered]@{}
foreach ($v in 'safe', 'review', 'keep') {
    $sel = @($items | Where-Object { $_.verdict -eq $v })
    $byVerdict[$v] = [ordered]@{ count = $sel.Count; bytes = (SumOf $sel 'sizeBytes'); ramBytes = (SumOf $sel 'ramBytes') }
}
$byKind = [ordered]@{}
foreach ($k in 'session', 'worktree', 'worktree-target', 'target-trim', 'cargo-cache', 'project-cache', 'branch', 'repo-target', 'claude-data') {
    $sel = @($items | Where-Object { $_.kind -eq $k })
    $byKind[$k] = [ordered]@{ count = $sel.Count; bytes = (SumOf $sel 'sizeBytes'); ramBytes = (SumOf $sel 'ramBytes')
        safeCount = @($sel | Where-Object { $_.verdict -eq 'safe' }).Count; safeBytes = (SumOf @($sel | Where-Object { $_.verdict -eq 'safe' }) 'sizeBytes') }
}
$autoSafe = @($items | Where-Object { $_.verdict -eq 'safe' -and -not $_.action.manual })

$planHash = Get-PlanHash $items
Phase $null

$planObj = [ordered]@{
    schema = 'signal.sweep.plan/1'
    generatedAt = (Get-Date).ToString('o')
    host = $env:COMPUTERNAME
    root = $Root
    durationMs = $clock.ElapsedMilliseconds
    phases = @($phases)
    planHash = $planHash
    disk = $disk
    totals = [ordered]@{
        byVerdict = $byVerdict
        byKind = $byKind
        sessionRamBytes = (SumOf $items 'ramBytes')
        executable = [ordered]@{ count = $autoSafe.Count; bytes = (SumOf $autoSafe 'sizeBytes') }
    }
    items = @($items)
    warnings = @($warnings)
}

$text = ConvertTo-Json -InputObject $planObj -Depth 12
if ($Out) { [IO.File]::WriteAllText($Out, $text, (New-Object System.Text.UTF8Encoding $false)) }
# Compact for -Json (#118): the indented plan is 2.5x the size, and claude has to read all of it back.
if ($Json) { ConvertTo-Json -InputObject $planObj -Depth 12 -Compress; return }

# ---------------------------------------------------------------- readable summary

$gb = { param($b) Format-Bytes $b }
Write-Host ''
Write-Host ("SWEEP  {0}  |  {1} free of {2} on {3}  |  {4:N0} s" -f $planObj.host, (& $gb $disk.freeBytes), (& $gb $disk.totalBytes), $disk.drive, ($clock.ElapsedMilliseconds / 1000))
Write-Host ("  safe    {0,3} items  {1,10}   <- {2} can be swept here, {3} are desktop sessions to close" -f $byVerdict.safe.count, (& $gb $byVerdict.safe.bytes), $autoSafe.Count, ($byVerdict.safe.count - $autoSafe.Count)) -ForegroundColor Green
Write-Host ("  review  {0,3} items  {1,10}   <- work in them, you decide" -f $byVerdict.review.count, (& $gb $byVerdict.review.bytes)) -ForegroundColor Yellow
Write-Host ("  keep    {0,3} items  {1,10}" -f $byVerdict.keep.count, (& $gb $byVerdict.keep.bytes)) -ForegroundColor DarkGray
$idle = @($items | Where-Object { $_.kind -eq 'session' -and $_.verdict -eq 'safe' })
Write-Host ("  idle sessions on closed issues: {0}, holding {1} of RAM" -f $idle.Count, (& $gb (SumOf $idle 'ramBytes')))
foreach ($k in 'worktree', 'worktree-target', 'repo-target', 'target-trim', 'cargo-cache', 'project-cache', 'session', 'branch', 'claude-data') {
    $sel = @($items | Where-Object { $_.kind -eq $k } | Sort-Object @{ e = { @{ safe = 0; review = 1; keep = 2 }[$_.verdict] } }, @{ e = { -1 * [double]$(if ($_.sizeBytes) { $_.sizeBytes } elseif ($_.ramBytes) { $_.ramBytes } else { 0 }) } })
    if ($sel.Count -eq 0) { continue }
    Write-Host ''
    Write-Host "  $k" -ForegroundColor Cyan
    foreach ($i in $sel) {
        $color = @{ safe = 'Green'; review = 'Yellow'; keep = 'DarkGray' }[$i.verdict]
        $amount = $(if ($i.kind -eq 'session') { & $gb $i.ramBytes } else { & $gb $i.sizeBytes })
        $label = $i.label; if ($label.Length -gt 44) { $label = $label.Substring(0, 41) + '...' }
        Write-Host ("    {0,-7}{1,-46}{2,10}  {3}" -f $i.verdict, $label, $amount, $i.reason) -ForegroundColor $color
    }
}
Write-Host ''
Write-Host ("  took: " + (@($phases | ForEach-Object { '{0} {1:N1} s' -f $_.name, ($_.ms / 1000) }) -join ', ')) -ForegroundColor DarkGray
foreach ($w in $warnings) { Write-Host "  ! $w" -ForegroundColor Red }
if ($Out) { Write-Host ''; Write-Host "  plan: $Out  ($($planObj.planHash.Substring(0, 19))...)" }
