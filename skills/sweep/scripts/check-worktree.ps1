<#
.SYNOPSIS
  Says whether everything in one worktree is merged, or names what isn't (#337). Read-only.

.DESCRIPTION
  Git can't see a squash merge, so a finished worktree reads as "2 commits that will be lost".
  This looks each commit up the way Sweep does, with the inventory's own functions, and answers
  for the one worktree:

  - A commit is merged when its patch is in origin's default branch (`git cherry`: a rebase
    merge), or when a merged pull request into that branch had it, or a later commit here, as
    its head (GitHub's word: a squash merge).
  - Uncommitted files, git-ignored files that aren't build output (#324), and files in a target/
    that cargo didn't make (#348) would be deleted with the worktree, so each is named.

  It asks nothing about sessions, claims or locks: the agent asking is in the worktree. It
  changes nothing and fetches nothing, so run `git fetch origin` first; it says when the
  default branch here is behind origin's.

  Exits 0 when everything is merged, 1 when something isn't, and 2 when it couldn't tell. An
  answer of 2 is not a yes.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File check-worktree.ps1 -Path C:\dev\app-12
  powershell -NoProfile -ExecutionPolicy Bypass -File check-worktree.ps1 -Path . -Json
#>
param(
    [string]$Path = '.',
    [switch]$Json
)

. (Join-Path $PSScriptRoot 'lib.ps1')

$loose = New-Object System.Collections.ArrayList     # what would be lost
$unknown = New-Object System.Collections.ArrayList   # what couldn't be read
$notes = New-Object System.Collections.ArrayList
$commits = @()
$git = $null; $head = $null; $branch = $null; $defaultRef = $null; $top = $null

function Get-FirstLine([string]$Dir, [string[]]$GitArgs) {
    $r = Invoke-Git $Dir $GitArgs
    if ($r.Code -eq 0 -and $r.Out.Count) { return [string]$r.Out[0] }
    return $null
}

function Read-Worktree {
    $full = Resolve-Path -LiteralPath $Path -ErrorAction SilentlyContinue
    $script:top = $(if ($full) { Get-FirstLine $full.ProviderPath @('rev-parse', '--show-toplevel') } else { $null })
    if (-not $top) { [void]$unknown.Add("$Path isn't in a git worktree."); return }
    $common = Get-FirstLine $top @('rev-parse', '--path-format=absolute', '--git-common-dir')
    $own = Get-FirstLine $top @('rev-parse', '--absolute-git-dir')
    if (-not $common -or -not $own -or (ConvertTo-NormPath $common) -eq (ConvertTo-NormPath $own)) { [void]$unknown.Add("$top is a main checkout, not a linked worktree."); return }
    $main = Split-Path -Parent $common
    $info = Get-RepoInfo $main
    $script:defaultRef = $info.defaultRef
    $script:head = Get-FirstLine $top @('rev-parse', 'HEAD')
    $script:branch = Get-FirstLine $top @('symbolic-ref', '--quiet', '--short', 'HEAD')
    $script:git = Get-WorktreeGit ([pscustomobject]@{ path = $top; head = $head }) $defaultRef $main -ForVerdict

    if ($null -eq $git.dirtyCount) { [void]$unknown.Add("Couldn't read git status.") }
    elseif ($git.dirtyCount) { [void]$loose.Add("$($git.dirtyCount) uncommitted file(s): $((@($git.dirtySample) | ForEach-Object { $_.Trim() }) -join ', ')") }
    if ($null -eq $git.ignoredCount) { [void]$unknown.Add("Couldn't read which of its files git ignores.") }
    elseif ($git.ignoredCount) { [void]$loose.Add("$($git.ignoredCount) git-ignored file(s) or folder(s) that aren't build output: $(@($git.ignoredSample) -join ', ')") }
    # Read only when git status was, so a null is a folder that couldn't be.
    if ($null -ne $git.ignoredCount -and $null -eq $git.foreignCount) { [void]$unknown.Add("Couldn't read all of its build folders, so one may hold files cargo didn't make.") }
    elseif ($git.foreignCount) { [void]$loose.Add("$(Format-Foreign $git.foreignCount $git.foreignBytes $git.foreignSample)") }

    # Stopped halfway, a rebase or a merge can leave a clean status and commits HEAD doesn't have.
    foreach ($f in 'rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD') {
        if (Test-Path -LiteralPath (Join-Path $own $f)) { [void]$loose.Add("a $(($f -split '[-_]')[0].ToLowerInvariant()) in progress ($f)") }
    }

    if (-not $defaultRef -or -not $head) { [void]$unknown.Add("Couldn't tell origin's default branch, so no commit can be looked up."); return }
    $default = $defaultRef -replace '^origin/', ''
    $list = Invoke-Git $top @('log', '--format=%H %s', "$defaultRef..HEAD")
    $cherry = Invoke-Git $top @('cherry', $defaultRef, 'HEAD')
    if ($list.Code -ne 0 -or $cherry.Code -ne 0) { [void]$unknown.Add("Couldn't compare with $defaultRef."); return }
    $byPatch = @{}
    foreach ($l in $cherry.Out) { if ($l -match '^- ([0-9a-f]{40})') { $byPatch[$Matches[1]] = $true } }
    # Newest first, as `git log` gives them. `git cherry` leaves merge commits out, so one is
    # never found by its patch, only under a merged pull request's head.
    $script:commits = @($list.Out | ForEach-Object {
        [pscustomobject][ordered]@{ sha = $_.Substring(0, 40); subject = $_.Substring([math]::Min(41, $_.Length)); merged = $byPatch.ContainsKey($_.Substring(0, 40)); how = $(if ($byPatch.ContainsKey($_.Substring(0, 40))) { "its patch is in $defaultRef" } else { $null }); pr = $null }
    })
    $left = @($commits | Where-Object { -not $_.merged })
    if (-not $left.Count) { return }

    $read = Read-MergedPullRequests $info.owner $info.name @($commits | ForEach-Object { $_.sha }) $default
    # GitHub doesn't list every pull request under its head commit, so this branch's own is asked
    # for by name too. It counts only when its head is one of the commits here.
    if ($branch -and @($left | Where-Object { -not $read.Merged.ContainsKey($_.sha) }).Count) {
        $named = Read-MergedByName $info.owner $info.name @($branch) $default
        $m = $named.Merged[$branch]
        if ($m -and -not $read.Merged.ContainsKey($m.headRefOid)) { $read.Merged[$m.headRefOid] = $m }
        if ($named.Failure -and -not $read.Failure) { $read.Failure = $named.Failure }
    }
    foreach ($p in $commits) {
        if (-not $read.Merged.ContainsKey($p.sha)) { continue }
        $m = $read.Merged[$p.sha]
        if ($m.baseRefName -cne $default) { [void]$notes.Add("Pull request #$($m.number) merged $($p.sha.Substring(0, 8)) into $($m.baseRefName), not $default."); continue }
        foreach ($c in @($commits | Where-Object { -not $_.merged })) {
            if ($c.sha -ne $p.sha -and (Invoke-Git $top @('merge-base', '--is-ancestor', $c.sha, $p.sha)).Code -ne 0) { continue }
            $c.merged = $true; $c.pr = $m.number
            $c.how = $(if ($c.sha -eq $p.sha) { "the head of pull request #$($m.number), merged into $default" } else { "under $($p.sha.Substring(0, 8)), the head of pull request #$($m.number), merged into $default" })
        }
    }
    $left = @($commits | Where-Object { -not $_.merged })
    if (-not $left.Count) { return }
    if ($read.Failure) { [void]$unknown.Add("$($left.Count) commit(s) aren't in $defaultRef by patch, and GitHub couldn't be asked about them: $($read.Failure)") }
    else { [void]$loose.Add("$($left.Count) commit(s) that neither $defaultRef nor a merged pull request has: $(@($left | Select-Object -First 6 | ForEach-Object { "$($_.sha.Substring(0, 8)) $($_.subject)" }) -join ', ')") }
    $remote = Invoke-Git $top @('ls-remote', 'origin', "refs/heads/$default")
    $here = Get-FirstLine $top @('rev-parse', $defaultRef)
    if ($remote.Code -eq 0 -and $remote.Out.Count -and $here -and -not $remote.Out[0].StartsWith($here)) { [void]$notes.Add("$defaultRef here is behind origin. Run ``git fetch origin`` and ask again: a merge since then doesn't show.") }
}
Read-Worktree

$verdict = $(if ($loose.Count) { 'not-merged' } elseif ($unknown.Count) { 'unknown' } else { 'merged' })
$code = @{ 'merged' = 0; 'not-merged' = 1; 'unknown' = 2 }[$verdict]
if ($Json) {
    ConvertTo-Json -Depth 6 -InputObject ([ordered]@{
        schema = 'signal.sweep.worktree-check/1'; verdict = $verdict; path = $top; branch = $branch; head = $head; defaultRef = $defaultRef
        dirtyCount = $(if ($git) { $git.dirtyCount } else { $null }); ignoredCount = $(if ($git) { $git.ignoredCount } else { $null }); foreignCount = $(if ($git) { $git.foreignCount } else { $null })
        commits = @($commits); loose = @($loose); unknown = @($unknown); notes = @($notes)
    })
    exit $code
}
$title = @{ 'merged' = 'ALL MERGED'; 'not-merged' = 'NOT ALL MERGED'; 'unknown' = "COULDN'T TELL" }[$verdict]
Write-Output "$title  $(if ($top) { $top } else { $Path })$(if ($head) { "  ($(if ($branch) { $branch } else { 'detached' }) at $($head.Substring(0, 8)))" })"
foreach ($c in $commits) { Write-Output "  $(if ($c.merged) { 'merged  ' } else { 'NOT     ' }) $($c.sha.Substring(0, 8)) $($c.subject)$(if ($c.how) { "`n             $($c.how)" })" }
if ($git -and -not $commits.Count -and $verdict -ne 'unknown') { Write-Output "  no commit here that $defaultRef lacks" }
foreach ($l in $loose) { Write-Output "  would be lost: $l" }
if ($git -and $git.dirtyCount -eq 0 -and $git.ignoredCount -eq 0 -and $git.foreignCount -eq 0) { Write-Output '  no uncommitted file, and no git-ignored file but build output' }
foreach ($l in $unknown) { Write-Output "  unknown: $l" }
foreach ($l in $notes) { Write-Output "  note: $l" }
exit $code
