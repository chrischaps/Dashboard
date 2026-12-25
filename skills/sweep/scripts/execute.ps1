<#
.SYNOPSIS
  Sweep executor: removes only `safe` items from a SweepPlan, after re-checking each
  one against live state.

.DESCRIPTION
  An item runs only if the plan marked it safe, its action isn't manual, and a fresh
  check right now still says safe with the same HEAD. The one exception is build output the
  plan held at review (#321), a checkout's target/ or a cargo cache, whose only cost is a
  rebuild: it runs when named in -Ids or -IdsFile, never under -AllSafe, and only while the
  fresh check finds nothing that keeps it (a process, a session, a live lock). Worktrees go through
  `git worktree remove` (never --force, never rm -rf) and `git worktree prune`, after the
  git-ignored folder links inside (pnpm's junctions) are unlinked, since git follows them.
  Cargo caches, and each git-ignored target/ inside a worktree being removed, are
  deleted in parallel. So is each target/ of a checkout that stays, a worktree (#254, #349) or a main
  one (#350), each after one more look at sessions, processes and its last write as it starts; the
  checkout itself is never touched. Any of these
  folders that holds a file cargo didn't make (#348) stays, looked for again right before each delete.
  A target/ that stays only because it is recent can be trimmed (#352): its incremental/ folders go
  and nothing else in it, once nobody has written to it for a day, after the same last look.
  A cold Unity Library or node_modules (#353) is deleted the same way, after its own check. It is
  never safe, so only a name in -Ids or -IdsFile takes it. Desktop sessions are never touched; they're listed for the
  user to close. It never runs `claude purge`.

  A branch (#337) goes only at the commit the plan showed: `git update-ref -d` takes that commit
  locally, and on origin `git push --force-with-lease` does, so one that moves between the check
  and the delete stays. Right before each, the checkouts are read again, and the repo's open pull
  requests when they are -RepoTtlSeconds old. The report keeps each branch's name and commit, and
  the command that puts it back.

  With -Progress it rewrites a small JSON at that path as it goes (#303): the phase, how many
  items are settled of how many, the free space gained so far, and the item in hand. Signal
  reads it every second or two, so a long sweep shows what it is doing and a hung one shows
  where it stopped.

  With -UntilFreeGb (#351) it takes only safe build output, a checkout's target/ or a cargo cache,
  the one written longest ago first, one at a time. It reads the drive's free space after each
  delete and stops once that many GB are free. Each folder has its whole check right before its
  own delete, so one it never gets to costs nothing. Trims (#352) wait until every whole folder has
  had its turn. The report's `goal` says whether it got
  there. It never takes a worktree, a session or a branch, nor anything held at review, even named.

  It executes a plan only by its hash (#29): -PlanHash must be the hash the user saw, and
  the plan's items must still hash to it. A plan with one verdict or reason changed, by
  hand or by a model retyping it, is refused whole, before anything is checked or run.

  Right before each delete or remove (#302) it reads that worktree's own state fresh: its
  HEAD and lock (`git worktree list`), `git status` and commits, one process table, and the
  sessions in it. What belongs to the whole repo, its claim branches on origin and the state
  of its issues, is read once for all of that repo's worktrees and trusted for
  -RepoTtlSeconds (30 by default). The report's `phases` say how long each phase took and
  what it read.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File execute.ps1 -Plan plan.json -PlanHash sha256:... -AllSafe -Report report.json
  powershell -NoProfile -ExecutionPolicy Bypass -File execute.ps1 -Plan plan.json -PlanHash sha256:... -Ids 'cache:c:/users/chris/dev/target-45' -DryRun
  powershell -NoProfile -ExecutionPolicy Bypass -File execute.ps1 -Plan plan.json -PlanHash sha256:... -IdsFile ids.txt -Report report.json -Progress progress.json
  powershell -NoProfile -ExecutionPolicy Bypass -File execute.ps1 -Plan plan.json -PlanHash sha256:... -UntilFreeGb 150 -Report report.json
#>
# Strict, as inventory.ps1 is (#316).
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Plan,
    [Parameter(Mandatory = $true)][string]$PlanHash,
    [string[]]$Ids,
    # One id per line: ids are paths, which may hold the commas -Ids splits on (Signal uses this).
    [string]$IdsFile,
    # Every safe item but the branches: those are named in -Ids, or all taken with -AllBranches
    # (#337), as there can be hundreds and origin's are shared with other machines.
    [switch]$AllSafe,
    [switch]$AllBranches,
    # Stop once this many GB (1024^3) are free on the root's drive, safe build output oldest write
    # first (#351). Alone it may take any of the plan's; with -Ids or -IdsFile, only those.
    [double]$UntilFreeGb,
    [string]$Report,
    # Rewritten as the sweep goes (#303): result.schema.json, $defs.SweepProgress.
    [string]$Progress,
    [switch]$DryRun,
    [int]$Throttle = 6,
    # How long a repo's claims and issue states stay trusted once read, in phases 2 and 3 (#302).
    [int]$RepoTtlSeconds = 30
)

. (Join-Path $PSScriptRoot 'lib.ps1')
$clock = [Diagnostics.Stopwatch]::StartNew()
$startedAt = (Get-Date).ToString('o')

# Each phase's time goes in the report, with how many of each read it made (#302), as the
# inventory's phases do (#257). A new phase ends the one before it, so they add up to the run.
$phases = New-Object System.Collections.ArrayList
$phaseName = $null
$phaseStartMs = 0
$phaseReads = [ordered]@{}
function Phase([string]$Name) {
    $at = $clock.ElapsedMilliseconds
    if ($script:phaseName) { [void]$phases.Add([ordered]@{ name = $script:phaseName; ms = [int64]($at - $script:phaseStartMs); reads = $script:phaseReads }) }
    $script:phaseName = $Name
    $script:phaseStartMs = $at
    $script:phaseReads = [ordered]@{}
}
function Add-Read([string]$What) {
    if ($script:phaseReads.Contains($What)) { $script:phaseReads[$What]++ } else { $script:phaseReads[$What] = 1 }
}
# The reads that cost time, each counted where it's made.
function Read-ProcessTable { Add-Read 'processTables'; return Get-ProcessTable }
function Read-Sessions($Table) { Add-Read 'sessionLists'; return Get-ClaudeSessions $Table }
function Read-Claims([string]$RepoPath) { Add-Read 'claims'; return Get-Claims $RepoPath }
function Read-WorktreeList([string]$RepoPath) { Add-Read 'worktreeLists'; return @(Get-Worktrees $RepoPath) }
function Read-WorktreeGit($Wt, $Info) { Add-Read 'worktreeGit'; return Get-WorktreeGit $Wt $Info.defaultRef $Info.path -ForVerdict }

Phase 'plan'
$planObj = [IO.File]::ReadAllText($Plan, [Text.Encoding]::UTF8) | ConvertFrom-Json
$toGoal = $PSBoundParameters.ContainsKey('UntilFreeGb')
if ($toGoal) {
    if (-not ($UntilFreeGb -gt 0)) { throw '-UntilFreeGb takes a number of GB above 0.' }
    if ($AllBranches) { throw '-UntilFreeGb takes only build output, so -AllBranches has no place beside it.' }
    if (-not $Ids -and -not $IdsFile) { $AllSafe = $true }
}
if (-not $AllSafe -and -not $AllBranches -and -not $Ids -and -not $IdsFile) { throw 'Pass -AllSafe, -AllBranches, -Ids, -IdsFile or -UntilFreeGb.' }
$all = @($planObj.items | ForEach-Object { $_ })
function Say([string]$m, [string]$c = 'Gray') { Write-Host $m -ForegroundColor $c }

$recomputed = Get-PlanHash $all
if ($PlanHash -ne $planObj.planHash -or $recomputed -ne $planObj.planHash) {
    throw "Refusing the plan: asked for $PlanHash, the plan says $($planObj.planHash), and its items hash to $recomputed."
}
if ($env:SWEEP_TEST_AGENTS -or $env:SWEEP_TEST_ISSUES) { Say '  (test seams on: sessions and issue states come from SWEEP_TEST_* files)' 'Magenta' }

# `-File` passes `-Ids a,b` as one string, so split on commas too.
$Ids = @($Ids | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if ($IdsFile) { $Ids += @([IO.File]::ReadAllLines($IdsFile, [Text.Encoding]::UTF8) | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }
# A branch's id holds its name, and Fix and fix are two branches (#337).
$wanted = @($(if ($AllSafe -or $AllBranches) { $all | Where-Object { $_.verdict -eq 'safe' -and $(if ($_.kind -eq 'branch') { $AllBranches } else { $AllSafe }) } } else { $all | Where-Object { $(if ($_.kind -eq 'branch') { $Ids -ccontains $_.id } else { $Ids -contains $_.id }) } }))
if (-not $AllSafe -and -not $AllBranches) {
    foreach ($id in $Ids) { if (-not ($all | Where-Object { $_.id -eq $id })) { Say "  ! not in the plan: $id" 'Red' } }
}

# Taking a whole target/ takes its incremental/ too, so a trim asked for beside it is nothing more
# to do (#352). The target/'s result counts the bytes of both.
$goingWhole = @($wanted | Where-Object { $_.kind -in 'worktree-target', 'repo-target' } | ForEach-Object { $_.id })
$wanted = @($wanted | Where-Object {
    $covered = $_.kind -eq 'target-trim' -and $goingWhole -contains $_.evidence.targetId
    if ($covered) { Say "  $($_.label) goes with its target/, which was asked for too" }
    -not $covered
})
function Get-ItemBytes($Item) {
    if ($Item.kind -in 'worktree-target', 'repo-target' -and $Item.evidence.trimBytes) { return [int64]$Item.sizeBytes + [int64]$Item.evidence.trimBytes }
    return $Item.sizeBytes
}

# What a run to a goal may take (#351): build output the plan calls safe, and nothing on a yes.
$GoalKinds = @('worktree-target', 'repo-target', 'cargo-cache', 'target-trim')
function Test-GoalItem($Item) { return $Item.verdict -eq 'safe' -and -not $Item.action.manual -and $GoalKinds -contains $Item.kind }
if ($toGoal -and $AllSafe) { $wanted = @($wanted | Where-Object { Test-GoalItem $_ }) }

$results = New-Object System.Collections.ArrayList
# $CheckMs: of $Ms, how long the live re-check right before it took (#302), where there was one.
function Add-Result($Item, [string]$Outcome, [string]$Reason, [int64]$Ms = 0, $CheckMs = $null) {
    $row = [ordered]@{
        id = $Item.id; kind = $Item.kind; label = $Item.label; path = $Item.path
        outcome = $Outcome; reason = $Reason; sizeBytes = (Get-ItemBytes $Item); ramBytes = $Item.ramBytes; ms = $Ms
        checkMs = $(if ($null -ne $CheckMs) { [int64]$CheckMs } else { $null })
    }
    # What it takes to put a branch back (#337).
    if ($Item.kind -eq 'branch') {
        $row.branch = $Item.evidence.branch; $row.commit = $Item.evidence.head
        $row.restore = $(if ($Item.evidence.where -eq 'origin') { "git push origin $($Item.evidence.head):refs/heads/$($Item.evidence.branch)" } else { "git branch $($Item.evidence.branch) $($Item.evidence.head)" })
    }
    [void]$results.Add($row)
}

# ---------------------------------------------------------------- progress (#303)

# What Signal shows while this runs: rewritten at the start of each item, and every few seconds
# while a phase waits on its deletions, so a write older than a few minutes means it is stuck.
# Written beside the file and moved over it, so a reader never sees half of one. A write that
# fails is let go: progress must never stop a sweep, nor change what it does.
$prog = @{ phase = 'checking'; done = 0; total = 0; current = $null; wrote = [Diagnostics.Stopwatch]::StartNew() }
function Save-SweepProgress([switch]$IfDue) {
    if (-not $Progress) { return }
    if ($IfDue -and $prog.wrote.ElapsedMilliseconds -lt 5000) { return }
    try {
        $obj = [ordered]@{
            schema = 'signal.sweep.progress/1'
            at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
            phase = $prog.phase
            done = $results.Count
            total = $wanted.Count
            step = [ordered]@{ done = $prog.done; total = $prog.total }
            freedBytes = [int64]((Get-DiskInfo $planObj.root).freeBytes - $diskBefore.freeBytes)
            current = $prog.current
        }
        $tmp = "$Progress.tmp"
        [IO.File]::WriteAllText($tmp, (ConvertTo-Json -InputObject $obj -Depth 4 -Compress), (New-Object System.Text.UTF8Encoding $false))
        # No backup: [NullString], as PowerShell hands a .NET string parameter '' for $null.
        if (Test-Path -LiteralPath $Progress) { [IO.File]::Replace($tmp, $Progress, [NullString]::Value) } else { [IO.File]::Move($tmp, $Progress) }
    }
    catch { }
    $prog.wrote.Restart()
}
# A phase begins: its own count starts again.
function Start-SweepPhase([string]$Phase, [int]$Total) {
    $prog.phase = $Phase; $prog.done = 0; $prog.total = $Total; $prog.current = $null
    Save-SweepProgress
}
# The item in hand, and how many of the phase's came before it.
function Step-SweepProgress([int]$Done, [AllowNull()][string]$Current) {
    $prog.done = $Done; $prog.current = $Current
    Save-SweepProgress
}
# Waits on a deletion running in the pool, writing every few seconds that it still is.
function Wait-SweepJob($Handle) {
    while (-not $Handle.IsCompleted) { Start-Sleep -Milliseconds 500; Save-SweepProgress -IfDue }
}

# ---------------------------------------------------------------- phase 1: re-check

Phase 're-check'
$diskBefore = Get-DiskInfo $planObj.root
Start-SweepPhase 'checking' $wanted.Count
$table = Read-ProcessTable
$sessionRead = Read-Sessions $table
$repoCache = @{}; $claimCache = @{}; $issueCache = @{}; $wtCache = @{}

function Get-Fresh([string]$RepoPath) {
    $k = ConvertTo-NormPath $RepoPath
    if (-not $repoCache.ContainsKey($k)) {
        $info = Get-RepoInfo $RepoPath
        if ($info.defaultRef -and -not $DryRun) {
            [void](Invoke-Git $RepoPath @('fetch', '--quiet', 'origin', ($info.defaultRef -replace '^origin/', '')))
        }
        $repoCache[$k] = $info
        $claimCache[$k] = Read-Claims $RepoPath
        $wtCache[$k] = @(Read-WorktreeList $RepoPath)
    }
    return $k
}

# The issue a worktree is tied to, read once in phase 1, and again with its repo's claims
# once they are $RepoTtlSeconds old (Update-RepoReads).
function Get-LiveIssue([string]$K, $Info, $N) {
    if (-not $N) { return $null }
    if (-not $issueCache.ContainsKey("$K#$N")) {
        Add-Read 'issueReads'
        $st = Get-IssueStates $Info.owner $Info.name @($N)
        $issueCache["$K#$N"] = $(if ($st.ContainsKey($N)) { $st[$N] } else { $null })
    }
    return $issueCache["$K#$N"]
}

# What belongs to a whole repo, read once for all of its worktrees in phases 2 and 3 (#302):
# its claim branches on origin, and the state of every issue this sweep has read in it, in one
# call. It is read again once it is $RepoTtlSeconds old, and always on a repo's first worktree
# there, so neither is ever older than that at a delete. A read that fails leaves the claims
# unknown, or the issue unread, and the verdict rules skip whatever needed them.
$repoReadAt = @{}
function Update-RepoReads([string]$K, [string]$RepoPath) {
    if ($repoReadAt.ContainsKey($K) -and ($clock.ElapsedMilliseconds - $repoReadAt[$K]) -lt ($RepoTtlSeconds * 1000)) { return }
    $info = $repoCache[$K]
    $claimCache[$K] = Read-Claims $RepoPath
    $nums = @($issueCache.Keys | Where-Object { $_.StartsWith("$K#") } | ForEach-Object { $_.Substring($K.Length + 1) } |
        Where-Object { $_ -match '^\d+$' } | ForEach-Object { [int]$_ })
    if ($nums.Count) {
        Add-Read 'issueReads'
        $read = Read-IssueStates $info.owner $info.name $nums
        foreach ($n in $nums) { $issueCache["$K#$n"] = $(if ($read.States.ContainsKey($n)) { $read.States[$n] } else { $null }) }
    }
    $repoReadAt[$K] = $clock.ElapsedMilliseconds
}

# Whether a merged pull request's head is this HEAD (#300), read live and only when it matters:
# the issue is closed and git finds commits that aren't in the default branch. Read once per
# HEAD per sweep: a pull request that merged stays merged, and a new HEAD is a new read.
$mergedCache = @{}
function Get-LiveMergedPr([string]$K, $Info, $Git, $Issue) {
    if (-not ($Git.unmergedCount -gt 0 -and $Git.head -and $Issue -and $Issue.closed)) { return [pscustomobject]@{ pr = $null; known = $null } }
    $key = "$K@$($Git.head)"
    if (-not $mergedCache.ContainsKey($key)) {
        Add-Read 'mergedPrReads'
        $read = Read-MergedPullRequests $Info.owner $Info.name @($Git.head)
        $pr = $null
        if ($read.Merged.ContainsKey($Git.head)) {
            $m = $read.Merged[$Git.head]
            $pr = [ordered]@{ number = $m.number; headRefOid = $Git.head; baseRefName = $m.baseRefName; mergedAt = $m.mergedAt }
        }
        $mergedCache[$key] = [pscustomobject]@{ pr = $pr; known = (-not $read.Failure) }
    }
    return $mergedCache[$key]
}

# What Get-WorktreeVerdict reads about one worktree, from live state. The process table is read
# last, so a lock's pid is checked as close to the unlock in phase 3 as it can be (#256). With
# -Fresh (right before a delete or remove) the sessions are read from that same table, once,
# so the sessions in this worktree are as new as its lock and processes (#302).
function Get-LiveWorktreeFacts([string]$K, $Wt, [switch]$Fresh) {
    $info = $repoCache[$K]
    $git = Read-WorktreeGit $Wt $info
    $n = Get-WorktreeIssueNumber $Wt
    $claims = $claimCache[$K]
    $issue = Get-LiveIssue $K $info $n
    $merged = Get-LiveMergedPr $K $info $git $issue
    $liveTable = Read-ProcessTable
    if ($Fresh) { $script:sessionRead = Read-Sessions $liveTable }
    return [pscustomobject]@{
        locked = $Wt.locked; lock = (Get-WorktreeLock $Wt $liveTable); prunable = $Wt.prunable; git = $git; issueNumber = $n; issue = $issue
        claimsKnown = ($null -ne $claims); claim = $(if ($claims -and $n -and $claims.ContainsKey($n)) { $claims[$n] } else { $null })
        sessionsKnown = (-not $script:sessionRead.Failure)
        liveSessions = @(Get-SessionsIn $Wt.path $script:sessionRead.Sessions); defaultRef = $info.defaultRef
        usedBy = @(Get-ProcessesUsing $liveTable $Wt.path)
        mergedPr = $merged.pr; mergedPrKnown = $merged.known
    }
}

# Re-derives a worktree's verdict from live state. Returns $null when it is still safe,
# or the reason it no longer is. -Quick is the check right before a remove (#302): the repo's
# claims and issue states as Update-RepoReads keeps them, and everything about this worktree
# read again now: `git worktree list` for its HEAD and lock, its git state, one process table,
# and the sessions in it.
function Test-WorktreeStillSafe($Item, [switch]$Quick) {
    $ev = $Item.evidence
    $k = Get-Fresh $ev.repoPath
    if ($Quick) {
        Update-RepoReads $k $ev.repoPath
        $wtCache[$k] = @(Read-WorktreeList $ev.repoPath)
    }
    $wt = $wtCache[$k] | Where-Object { (ConvertTo-NormPath $_.path) -eq (ConvertTo-NormPath $Item.path) } | Select-Object -First 1
    if (-not $wt) { return 'It is no longer a worktree of its repo.' }
    $e = Get-LiveWorktreeFacts $k $wt -Fresh:$Quick
    $vr = Get-WorktreeVerdict $e
    if ($vr[0] -ne 'safe') { return "Now $($vr[0]): $($vr[1])" }
    # Only the lock the plan showed, and called dead, is ever cleared.
    if ($wt.locked -and $wt.lockReason -cne $ev.lockReason) { return "It was locked since the plan: $($wt.lockReason)" }
    if ($Item.kind -eq 'worktree' -and $e.git.exists -and $wt.head -ne $ev.head) { return "HEAD moved since the plan ($($ev.head.Substring(0,8)) -> $($wt.head.Substring(0,8)))." }
    return $null
}

# Every worktree and main checkout under the root, read live, for what a cache was built from
# (#300). Worktree facts are read only for the worktrees a cache names.
$cachePlaces = $null
function Get-LiveCachePlaces {
    if ($null -eq $script:cachePlaces) {
        $places = New-Object System.Collections.ArrayList
        foreach ($rp in (Get-MainRepos $planObj.root)) {
            $k = Get-Fresh $rp
            [void]$places.Add([pscustomobject]@{ path = $rp; kind = 'repo'; label = (Get-RepoLabel $rp $planObj.root); facts = $null; key = $k; wt = $null })
            foreach ($wt in $wtCache[$k]) {
                if ($wt.bare) { continue }
                [void]$places.Add([pscustomobject]@{ path = $wt.path; kind = 'worktree'; label = (Split-Path -Leaf $wt.path); facts = $null; key = $k; wt = $wt })
            }
        }
        $script:cachePlaces = @($places)
    }
    return $script:cachePlaces
}

# -Quick is the check right before a delete in a run to a goal (#351), which nobody is watching: the
# facts of the worktrees it was built for are read again, and a write since the plan stops it.
function Test-CacheStillSafe($Item, [switch]$Quick, [switch]$ByYes) {
    $p = $Item.path
    if ((ConvertTo-NormPath (Split-Path -Parent $p)) -ne (ConvertTo-NormPath $planObj.root) -or (Split-Path -Leaf $p) -notlike 'target-*') {
        return 'Not a target-* folder directly under the root; refusing.'
    }
    if (-not (Test-Path -LiteralPath $p -PathType Container)) { return 'Already gone.' }
    # The name and place prove nothing (#326), and a plan can be forged.
    $not = Get-NotCargoCacheReason $p
    if ($not) { return "$not; refusing." }
    $owners = @(Resolve-CacheOwners (Get-CacheSources $p) (Get-LiveCachePlaces))
    foreach ($o in $owners) {
        if ($o.kind -ne 'worktree') { continue }
        $place = Get-LiveCachePlaces | Where-Object { $_.kind -eq 'worktree' -and (ConvertTo-NormPath $_.path) -eq (ConvertTo-NormPath $o.path) } | Select-Object -First 1
        if ($Quick) { Update-RepoReads $place.key $repoCache[$place.key].path }
        $o.facts = Get-LiveWorktreeFacts $place.key $place.wt -Fresh:$Quick
    }
    $last = Get-BuildLastWrite $p
    if ($Quick) { $why = Get-WrittenSincePlan $Item ([DateTimeOffset]$last); if ($why) { return $why } }
    $e = [pscustomobject]@{ usedBy = @(Get-ProcessesUsing (Read-ProcessTable) $p); hoursSinceWrite = ((Get-Date) - $last).TotalHours; owners = $owners; foreign = (Get-ForeignFiles $p) }
    $vr = Get-CacheVerdict $e
    if (-not (Test-LiveVerdictRuns $vr[0] -ByYes:$ByYes)) { return "Now $($vr[0]): $($vr[1])" }
    return $null
}

# A target/ of a checkout that stays, a worktree's (#254) or a main one's (#350). Whatever the plan's
# path and evidence say, it must be one that the inventory's own search finds, live: the target/ at
# the checkout's root, or a git-ignored one beside a tracked Cargo.toml (#349). The checkout must be
# one too: a linked worktree that git lists for this repo, or a main checkout under the root. And an
# item is only ever tried as its own kind, so a forged plan can't pass a main checkout's off as a
# worktree's, nor aim the deletion anywhere else. A trim (#352) goes through all of the same, and says
# which kind of checkout it is in by whether its evidence names a worktree.
function Test-TargetStillSafe($Item, [switch]$Quick, [switch]$ByYes) {
    $ev = $Item.evidence
    if (-not $ev.repoPath -or (Split-Path -Leaf $Item.path) -ne 'target') { return 'Not a target/ folder; refusing.' }
    if ($Item.kind -eq 'repo-target' -or ($Item.kind -eq 'target-trim' -and -not $ev.worktreePath)) { return Test-MainTargetStillSafe $Item -ByYes:$ByYes }
    $k = Get-Fresh $ev.repoPath
    if ($Quick) {
        Update-RepoReads $k $ev.repoPath
        $wtCache[$k] = @(Read-WorktreeList $ev.repoPath)
    }
    # The worktree that holds it: the deepest, should one be inside another.
    $wt = $wtCache[$k] | Where-Object { Test-PathWithin $Item.path $_.path } | Sort-Object { (ConvertTo-NormPath $_.path).Length } -Descending | Select-Object -First 1
    if (-not $wt) { return 'Not a target/ of a linked worktree of its repo; refusing.' }
    $found = Find-LiveTarget $Item $wt.path
    if ($found.why) { return $found.why }
    # The same facts the worktree's own verdict reads (#277): whether it is still safe to remove
    # decides whether a target/ written this week may go.
    $e = Get-LiveWorktreeFacts $k $wt -Fresh:$Quick
    $e | Add-Member -NotePropertyName worktreeSafe -NotePropertyValue ((Get-WorktreeVerdict $e)[0] -eq 'safe')
    $why = Test-TargetVerdictHolds $Item $e $found.facts $wt.head -ByYes:$ByYes
    if ($why) { return $why }
    # Only the lock the plan showed, and called dead, is passed over (#256).
    if ($wt.locked -and $wt.lockReason -cne $ev.lockReason) { return "It was locked since the plan: $($wt.lockReason)" }
    return $null
}

# A main checkout's (#350). It has no claim, issue or lock to read, so every look at it is a whole
# one: its worktrees, whose sessions aren't its own, one process table, and the sessions.
function Test-MainTargetStillSafe($Item, [switch]$ByYes) {
    $repo = Get-MainRepos $planObj.root | Where-Object { (ConvertTo-NormPath $_) -eq (ConvertTo-NormPath $Item.evidence.repoPath) } | Select-Object -First 1
    if (-not $repo) { return "Not a target/ of a main checkout under $($planObj.root); refusing." }
    $found = Find-LiveTarget $Item $repo
    if ($found.why) { return $found.why }
    $worktrees = @(Read-WorktreeList $repo | ForEach-Object { $_.path })
    $liveTable = Read-ProcessTable
    $e = Get-MainCheckoutFacts $repo $worktrees $liveTable (Read-Sessions $liveTable)
    return Test-TargetVerdictHolds $Item $e $found.facts $e.head -ByYes:$ByYes
}

# The live facts of the target/ an item names in a checkout, or why there are none.
function Find-LiveTarget($Item, [string]$Checkout) {
    if (-not (Test-Path -LiteralPath $Item.path)) { return [pscustomobject]@{ why = 'Already gone.'; facts = $null } }
    $found = @(Get-RepoTargets $Checkout | Where-Object { (ConvertTo-NormPath $_.path) -eq (ConvertTo-NormPath $Item.path) }) | Select-Object -First 1
    if (-not $found) { return [pscustomobject]@{ why = "Not a target/ that git ignores beside a Cargo.toml it tracks in $(Split-Path -Leaf $Checkout); refusing."; facts = $null } }
    $t = Get-TargetFacts $Checkout $found
    return [pscustomobject]@{ why = $(if ($t) { $null } else { 'Already gone.' }); facts = $t }
}

# The one rule on live facts, and what the plan showed that has to be as it was.
function Test-TargetVerdictHolds($Item, $E, $T, [string]$Head, [switch]$ByYes) {
    $trim = $Item.kind -eq 'target-trim'
    if ($trim -and -not @(Get-IncrementalFolders $Item.path).Count) { return 'Already gone.' }
    $vr = $(if ($trim) { Get-TrimVerdict $E $T } else { Get-TargetVerdict $E $T })
    # A yes accepts a rebuild's cost (#321), not a delete under a build nobody could look for (#325).
    if ($vr[0] -ne 'keep' -and -not $E.sessionsKnown) { return "Now review: $SessionsUnread" }
    if (-not (Test-LiveVerdictRuns $vr[0] -ByYes:$ByYes)) { return "Now $($vr[0]): $($vr[1])" }
    if ($Head -ne "$($Item.evidence.head)") {
        $short = { param([string]$h) if ($h) { $h.Substring(0, [math]::Min(8, $h.Length)) } else { 'none' } }
        return "HEAD moved since the plan, so someone is working here ($(& $short $Item.evidence.head) -> $(& $short $Head))."
    }
    # A build that began since the plan stops the delete however the rule reads (#350): a closed
    # issue's target/ and one run by a yes may both be fresh, so their verdict says nothing about it.
    return Get-WrittenSincePlan $Item ([DateTimeOffset]::Parse($T.lastWriteAt, [Globalization.CultureInfo]::InvariantCulture))
}

# When the plan says a folder was last written, or $null when it doesn't.
function Get-PlannedWrite($Item) {
    $planned = $Item.evidence.lastWriteAt
    $at = [DateTimeOffset]::MinValue
    if ($planned -is [datetime]) { return [DateTimeOffset]$planned }
    if ([DateTimeOffset]::TryParse("$planned", [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$at)) { return $at }
    return $null
}
function Get-WrittenSincePlan($Item, [DateTimeOffset]$Last) {
    $at = Get-PlannedWrite $Item
    if ($null -eq $at) { return "The plan doesn't say when it was last written, so a write since then couldn't be seen." }
    if ($Last -gt $at) { return "Written since the plan ($($Last.LocalDateTime.ToString('HH:mm:ss'))), so someone may be using it." }
    return $null
}

# A cold Unity Library or node_modules (#353). Everything the plan says of it is read again from
# disk: that it is one, under the root and reached through no link, that nothing uses it, and
# that it still hasn't been written for 60 days. Its live verdict is review at best, so without
# a yes it never goes, whatever a plan calls it. The last write is read once more at the end, since
# reading the processes and sessions takes long enough for an install to begin (#360).
function Test-ProjectCacheMayGo($Item, [switch]$ByYes) {
    $p = [string]$Item.path
    $top = [IO.Path]::GetFullPath($planObj.root).TrimEnd('\')
    if ($p -match '[. ]$' -or $p -ne [IO.Path]::GetFullPath($p) -or -not (Test-PathWithin $p $top) -or $p -eq $top) { return 'Not a plain path under the root; refusing.' }
    for ($d = Split-Path -Parent $p; (ConvertTo-NormPath $d) -ne (ConvertTo-NormPath $top); $d = Split-Path -Parent $d) {
        if ([IO.Directory]::Exists($d) -and ([IO.File]::GetAttributes($d) -band [IO.FileAttributes]::ReparsePoint)) { return "$d is a link, so it is somewhere else; refusing." }
    }
    if (-not [IO.Directory]::Exists($p)) { return 'Already gone.' }
    $f = Get-ProjectCacheFacts $p
    if (-not $f.cache) { return "$($f.why); refusing." }
    $table = Read-ProcessTable
    $use = Get-ProjectCacheUse $f $table (Read-Sessions $table)
    $vr = Get-ProjectCacheVerdict $f $use
    if ($vr[0] -ne 'keep' -and -not $use.sessionsKnown) { return "Now review: $SessionsUnread" }
    if (-not (Test-LiveVerdictRuns $vr[0] -ByYes:$ByYes)) { return "Now $($vr[0]): $($vr[1])" }
    return Get-WrittenSincePlan $Item ([DateTimeOffset](Get-LastWrite $p))
}

# Git for Windows walks into a junction as if it were a folder (#206): `git worktree remove`
# deletes what a junction points at, wherever that is, and stops at the first one left
# dangling. pnpm's node_modules is made of them: it deletes .pnpm/@babel+code-frame, then
# fails on .pnpm/@babel+core/node_modules/@babel/code-frame, which pointed there, with
# "Directory not empty", after the worktree's .git is already gone. So before git runs,
# each folder link in the worktree that git ignores is unlinked, the link alone and never
# what it points at. Returns $null when none is left, or why git must not run.
function Remove-IgnoredLinks([string]$Dir) {
    $long = '\\?\' + [IO.Path]::GetFullPath($Dir).TrimEnd('\')
    $links = New-Object System.Collections.ArrayList
    $stack = New-Object System.Collections.Stack
    try {
        $stack.Push((New-Object IO.DirectoryInfo $long))
        while ($stack.Count) {
            foreach ($c in $stack.Pop().EnumerateDirectories()) {
                if ($c.Attributes -band [IO.FileAttributes]::ReparsePoint) { [void]$links.Add($c.FullName) }
                else { $stack.Push($c) }
            }
        }
    }
    catch { return "Could not look for links in it: $($_.Exception.Message)" }
    if (-not $links.Count) { return $null }
    $rel = @{}
    foreach ($l in $links) { $rel[$l.Substring($long.Length + 1).Replace('\', '/')] = $l }
    $ignored = @{}
    $names = @($rel.Keys)
    for ($at = 0; $at -lt $names.Count; $at += 100) {
        $chunk = $names[$at..([math]::Min($at + 99, $names.Count - 1))]
        foreach ($p in (Invoke-Git $Dir (@('check-ignore', '--') + $chunk)).Out) { $ignored["$p"] = $true }
    }
    $kept = @($names | Where-Object { -not $ignored.ContainsKey($_) } | Sort-Object)
    if ($kept.Count) { return "It holds $($kept.Count) link(s) git doesn't ignore, which git worktree remove would follow: $(($kept | Select-Object -First 3) -join ', ')." }
    foreach ($p in $names) {
        try { [IO.Directory]::Delete($rel[$p], $false) }
        catch { return "Could not unlink $p : $($_.Exception.Message)" }
    }
    return $null
}

# What is still in a folder git couldn't remove, so a failure names what blocks it.
function Get-Leftovers([string]$Dir) {
    $names = @(Get-ChildItem -LiteralPath $Dir -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.Name } | Sort-Object)
    if (-not $names.Count) { return '' }
    $more = $(if ($names.Count -gt 5) { " and $($names.Count - 5) more" } else { '' })
    $orphan = $(if ($names -notcontains '.git') { ' Its .git is gone, so it is no longer a worktree.' } else { '' })
    return " Still in it: $(($names | Select-Object -First 5) -join ', ')$more.$orphan"
}

# $Read is what Read-Sessions gave: phase 1's, and one read right before the stop (#325).
function Test-SessionStillSafe($Item, $Read) {
    if (-not $Item.evidence.sessionId) { return 'The plan holds no id for this session.' }
    if ($Read.Failure) { return "Couldn't read Claude sessions, so it is left running: $($Read.Failure)" }
    $s = $Read.Sessions | Where-Object { $_.sessionId -eq $Item.evidence.sessionId } | Select-Object -First 1
    if (-not $s) { return 'The session has already ended.' }
    # Only a session known to be idle and known to be a background one is ever stopped (#241).
    if ($s.status -eq 'unknown') { return 'Its status is unknown, so it is left running.' }
    if ($s.status -ne 'idle') { return "The session is $($s.status) now." }
    if ($s.kind -eq 'interactive') { return 'A desktop session; close it in the Claude app.' }
    if ($s.kind -eq 'unknown') { return "Its kind is unknown, so it can't be told from a desktop session." }
    return $null
}

# Branches (#337). What belongs to a whole repo is read once for all of its branches, and again
# once it is $RepoTtlSeconds old: its pull requests, and its branches on origin. Which merged pull
# request has a commit as its head is asked once per commit, since that can't change. What a
# checkout holds is read every time, in every clone of the repo for a branch on origin.
$branchReads = @{}; $shaPulls = @{}; $namePulls = New-NameMap; $cloneCache = $null
function Get-ClonesOf($Info) {
    if ($null -eq $script:cloneCache) { $script:cloneCache = @(Get-MainRepos $planObj.root | ForEach-Object { Get-RepoInfo $_ }) }
    return @(@($Info.path) + @($script:cloneCache | Where-Object { $_.owner -eq $Info.owner -and $_.name -eq $Info.name } | ForEach-Object { $_.path }) | Select-Object -Unique)
}
function Get-BranchReads([string]$K, $Info) {
    $r = $branchReads[$K]
    if ($r -and ($clock.ElapsedMilliseconds - $r.at) -lt ($RepoTtlSeconds * 1000)) { return $r }
    Add-Read 'openPrReads'
    $pulls = Read-RepoPulls $Info.owner $Info.name
    $branchReads[$K] = [pscustomobject]@{ at = $clock.ElapsedMilliseconds; pulls = $pulls; origin = $(if ($pulls.Mine) { Get-OriginBranches $Info.path } else { $null }) }
    return $branchReads[$K]
}
function Read-ShaPulls($Info, [string[]]$Shas, [string]$DefaultBranch) {
    $new = @($Shas | Where-Object { $_ -and -not $shaPulls.ContainsKey("$($Info.owner)/$($Info.name)@$_") })
    if (-not $new.Count) { return }
    Add-Read 'mergedPrReads'
    $read = Read-MergedPullRequests $Info.owner $Info.name $new $DefaultBranch
    foreach ($s in $new) {
        # One that couldn't be read is asked again next time.
        if ($read.Merged.ContainsKey($s) -or -not $read.Failure) { $shaPulls["$($Info.owner)/$($Info.name)@$s"] = $read }
    }
}

# Every wanted branch's commit in one question a repo, before each is checked in turn.
function Read-WantedBranches($Items) {
    foreach ($g in @($Items | Where-Object { $_.kind -eq 'branch' -and $_.evidence.repoPath } | Group-Object { ConvertTo-NormPath $_.evidence.repoPath })) {
        $k = Get-Fresh $g.Group[0].evidence.repoPath
        $info = $repoCache[$k]
        if (-not $info.owner) { continue }
        $pulls = (Get-BranchReads $k $info).pulls
        if (-not $pulls.Failure) { Read-ShaPulls $info @($g.Group | ForEach-Object { [string]$_.evidence.head }) $pulls.DefaultBranch }
    }
}

# Returns $null when the branch may still go, or why not. Only its name, its place and the commit
# the plan showed come from the plan, and a forged one gains nothing: the id has to say the same,
# the commit has to be the live tip, and the verdict is worked out again from live state.
function Test-BranchStillSafe($Item) {
    $ev = $Item.evidence
    if (-not $ev.repoPath -or $ev.where -cnotin 'local', 'origin' -or -not $ev.branch -or $ev.head -cnotmatch '^[0-9a-f]{40}$') { return 'The plan names no branch and commit for it; refusing.' }
    $k = Get-Fresh $ev.repoPath
    $info = $repoCache[$k]
    if (-not $info.owner) { return "Its repo isn't on GitHub, so no pull request can prove it merged." }
    if ((Get-BranchId $ev.where $info $ev.branch) -cne $Item.id) { return "Its id names another branch than its evidence does; refusing." }
    $reads = Get-BranchReads $k $info
    $pulls = $reads.pulls
    if ($pulls.Failure) { return "Now review: couldn't read its pull requests from GitHub: $($pulls.Failure)" }
    $clones = @($info.path)
    if ($ev.where -eq 'origin') {
        if (-not $pulls.Mine) { return "$($info.owner)/$($info.name) isn't this account's repo; refusing." }
        # `git push origin` goes to the push URL, which can be set to another repo than the one read.
        $push = Invoke-Git $info.path @('remote', 'get-url', '--push', '--all', 'origin')
        if ($push.Code -ne 0 -or -not $push.Out.Count) { return "Couldn't read where origin pushes to." }
        foreach ($u in $push.Out) {
            if ($u -notmatch 'github\.com[:/]([^/]+)/(.+?)(\.git)?/?$' -or $Matches[1] -ne $info.owner -or $Matches[2] -ne $info.name) { return "origin pushes to $u, not to $($info.owner)/$($info.name); refusing." }
        }
        $clones = @(Get-ClonesOf $info)
        $tips = $reads.origin
    }
    else { $tips = Get-LocalBranches $info.path }
    if ($null -eq $tips) { return "Couldn't list the branches there." }
    if (-not $tips.ContainsKey($ev.branch)) { return 'Already gone.' }
    $tip = $tips[$ev.branch]
    if ($tip -cne $ev.head) { return "It moved since the plan ($($ev.head.Substring(0,8)) -> $($tip.Substring(0,8)))." }
    Add-Read 'checkouts'
    $held = Get-HeldInClones $clones
    Read-ShaPulls $info @($tip) $pulls.DefaultBranch
    $bySha = $shaPulls["$($info.owner)/$($info.name)@$tip"]
    $byName = $null
    if ($bySha -and -not $bySha.Merged.ContainsKey($tip)) {
        $nk = "$k@$($ev.branch)"
        if (-not $namePulls.ContainsKey($nk)) { Add-Read 'mergedPrReads'; $namePulls[$nk] = Read-MergedByName $info.owner $info.name @($ev.branch) $pulls.DefaultBranch }
        $byName = $namePulls[$nk]
    }
    $vr = Get-BranchVerdict (Get-BranchFacts $ev.where $info $ev.branch $tip $held $pulls $bySha $byName)
    if ($vr[0] -ne 'safe') { return "Now $($vr[0]): $($vr[1])" }
    return $null
}

# Deletes one branch at one commit. git itself compares the commit as it deletes, on origin too.
# Returns the exit code and what git said.
function Remove-Branch($Ev) {
    $ref = "refs/heads/$($Ev.branch)"
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    # Nobody is there to answer a sign-in prompt.
    $asks = @{ GIT_TERMINAL_PROMPT = $env:GIT_TERMINAL_PROMPT; GCM_INTERACTIVE = $env:GCM_INTERACTIVE }
    $env:GIT_TERMINAL_PROMPT = '0'; $env:GCM_INTERACTIVE = 'never'
    try {
        if ($Ev.where -eq 'origin') { $out = & git -C $Ev.repoPath push "--force-with-lease=${ref}:$($Ev.head)" origin ":$ref" 2>&1 }
        else { $out = & git -C $Ev.repoPath update-ref --no-deref -d $ref $Ev.head 2>&1 }
        $code = $LASTEXITCODE
    }
    finally {
        foreach ($k in $asks.Keys) { [Environment]::SetEnvironmentVariable($k, $asks[$k]) }
        $ErrorActionPreference = $prev
    }
    return [pscustomobject]@{ Code = $code; Said = (Format-ReadCause ((@($out | ForEach-Object { "$_" })) -join ' ')) }
}

if ($toGoal) { Say ("SWEEP {0} - until {1} are free, oldest of {2} build folder(s) first" -f $(if ($DryRun) { '(dry run)' } else { '' }), (Format-Bytes ([int64]($UntilFreeGb * 1GB))), $wanted.Count) 'Cyan' }
else { Say ("SWEEP {0} - re-checking {1} item(s) against live state" -f $(if ($DryRun) { '(dry run)' } else { '' }), $wanted.Count) 'Cyan' }
$approved = New-Object System.Collections.ArrayList
$stepN = 0
Read-WantedBranches @($wanted | Where-Object { $_.verdict -eq 'safe' })
foreach ($i in $wanted) {
    Step-SweepProgress ($stepN++) $i.label
    # Review build output, or a cold project cache, runs only by name, never under -AllSafe (#321, #353).
    $byYes = Test-SweepByYes $i
    if ($toGoal -and -not (Test-GoalItem $i)) { Add-Result $i 'refused' "A run to a free-space goal takes only build output the plan calls safe; this is a $($i.kind) at $($i.verdict)."; continue }
    if ($i.verdict -ne 'safe' -and -not $byYes) { Add-Result $i 'refused' "The plan marked it $($i.verdict): $($i.reason)"; continue }
    if ($i.action.manual) { Add-Result $i 'manual' $i.action.note; continue }
    # Checked once, right before its delete: most may never be reached (#351).
    if ($toGoal) { [void]$approved.Add($i); continue }
    $why = $(switch ($i.kind) {
        'worktree'    { Test-WorktreeStillSafe $i }
        'worktree-target' { Test-TargetStillSafe $i -ByYes:$byYes }
        'repo-target' { Test-TargetStillSafe $i -ByYes:$byYes }
        'target-trim' { Test-TargetStillSafe $i }
        'cargo-cache' { Test-CacheStillSafe $i -ByYes:$byYes }
        'project-cache' { Test-ProjectCacheMayGo $i -ByYes:$byYes }
        'session'     { Test-SessionStillSafe $i $sessionRead }
        'branch'      { Test-BranchStillSafe $i }
        default       { "Sweep doesn't execute $($i.kind) items." }
    })
    if ($why) { Add-Result $i 'skipped' $why; Say "  skip  $($i.label): $why" 'Yellow' }
    else { [void]$approved.Add($i) }
}
if ($sessionRead.Failure) { Say "  ! couldn't read Claude sessions, so nothing one may be using is touched: $($sessionRead.Failure)" 'Red' }
if (-not $toGoal) { Say ("  {0} still safe, {1} manual, {2} dropped" -f $approved.Count, @($results | Where-Object { $_.outcome -eq 'manual' }).Count, @($results | Where-Object { $_.outcome -ne 'manual' }).Count) }

# Only ids, kind and status are wanted here, so no process table (and no RAM figures).
function Read-SessionsNow { return Read-Sessions @{ ById = @{} } }
function Find-Session($Read, [string]$SessionId) { $Read.Sessions | Where-Object { $_.sessionId -eq $SessionId } | Select-Object -First 1 }

# Deletes $long, the \\?\ form of a path, and nothing beside it (#326). No cmd, which splits
# a path at its & and expands its %NAME%, and so deleted a sibling. No robocopy /MIR either:
# it went through a junction in the folder it cleared, whatever /XJ says, and emptied what the
# junction pointed at. Directory.Delete takes long paths, and unlinks a junction (#206) though
# it then throws, so a pass can leave the folders above one: the next takes those. Between
# passes the read-only files left, which it won't delete, are made writable.
# $longs are the folders to delete: $dir itself, or for a trim (#352) the incremental/ folders in it.
# Deleting one marks the folder above it as written now, and the target/ would then wait another
# week to go whole. So a trim puts that time back. A build that started meanwhile still shows, by
# what it writes in deps/.
$remover = {
    param($dir, [string[]]$longs, [bool]$trim)
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $link = [IO.FileAttributes]::ReparsePoint
    foreach ($long in $longs) {
        $above = [IO.Path]::GetDirectoryName($long)
        $aboveAt = [IO.Directory]::GetLastWriteTimeUtc($above)
        for ($pass = 1; $pass -le 3 -and [IO.Directory]::Exists($long); $pass++) {
            try {
                $top = New-Object IO.DirectoryInfo $long
                if ($top.Attributes -band $link) { [IO.Directory]::Delete($long, $false); break }
                if ($pass -gt 1) {
                    $stack = New-Object System.Collections.Stack
                    $stack.Push($top)
                    while ($stack.Count) {
                        foreach ($e in $stack.Pop().GetFileSystemInfos()) {
                            if ($e.Attributes -band $link) { continue }
                            if ($e.Attributes -band [IO.FileAttributes]::ReadOnly) { try { [IO.File]::SetAttributes($e.FullName, 'Normal') } catch { } }
                            if ($e -is [IO.DirectoryInfo]) { $stack.Push($e) }
                        }
                    }
                }
                # The folders first, then the files beside them: cargo's marker is one of those, and
                # a cache that couldn't all go has to keep it, or no later sweep would know it.
                foreach ($c in $top.GetDirectories()) { try { [IO.Directory]::Delete($c.FullName, $true) } catch { } }
                if (-not $top.GetDirectories().Count) { [IO.Directory]::Delete($long, $true) }
            }
            catch { }
        }
        if ($trim) { try { [IO.Directory]::SetLastWriteTimeUtc($above, $aboveAt) } catch { } }
    }
    [pscustomobject]@{ Path = $dir; Gone = -not @($longs | Where-Object { [IO.Directory]::Exists($_) }).Count; Ms = $sw.ElapsedMilliseconds }
}

# Starts deleting one checked item, and nothing but what it owns: a trim's path is its target/, which
# stays, so its folders are found again here. Returns the job's handle.
function Start-Removal($Ps, $Item) {
    $trim = $Item.kind -eq 'target-trim'
    $at = ConvertTo-LiteralPath $Item.path
    [string[]]$longs = $(if ($trim) { Get-IncrementalFolders $Item.path | ForEach-Object { "$at\$($_ -replace '/', '\')" } } else { $at })
    [void]$Ps.AddScript($remover).AddArgument($Item.path).AddArgument($longs).AddArgument($trim)
    return $Ps.BeginInvoke()
}
function Get-RemovalNote($Item) {
    if ($Item.kind -eq 'target-trim') { return "delete $(@(Get-IncrementalFolders $Item.path) -join ', ') in $($Item.path)" }
    return "delete $($Item.path)"
}

$goal = $null
if ($toGoal) {
    # ------------------------------------------------------------ to a free-space goal (#351)

    # One at a time, so the reading after each delete is what that delete gave: the plan's sizes count
    # cargo's hard links twice, and other work on the drive takes space meanwhile. A dry run has no
    # reading to take, so it adds up the plan's sizes.
    Phase 'goal'
    $goalBytes = [int64]($UntilFreeGb * 1GB)
    function Read-FreeBytes {
        if ($env:SWEEP_TEST_FREE) { return [int64](& $env:SWEEP_TEST_FREE) }
        return (Get-DiskInfo $planObj.root).freeBytes
    }
    # Trims (#352) come after everything that can go whole: a build from this week is likelier wanted
    # again than one idle for longer. One the plan gives no date goes last, and its check then keeps it.
    $queue = @($approved | Sort-Object { $_.kind -eq 'target-trim' }, { $w = Get-PlannedWrite $_; if ($w) { $w.UtcTicks } else { [long]::MaxValue } })
    Start-SweepPhase 'goal' $queue.Count
    $pool = [runspacefactory]::CreateRunspacePool(1, 1); $pool.Open()
    $free = Read-FreeBytes
    $tried = 0
    foreach ($i in $queue) {
        if ($free -ge $goalBytes) { break }
        Step-SweepProgress ($tried++) $i.label
        $sw = [Diagnostics.Stopwatch]::StartNew()
        if ($env:SWEEP_TEST_BEFORE_FOLDER) { & $env:SWEEP_TEST_BEFORE_FOLDER $i.path }
        $drive = $(try { Split-Path -Qualifier $i.path } catch { 'another drive' })
        $why = $(if ($drive -ne $diskBefore.drive) { "It is on $drive, so deleting it frees nothing on $($diskBefore.drive)." }
            elseif ($i.kind -eq 'cargo-cache') { Test-CacheStillSafe $i -Quick }
            else { Test-TargetStillSafe $i -Quick })
        $checkMs = $sw.ElapsedMilliseconds
        if ($why) { Add-Result $i 'skipped' $why $checkMs $checkMs; Say "  skip  $($i.label): $why" 'Yellow'; continue }
        if ($DryRun) { Add-Result $i 'would-run' (Get-RemovalNote $i) $checkMs $checkMs; $free += [int64]$i.sizeBytes; continue }
        $ps = [powershell]::Create(); $ps.RunspacePool = $pool
        $h = Start-Removal $ps $i
        Wait-SweepJob $h
        $r = @($ps.EndInvoke($h)) | Select-Object -First 1
        $ps.Dispose()
        $free = Read-FreeBytes
        if ($r.Gone) { Add-Result $i 'done' "Deleted the $(if ($i.kind -eq 'target-trim') { 'incremental/ of build output' } else { 'build output' }), last written $((Get-PlannedWrite $i).LocalDateTime.ToString('yyyy-MM-dd'))." $sw.ElapsedMilliseconds $checkMs }
        else { Add-Result $i 'failed' 'Some files could not be deleted (in use?). The next build rebuilds what went.' $sw.ElapsedMilliseconds $checkMs }
        Say ("    {0} {1} ({2:N0} s), {3} free" -f $(if ($r.Gone) { 'gone' } else { 'LEFT' }), $i.path, ($r.Ms / 1000), (Format-Bytes $free)) $(if ($r.Gone) { 'DarkGray' } else { 'Red' })
    }
    $pool.Close()
    $left = @($queue | Select-Object -Skip $tried)
    $goal = [ordered]@{
        freeBytes = $goalBytes
        reached = ($free -ge $goalBytes)
        # Safe build output it didn't need: still there, and not in `results`.
        leftCount = $left.Count
        leftBytes = [int64](($left | ForEach-Object { $_.sizeBytes } | Where-Object { $_ } | Measure-Object -Sum).Sum)
    }
    Say ("  {0} the goal of {1}: {2} free{3}" -f $(if ($goal.reached) { 'reached' } else { 'SHORT OF' }), (Format-Bytes $goalBytes), (Format-Bytes $free), $(if ($left.Count) { ", $($left.Count) more left alone ($(Format-Bytes $goal.leftBytes))" } else { '' })) $(if ($goal.reached) { 'Green' } else { 'Yellow' })
}
elseif ($DryRun) {
    Phase 'dry run'
    foreach ($i in $approved) {
        $cmd = @($i.action.command)
        # A session stops by the live short id (phase 4), whatever a plan from before #170 holds:
        # the dry run names what would run, not the full uuid that failed (#205).
        if ($i.kind -eq 'session') { $live = Find-Session $sessionRead $i.evidence.sessionId; if ($live -and $live.stopId) { $cmd = @('claude', 'stop', $live.stopId) } }
        # A folder is deleted without a command (#326), whatever a plan from before that holds.
        if ($i.action.type -in 'delete-dir', 'trim-target') { Add-Result $i 'would-run' (Get-RemovalNote $i); continue }
        $unlock = $(if ($i.kind -eq 'worktree' -and $i.evidence.locked) { "git -C '$($i.evidence.repoPath)' worktree unlock '$($i.path)', then " } else { '' })
        Add-Result $i 'would-run' ($unlock + (($cmd | ForEach-Object { if ($_ -match '\s') { "'$_'" } else { $_ } }) -join ' '))
    }
}
else {
    # ------------------------------------------------------------ phase 2: caches in parallel

    Phase 'caches'
    $toDelete = New-Object System.Collections.ArrayList
    $targetLabels = @{}
    foreach ($i in $approved) {
        if ($i.kind -eq 'cargo-cache') { [void]$toDelete.Add($i.path) }
        elseif ($i.kind -eq 'worktree' -and $i.action.type -eq 'worktree-remove') {
            # A link is left for phase 3, which unlinks it.
            foreach ($t in @(Get-RepoTargets $i.path)) {
                $f = Get-TargetFacts $i.path $t
                if ($f -and $f.ignored -and -not $f.isLink) { [void]$toDelete.Add($t.path); $targetLabels[(ConvertTo-NormPath $t.path)] = "$(Split-Path -Leaf $i.path)/$(if ($t.dir) { "$($t.dir)/" })target" }
            }
        }
    }
    Say ("  deleting {0} build cache folder(s), {1} at a time" -f $toDelete.Count, $Throttle)
    Start-SweepPhase 'caches' $toDelete.Count
    $pool = [runspacefactory]::CreateRunspacePool(1, $Throttle); $pool.Open()
    # A cargo cache is settled as its folder goes; a worktree's target/ is part of the worktree,
    # settled in phase 3. Results keep the plan's order, as the jobs are awaited in it.
    $caches = @{}
    foreach ($i in @($approved | Where-Object { $_.kind -eq 'cargo-cache' })) { $caches[(ConvertTo-NormPath $i.path)] = $i }
    # What cargo didn't make is looked for once more as a slot comes free (#348), not when the queue
    # was filled, which can be minutes before. A worktree's target/ that has some is only left here:
    # phase 3 finds the same files and says why the worktree stays.
    $jobs = New-Object System.Collections.ArrayList
    $stepN = 0
    foreach ($d in $toDelete) {
        while (@($jobs | Where-Object { -not $_.H.IsCompleted }).Count -ge $Throttle) { Start-Sleep -Milliseconds 200; Save-SweepProgress -IfDue }
        # Counted as each one starts; the wait below settles them.
        $ci = $caches[(ConvertTo-NormPath $d)]
        $label = $(if ($ci) { $ci.label } else { $targetLabels[(ConvertTo-NormPath $d)] })
        Step-SweepProgress ($stepN++) $label
        if ($env:SWEEP_TEST_BEFORE_FOLDER) { & $env:SWEEP_TEST_BEFORE_FOLDER $d }
        $hold = Get-ForeignHold (Get-ForeignFiles $d) 'It'
        if ($hold) {
            if ($ci) { Add-Result $ci 'skipped' "Now keep: $hold" }
            Say "  skip  ${d}: $hold" 'Yellow'
            continue
        }
        $ps = [powershell]::Create(); $ps.RunspacePool = $pool
        [void]$ps.AddScript($remover).AddArgument($d).AddArgument([string[]]@(ConvertTo-LiteralPath $d)).AddArgument($false)
        [void]$jobs.Add([pscustomobject]@{ PS = $ps; H = $ps.BeginInvoke(); Path = $d; Label = $label })
    }
    foreach ($j in $jobs) {
        $ci = $caches[(ConvertTo-NormPath $j.Path)]
        $prog.current = $j.Label
        Wait-SweepJob $j.H
        $r = @($j.PS.EndInvoke($j.H)) | Select-Object -First 1
        $j.PS.Dispose()
        Say ("    {0} {1} ({2:N0} s)" -f $(if ($r.Gone) { 'gone' } else { 'LEFT' }), $j.Path, ($r.Ms / 1000)) $(if ($r.Gone) { 'DarkGray' } else { 'Red' })
        if ($ci) {
            if ($r.Gone) { Add-Result $ci 'done' 'Deleted.' $r.Ms } else { Add-Result $ci 'failed' 'Some files could not be deleted (in use?).' $r.Ms }
        }
    }

    # The target/ of each checkout that stays (#254, #350), in parallel too. Sessions and processes
    # are read again only once a slot is free, so that look is the last thing before the delete,
    # not something a long queue has made stale. A deleted target/ under a live build is the one
    # thing this can do wrong.
    function Remove-CheckedFolders($Items, [scriptblock]$Check, [scriptblock]$Done, [string]$Failed) {
        $folderJobs = New-Object System.Collections.ArrayList
        $stepN = 0
        foreach ($i in $Items) {
            while (@($folderJobs | Where-Object { -not $_.H.IsCompleted }).Count -ge $Throttle) { Start-Sleep -Milliseconds 200; Save-SweepProgress -IfDue }
            # Counted as each one starts; the wait below settles them.
            Step-SweepProgress ($stepN++) $i.label
            $sw = [Diagnostics.Stopwatch]::StartNew()
            if ($env:SWEEP_TEST_BEFORE_FOLDER) { & $env:SWEEP_TEST_BEFORE_FOLDER $i.path }
            $why = & $Check $i
            if ($why) { Add-Result $i 'skipped' $why $sw.ElapsedMilliseconds $sw.ElapsedMilliseconds; Say "  skip  $($i.label): $why" 'Yellow'; continue }
            $ps = [powershell]::Create(); $ps.RunspacePool = $pool
            [void]$folderJobs.Add([pscustomobject]@{ PS = $ps; H = (Start-Removal $ps $i); Item = $i; CheckMs = $sw.ElapsedMilliseconds })
        }
        foreach ($j in $folderJobs) {
            $prog.current = $j.Item.label
            Wait-SweepJob $j.H
            $r = @($j.PS.EndInvoke($j.H)) | Select-Object -First 1
            $j.PS.Dispose()
            Say ("    {0} {1} ({2:N0} s)" -f $(if ($r.Gone) { 'gone' } else { 'LEFT' }), $j.Item.path, ($r.Ms / 1000)) $(if ($r.Gone) { 'DarkGray' } else { 'Red' })
            if ($r.Gone) { Add-Result $j.Item 'done' (& $Done $j.Item) ($j.CheckMs + $r.Ms) $j.CheckMs }
            else { Add-Result $j.Item 'failed' "Some files could not be deleted (in use?). $Failed" ($j.CheckMs + $r.Ms) $j.CheckMs }
        }
    }

    Phase 'targets'
    $targets = @($approved | Where-Object { $_.kind -in 'worktree-target', 'repo-target' }) + @($approved | Where-Object { $_.kind -eq 'target-trim' })
    Start-SweepPhase 'targets' $targets.Count
    Remove-CheckedFolders $targets { param($i) Test-TargetStillSafe $i -Quick -ByYes:(Test-SweepByYes $i) } { param($i) if ($i.kind -eq 'target-trim') { "Deleted incremental/; the rest of the target/ stays, with every dependency built." } else { "Deleted the build output; the $(if ($i.kind -eq 'repo-target') { 'checkout' } else { 'worktree' }) stays." } } 'The next build rebuilds what went.'

    # Unity Library and node_modules folders somebody named (#353), the same way.
    Phase 'project caches'
    $projects = @($approved | Where-Object { $_.kind -eq 'project-cache' })
    Start-SweepPhase 'projects' $projects.Count
    Remove-CheckedFolders $projects { param($i) Test-ProjectCacheMayGo $i -ByYes:(Test-SweepByYes $i) } { 'Deleted; the project stays.' } 'A reimport or an install brings back what went.'
    $pool.Close()

    # ------------------------------------------------------------ phase 3: worktrees, one at a time

    Phase 'worktrees'
    $touched = @{}
    $removing = @($approved | Where-Object { $_.kind -eq 'worktree' })
    Start-SweepPhase 'worktrees' $removing.Count
    $at = 0
    foreach ($i in $removing) {
        $at++
        $tag = "[$at/$($removing.Count)]"
        # #303: the ones before this, and this one in hand.
        Step-SweepProgress ($at - 1) $i.label
        # The test seam (closed-work.test.ps1): a script run before each re-check, which changes a
        # worktree after phase 1 and after this phase has read its repo once (#302).
        if ($env:SWEEP_TEST_BEFORE_WORKTREE) { & $env:SWEEP_TEST_BEFORE_WORKTREE $i.path }
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $why = Test-WorktreeStillSafe $i -Quick
        $checkMs = $sw.ElapsedMilliseconds
        if ($why) { Add-Result $i 'skipped' $why $sw.ElapsedMilliseconds $checkMs; Say "  $tag skip  $($i.label): $why" 'Yellow'; continue }
        $repoPath = $i.evidence.repoPath
        # The re-check above just found this lock dead, and the one the plan showed (#256).
        # git refuses to remove or prune a locked worktree, and there is no --force here.
        $liveWt = $wtCache[(ConvertTo-NormPath $repoPath)] | Where-Object { (ConvertTo-NormPath $_.path) -eq (ConvertTo-NormPath $i.path) } | Select-Object -First 1
        $unlocked = ''
        if ($liveWt.locked) {
            $u = Invoke-Git $repoPath @('worktree', 'unlock', $i.path)
            if ($u.Code -ne 0) { $msg = "git worktree unlock: $(@($u.Out) -join ' ')"; Add-Result $i 'failed' $msg $sw.ElapsedMilliseconds $checkMs; Say "  $tag FAILED  $($i.label): $msg" 'Red'; continue }
            $unlocked = 'git worktree unlock, '
        }
        $touched[(ConvertTo-NormPath $repoPath)] = $repoPath
        if ($i.action.type -eq 'worktree-prune') { Add-Result $i 'done' "$($unlocked)Pruned." $sw.ElapsedMilliseconds $checkMs; continue }
        $why = Remove-IgnoredLinks $i.path
        if ($why) { Add-Result $i 'failed' $why $sw.ElapsedMilliseconds $checkMs; Say "  $tag FAILED  $($i.label): $why" 'Red'; continue }
        $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        # pnpm's paths run past 260 characters, which git refuses without core.longpaths (#206).
        $msg = (& git -c core.longpaths=true -C $repoPath worktree remove $i.path 2>&1 | ForEach-Object { "$_" }) -join ' '
        $code = $LASTEXITCODE
        $ErrorActionPreference = $prev
        if ($code -eq 0 -and -not (Test-Path -LiteralPath $i.path)) { Add-Result $i 'done' "$($unlocked)git worktree remove" $sw.ElapsedMilliseconds $checkMs; Say ("  {0} removed {1} (check {2:N1} s, remove {3:N1} s)" -f $tag, $i.label, ($checkMs / 1000), (($sw.ElapsedMilliseconds - $checkMs) / 1000)) 'Green' }
        else { $msg += Get-Leftovers $i.path; Add-Result $i 'failed' "git worktree remove: $msg" $sw.ElapsedMilliseconds $checkMs; Say "  $tag FAILED  $($i.label): $msg" 'Red' }
    }
    foreach ($rp in $touched.Values) { [void](Invoke-Git $rp @('worktree', 'prune')) }

    # ------------------------------------------------------------ branches, one at a time (#337)

    Phase 'branches'
    $branches = @($approved | Where-Object { $_.kind -eq 'branch' })
    Start-SweepPhase 'branches' $branches.Count
    # Read again however fresh phase 1's was: the deletions above can take minutes.
    $branchReads.Clear()
    $stepN = 0
    foreach ($i in $branches) {
        Step-SweepProgress ($stepN++) $i.label
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $ev = $i.evidence
        $why = Test-BranchStillSafe $i
        $checkMs = $sw.ElapsedMilliseconds
        if ($why) { Add-Result $i 'skipped' $why $sw.ElapsedMilliseconds $checkMs; Say "  skip  $($i.label): $why" 'Yellow'; continue }
        # The test seam (branches.test.ps1): a script run between the check and the delete.
        if ($env:SWEEP_TEST_BEFORE_BRANCH_DELETE) { & $env:SWEEP_TEST_BEFORE_BRANCH_DELETE $ev.where $ev.branch }
        $d = Remove-Branch $ev
        if ($d.Code -eq 0) {
            Add-Result $i 'done' "Deleted $(if ($ev.where -eq 'origin') { 'on origin' } else { 'locally' }) at $($ev.head.Substring(0, 12)). $($i.reason)" $sw.ElapsedMilliseconds $checkMs
            Say "  deleted $($i.label) at $($ev.head.Substring(0, 12))" 'Green'
            continue
        }
        # Refused because it moved or went meanwhile: that is the lease doing its work, not a failure.
        $tips = $(if ($ev.where -eq 'origin') { Get-OriginBranches $ev.repoPath } else { Get-LocalBranches $ev.repoPath })
        $moved = $(if ($null -eq $tips) { $null } elseif (-not $tips.ContainsKey($ev.branch)) { 'Already gone.' } elseif ($tips[$ev.branch] -cne $ev.head) { "It moved as it was about to go ($($ev.head.Substring(0,8)) -> $($tips[$ev.branch].Substring(0,8))), so it stays." } else { $null })
        if ($moved) { Add-Result $i 'skipped' $moved $sw.ElapsedMilliseconds $checkMs; Say "  skip  $($i.label): $moved" 'Yellow' }
        else { Add-Result $i 'failed' "git: $($d.Said)" $sw.ElapsedMilliseconds $checkMs; Say "  FAILED  $($i.label): $($d.Said)" 'Red' }
    }

    # ------------------------------------------------------------ phase 4: background sessions

    Phase 'sessions'
    # `claude stop` takes the short id, never the full uuid (#170). It comes from the live
    # list, so a plan made before the fix, whose command still holds the uuid, stops too.
    # The deletions above can take minutes, so each session goes through the whole check again on
    # a row read right before its stop (#325): one that went back to work, or that can't be read,
    # is left running. One can also end on its own by then: that's skipped, not failed.
    $claude = $(if ($env:SWEEP_TEST_CLAUDE) { $env:SWEEP_TEST_CLAUDE } else { 'claude' })
    $stops = @($approved | Where-Object { $_.kind -eq 'session' })
    Start-SweepPhase 'sessions' $stops.Count
    $stepN = 0
    foreach ($i in $stops) {
        Step-SweepProgress ($stepN++) $i.label
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $now = Read-SessionsNow
        $why = Test-SessionStillSafe $i $now
        $checkMs = $sw.ElapsedMilliseconds
        if ($why) { Add-Result $i 'skipped' $why $sw.ElapsedMilliseconds $checkMs; Say "  skip  $($i.label): $why" 'Yellow'; continue }
        $live = Find-Session $now $i.evidence.sessionId
        $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        $msg = (& $claude stop $live.stopId 2>&1 | ForEach-Object { "$_" }) -join ' '
        $code = $LASTEXITCODE
        $ErrorActionPreference = $prev
        if ($code -eq 0) { Add-Result $i 'done' "claude stop $($live.stopId)" $sw.ElapsedMilliseconds $checkMs; Say "  stopped $($i.label)" 'Green'; continue }
        # Only a list that was read, and doesn't have it, says it ended.
        $after = Read-SessionsNow
        if (-not $after.Failure -and -not (Find-Session $after $i.evidence.sessionId)) { Add-Result $i 'skipped' 'The session has already ended.' $sw.ElapsedMilliseconds $checkMs; Say "  skip  $($i.label): already ended" 'Yellow' }
        else { Add-Result $i 'failed' "claude stop $($live.stopId): $msg" $sw.ElapsedMilliseconds $checkMs; Say "  FAILED  $($i.label): $msg" 'Red' }
    }
}

# ---------------------------------------------------------------- report

Phase 'report'
Start-SweepPhase 'reporting' 0
$diskAfter = Get-DiskInfo $planObj.root
$done = @($results | Where-Object { $_.outcome -eq 'done' })
$desktop = @($all | Where-Object { $_.kind -eq 'session' -and $_.verdict -eq 'safe' -and $_.action.manual })
$reportObj = [ordered]@{
    schema = 'signal.sweep.report/1'
    planHash = $planObj.planHash
    planGeneratedAt = $planObj.generatedAt
    startedAt = $startedAt
    finishedAt = (Get-Date).ToString('o')
    durationMs = $clock.ElapsedMilliseconds
    dryRun = [bool]$DryRun
    disk = [ordered]@{ before = $diskBefore; after = $diskAfter }
    freedBytes = [int64]($diskAfter.freeBytes - $diskBefore.freeBytes)
    plannedBytes = [int64](($done | ForEach-Object { $_.sizeBytes } | Where-Object { $_ } | Measure-Object -Sum).Sum)
    goal = $goal
    ramFreedBytes = [int64](($done | ForEach-Object { $_.ramBytes } | Where-Object { $_ } | Measure-Object -Sum).Sum)
    counts = [ordered]@{
        done = $done.Count
        skipped = @($results | Where-Object { $_.outcome -eq 'skipped' }).Count
        failed = @($results | Where-Object { $_.outcome -eq 'failed' }).Count
        refused = @($results | Where-Object { $_.outcome -eq 'refused' }).Count
        manual = @($results | Where-Object { $_.outcome -eq 'manual' }).Count
        wouldRun = @($results | Where-Object { $_.outcome -eq 'would-run' }).Count
    }
    results = @($results)
    closeInApp = @($desktop | ForEach-Object { [ordered]@{ sessionId = $_.evidence.sessionId; name = $_.label; ramBytes = $_.ramBytes; reason = $_.reason } })
    repoTtlSeconds = $RepoTtlSeconds
    phases = $null
}
Phase $null
$reportObj.phases = @($phases)
$reportObj.durationMs = $clock.ElapsedMilliseconds
$text = ConvertTo-Json -InputObject $reportObj -Depth 10
if ($Report) { [IO.File]::WriteAllText($Report, $text, (New-Object System.Text.UTF8Encoding $false)) }

Say ''
if ($DryRun) {
    Say ("  would run {0} ({1}), skipped {2}, refused {3}  |  {4:N0} s" -f $reportObj.counts.wouldRun, (Format-Bytes (($results | Where-Object { $_.outcome -eq 'would-run' } | ForEach-Object { $_.sizeBytes } | Where-Object { $_ } | Measure-Object -Sum).Sum)), $reportObj.counts.skipped, $reportObj.counts.refused, ($clock.ElapsedMilliseconds / 1000)) 'Cyan'
} else {
    Say ("  done {0}, skipped {1}, failed {2}, refused {3}  |  {4:N0} s" -f $reportObj.counts.done, $reportObj.counts.skipped, $reportObj.counts.failed, $reportObj.counts.refused, ($clock.ElapsedMilliseconds / 1000)) 'Cyan'
    $sign = $(if ($reportObj.freedBytes -lt 0) { '-' } else { '+' })
    Say ("  free on {0} {1} -> {2}  ({3}{4})" -f $diskAfter.drive, (Format-Bytes $diskBefore.freeBytes), (Format-Bytes $diskAfter.freeBytes), $sign, (Format-Bytes ([math]::Abs($reportObj.freedBytes)))) 'Green'
}
if ($desktop.Count) {
    Say ("  close these {0} desktop session(s) in the Claude app ({1} RAM):" -f $desktop.Count, (Format-Bytes (($desktop | ForEach-Object { $_.ramBytes } | Measure-Object -Sum).Sum)))
    foreach ($d in $desktop) { Say "    - $($d.label)" }
}
Say ("  took: " + (@($phases | Where-Object { $_.ms -ge 100 } | ForEach-Object { '{0} {1:N1} s' -f $_.name, ($_.ms / 1000) }) -join ', ')) 'DarkGray'
$wtDone = @($results | Where-Object { $_.kind -eq 'worktree' -and $null -ne $_.checkMs })
if ($wtDone.Count) {
    $p3 = $phases | Where-Object { $_.name -eq 'worktrees' } | Select-Object -First 1
    $claimReads = $(if ($p3.reads.Contains('claims')) { $p3.reads['claims'] } else { 0 })
    Say ("  worktrees: {0} in {1:N1} s, {2:N1} s each, of which the re-check {3:N1} s; claims read {4} time(s)" -f $wtDone.Count, ($p3.ms / 1000), ($p3.ms / 1000 / $wtDone.Count), ((($wtDone | ForEach-Object { $_.checkMs } | Measure-Object -Sum).Sum) / 1000 / $wtDone.Count), $claimReads) 'DarkGray'
}
if ($Report) { Say "  report: $Report" }
