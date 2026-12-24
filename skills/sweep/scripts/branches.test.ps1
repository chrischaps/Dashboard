<#
.SYNOPSIS
  Proves Sweep deletes only branches a pull request merged, at the commit it merged (#337).

.DESCRIPTION
  Builds a bare origin whose path holds github.com/test/app.git, so Sweep takes it for a GitHub
  repo, and two clones of it. Only `gh` is stood in for (SWEEP_TEST_GH): it answers the real
  queries from a file of pull requests, so the real parsing, rules and git commands all run.

  Verdicts: a squash-merged and a rebased branch are safe, locally and on origin, with the pull
  request named. One commit after the merged head, or a merge into another branch, is review.
  claim/*, the default branch, a checked-out branch (in a worktree, mid-rebase, or in the other
  clone), an open pull request's head and base, a branch no pull request merged, and one just cut
  from main are kept.

  The executor: a plan forged to call every branch safe deletes none of those, nor does one aimed
  at main under another branch's id. A commit pushed, or made, between the check and the delete
  keeps the branch. With GitHub unreadable nothing is safe, and nothing goes.

  check-worktree.ps1 (#333's case): one commit rebased in and one squash-merged pass, in either
  order; an uncommitted file, an unpushed commit, a git-ignored .env and an unread GitHub don't.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/branches.test.ps1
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
function Rev([string]$Dir, [string]$Ref) {
    $r = Invoke-Git $Dir @('rev-parse', '--verify', '--quiet', $Ref)
    if ($r.Code -eq 0 -and $r.Out.Count) { return [string]$r.Out[0] }
    return $null
}
function Write-Utf8([string]$Path, [string]$Text) { [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding $false)) }
function Invoke-Script([string]$Script, [string[]]$ScriptArgs) {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot $Script) @ScriptArgs 2>&1 | ForEach-Object { "$_" }
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prev
    return [pscustomobject]@{ Code = $code; Out = ($out -join "`n") }
}

$root = Join-Path ([IO.Path]::GetTempPath()) ('sweep-branches-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $root | Out-Null
Write-Host "SWEEP branches test in $root" -ForegroundColor Cyan
try {
    # ------------------------------------------------------------ origin and two clones

    $origin = ((Join-Path $root 'github.com\test\app.git') -replace '\\', '/')
    New-Item -ItemType Directory -Path $origin -Force | Out-Null
    $repo = Join-Path $root 'app'
    $second = Join-Path $root 'app-again'
    G $root init --quiet --bare --initial-branch=main $origin
    G $root clone --quiet $origin $repo
    foreach ($d in @($repo)) { G $d config user.email 'sweep-test@example.invalid'; G $d config user.name 'Sweep test'; G $d config commit.gpgsign false }
    Write-Utf8 (Join-Path $repo '.gitignore') "/target/`n.env`n"
    G $repo add -A
    G $repo commit --quiet -m 'start'
    G $repo push --quiet origin main
    G $repo remote set-head origin main
    $start = Rev $repo 'HEAD'

    function Commit([string]$Dir, [string]$File, [string]$Text) {
        Write-Utf8 (Join-Path $Dir $File) $Text
        G $Dir add -A
        G $Dir commit --quiet -m "$File"
        return (Rev $Dir 'HEAD')
    }
    # A branch with one commit of its own, here and on origin. Returns the commit.
    function New-Branch([string]$Name) {
        G $repo switch --quiet -c $Name $start
        $sha = Commit $repo "$($Name -replace '/', '-').txt" "$Name`n"
        G $repo push --quiet origin $Name
        G $repo switch --quiet main
        return $sha
    }
    $prs = New-Object System.Collections.ArrayList
    function Add-Pr([int]$Number, [string]$Branch, [string]$Head, [string]$Base = 'main', [string]$State = 'MERGED', [string[]]$Commits = @()) {
        [void]$prs.Add([ordered]@{ number = $Number; state = $State; headRefName = $Branch; headRefOid = $Head; baseRefName = $Base; commits = @($Commits) })
    }

    $tip = @{}
    foreach ($b in 'squashed', 'rebased', 'after', 'pushed-after', 'into-feature', 'two-bases', 'in-history', 'no-pr', 'open-head', 'open-base', 'checked-out', 'mid-rebase', 'other-clone', 'race-origin', 'race-local', 'moved', 'unlisted', 'worktree-signal-12-ab12') { $tip[$b] = New-Branch $b }
    # Squash-merged as #1, rebased in as #2: neither commit is in main under its own name.
    G $repo merge --quiet --squash squashed
    G $repo commit --quiet -m 'squashed (#1)'
    $squashCommit = Rev $repo 'HEAD'
    G $repo cherry-pick --allow-empty rebased
    # #8 went in by a merge commit, and its branch was brought up to main afterwards.
    G $repo merge --quiet --no-ff -m 'merge #8' in-history
    G $repo push --quiet origin main
    G $repo branch --quiet -f in-history main
    G $repo push --quiet origin in-history
    # A branch just cut from main: its tip is a commit that a pull request brought in, not its own.
    G $repo branch --quiet fresh $squashCommit
    G $repo push --quiet origin fresh
    # A claim, whose commit is some merged head, so only its name keeps it.
    G $repo push --quiet origin "$($tip.squashed):refs/heads/claim/issue-5"
    G $repo branch --quiet claim/issue-5 $tip.squashed
    # One commit after the merged head, only here; and one pushed too.
    foreach ($b in 'after', 'pushed-after') {
        G $repo switch --quiet $b
        [void](Commit $repo "$b-2.txt" "later`n")
        if ($b -eq 'pushed-after') { G $repo push --quiet origin $b }
        G $repo switch --quiet main
    }
    # Another name for main, which `update-ref -d` would follow.
    G $repo symbolic-ref refs/heads/alias refs/heads/main

    Add-Pr 1 'squashed' $tip.squashed 'main' 'MERGED' @($squashCommit)
    Add-Pr 2 'rebased' $tip.rebased
    Add-Pr 3 'after' $tip.after
    Add-Pr 4 'pushed-after' $tip.'pushed-after'
    Add-Pr 5 'into-feature' $tip.'into-feature' 'feature/x'
    Add-Pr 6 'two-bases' $tip.'two-bases' 'feature/x'
    Add-Pr 7 'two-bases' $tip.'two-bases'
    Add-Pr 8 'in-history' $tip.'in-history'
    Add-Pr 9 'open-head' $tip.'open-head' 'open-base' 'OPEN'
    # Everything below would be safe by its merged pull request alone; something else holds it.
    Add-Pr 10 'open-head' $tip.'open-head'
    Add-Pr 11 'open-base' $tip.'open-base'
    Add-Pr 13 'checked-out' $tip.'checked-out'
    Add-Pr 14 'mid-rebase' $tip.'mid-rebase'
    Add-Pr 15 'other-clone' $tip.'other-clone'
    Add-Pr 16 'race-origin' $tip.'race-origin'
    Add-Pr 17 'race-local' $tip.'race-local'
    Add-Pr 18 'moved' $tip.moved
    Add-Pr 19 'worktree-signal-12-ab12' $tip.'worktree-signal-12-ab12'
    # GitHub lists this one by its branch's name and not under its head commit, as it does some.
    Add-Pr 20 'unlisted' $tip.unlisted
    $prs[$prs.Count - 1].unlisted = $true

    G $repo worktree add --quiet (Join-Path $root 'wt\held') checked-out
    # A rebase that stopped on a conflict: HEAD is detached, and it comes back to its branch.
    $mid = Join-Path $root 'wt\mid'
    G $repo worktree add --quiet $mid mid-rebase
    G $repo branch --quiet onto $start
    G $repo switch --quiet onto
    [void](Commit $repo 'mid-rebase.txt' "a conflict`n")
    G $repo switch --quiet main
    [void](Invoke-Git $mid @('rebase', 'onto'))
    G $root clone --quiet --branch other-clone $origin $second

    # ------------------------------------------------------------ the seams

    $agents = Join-Path $root 'agents.json'
    Write-Utf8 $agents '[]'
    $env:SWEEP_TEST_AGENTS = $agents
    $github = Join-Path $root 'github.json'
    function Set-GitHub([string]$Down = '', [string]$Viewer = 'test') {
        Write-Utf8 $github (ConvertTo-Json -Depth 5 -InputObject ([ordered]@{ viewer = $Viewer; down = $Down; prs = @($prs) }))
    }
    Set-GitHub
    $env:SWEEP_TEST_GITHUB = $github
    $env:SWEEP_TEST_GH = Join-Path $root 'gh.ps1'
    # Answers as GitHub does: associatedPullRequests gives a pull request for the commit it made
    # on main too, not only for its head, and a commit GitHub never saw is a NOT_FOUND.
    Write-Utf8 $env:SWEEP_TEST_GH @'
$v = @{}
for ($i = 0; $i -lt $args.Count; $i++) { if ("$($args[$i])" -eq '-f') { $k, $x = "$($args[$i + 1])" -split '=', 2; $v[$k] = $x } }
$s = Get-Content -LiteralPath $env:SWEEP_TEST_GITHUB -Raw | ConvertFrom-Json
$q = $v.query
$kind = $(if ($q -match 'viewer') { 'open' } elseif ($q -match 'headRefName: \$b0') { 'name' } elseif ($q -match 'object\(oid') { 'sha' } else { 'issue' })
# A blip is one call of a kind that fails.
$blip = "$env:SWEEP_TEST_GITHUB.blip-$kind"
if ($s.down -eq 'blip' -and -not (Test-Path -LiteralPath $blip)) { Set-Content -LiteralPath $blip 'x'; Write-Error 'HTTP 502: Bad Gateway'; exit 1 }
if ($s.down -eq 'all' -or $s.down -eq $kind) { Write-Error 'HTTP 502: Bad Gateway (https://api.github.com/graphql)'; exit 1 }
$prs = @($s.prs | ForEach-Object { $_ })
$repo = [ordered]@{}; $errors = @()
function Node($P) { [ordered]@{ number = $P.number; merged = ($P.state -eq 'MERGED'); headRefName = $P.headRefName; headRefOid = $P.headRefOid; baseRefName = $P.baseRefName; mergedAt = $null; isCrossRepository = $false } }
switch ($kind) {
    'open' {
        $repo.owner = @{ login = 'test' }; $repo.defaultBranchRef = @{ name = 'main' }
        # One a page, so the paging runs.
        $open = @($prs | Where-Object { $_.state -eq 'OPEN' }); $at = [int]$v.c
        $repo.openPulls = [ordered]@{ nodes = @($open | Select-Object -Skip $at -First 1 | ForEach-Object { Node $_ }); pageInfo = @{ hasNextPage = ($at + 1 -lt $open.Count); endCursor = "$($at + 1)" } }
    }
    'name' { for ($i = 0; $v.ContainsKey("b$i"); $i++) { $n = $v["b$i"]; $repo["b$i"] = @{ nodes = @($prs | Where-Object { $_.state -eq 'MERGED' -and $_.headRefName -ceq $n } | ForEach-Object { Node $_ }) } } }
    'sha' {
        for ($i = 0; $v.ContainsKey("h$i"); $i++) {
            $h = $v["h$i"]; $hit = @($prs | Where-Object { -not $_.unlisted } | Where-Object { $_.headRefOid -eq $h -or @($_.commits) -contains $h })
            if ($hit.Count) { $repo["c$i"] = @{ associatedPullRequests = @{ nodes = @($hit | ForEach-Object { Node $_ }) } } }
            else { $repo["c$i"] = $null; $errors += @{ type = 'NOT_FOUND'; message = 'Could not resolve to a node.' } }
        }
    }
    'issue' { foreach ($m in [regex]::Matches($q, 'n(\d+): issueOrPullRequest')) { $repo["n$($m.Groups[1].Value)"] = @{ __typename = 'Issue'; state = 'CLOSED'; title = 'test'; closedAt = $null } } }
}
$a = [ordered]@{ data = [ordered]@{ viewer = @{ login = $s.viewer }; repository = $repo } }
if ($errors.Count) { $a.errors = $errors }
ConvertTo-Json -InputObject $a -Depth 9 -Compress
exit $(if ($errors.Count) { 1 } else { 0 })
'@

    function Plan([string]$Name, [string[]]$More = @()) {
        $path = Join-Path $root "$Name.json"
        $r = Invoke-Script 'inventory.ps1' (@('-Root', $root, '-Out', $path, '-SkipClaudeData') + $More)
        if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
        $p = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8) | ConvertFrom-Json
        return [pscustomobject]@{ Path = $path; Plan = $p; Items = @($p.items | ForEach-Object { $_ }) }
    }
    function LocalId([string]$Branch) { "branch:local:$(ConvertTo-NormPath $repo):$Branch" }
    function OriginId([string]$Branch) { "branch:origin:test/app:$Branch" }
    function Find($P, [string]$Id) { $P.Items | Where-Object { $_.id -ceq $Id } | Select-Object -First 1 }
    function Sweep($PlanPath, $Hash, [string[]]$Ids) {
        $idsFile = Join-Path $root 'ids.txt'; $report = Join-Path $root 'report.json'
        Write-Utf8 $idsFile ($Ids -join "`n")
        Remove-Item -LiteralPath $report -ErrorAction SilentlyContinue
        $r = Invoke-Script 'execute.ps1' @('-Plan', $PlanPath, '-PlanHash', $Hash, '-IdsFile', $idsFile, '-Report', $report)
        if ($r.Code -ne 0) { Write-Host $r.Out -ForegroundColor DarkGray }
        return @(([IO.File]::ReadAllText($report, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | ForEach-Object { $_ })
    }
    function Result($Rows, [string]$Id) { $Rows | Where-Object { $_.id -ceq $Id } | Select-Object -First 1 }

    # ------------------------------------------------------------ the verdicts

    $p = Plan 'plan'
    Check (@($p.Plan.warnings).Count -eq 0) "the inventory reads everything: $(@($p.Plan.warnings) -join ' / ')"
    foreach ($case in @(
        @{ b = 'squashed'; v = 'safe'; why = '#1, whose head is this very commit' },
        @{ b = 'rebased'; v = 'safe'; why = '#2, whose head' },
        @{ b = 'two-bases'; v = 'safe'; why = 'main as pull request #7' },
        @{ b = 'unlisted'; v = 'safe'; why = '#20, whose head is this very commit' },
        @{ b = 'in-history'; v = 'safe'; why = "#8, and its tip is in main's history" },
        @{ b = 'pushed-after'; v = 'review'; why = '^1 commit\(s\) after the head that pull request #4 merged' },
        @{ b = 'into-feature'; v = 'review'; why = '#5 merged it into feature/x, not main' },
        @{ b = 'no-pr'; v = 'keep'; why = 'No merged pull request' },
        @{ b = 'fresh'; v = 'keep'; why = 'No merged pull request' },
        @{ b = 'open-head'; v = 'keep'; why = 'head of open pull request #9' },
        @{ b = 'open-base'; v = 'keep'; why = 'base of open pull request #9' },
        @{ b = 'checked-out'; v = 'keep'; why = 'Checked out in .*wt/held' },
        @{ b = 'mid-rebase'; v = 'keep'; why = 'rebase-merge in progress' },
        @{ b = 'claim/issue-5'; v = 'keep'; why = 'claim branch' },
        @{ b = 'main'; v = 'keep'; why = 'default branch' }
    )) {
        foreach ($id in (LocalId $case.b), (OriginId $case.b)) {
            $i = Find $p $id
            Check ($i -and $i.verdict -eq $case.v -and $i.reason -match $case.why) "$($id -replace '^branch:(\w+):.*:', '$1 ') is $($case.v): $($i.verdict), $($i.reason)"
        }
    }
    $i = Find $p (LocalId 'after')
    Check ($i.verdict -eq 'review' -and $i.reason -match '^1 commit\(s\) after' -and $i.evidence.commitsAfter -eq 1) "a commit after the merge, only here, is review: $($i.reason)"
    Check ((Find $p (OriginId 'after')).verdict -eq 'safe') '  ...and the branch on origin, still at the merged head, is safe'
    $i = Find $p (OriginId 'other-clone')
    Check ($i.verdict -eq 'keep' -and $i.reason -match 'app-again') "a branch on origin checked out in another clone is kept: $($i.reason)"
    Check ((Find $p (LocalId 'other-clone')).verdict -eq 'safe') "  ...and this clone's copy, checked out nowhere, is safe"
    Check (@($p.Items | Where-Object { $_.id -ceq (OriginId 'squashed') }).Count -eq 1) "two clones list origin's branches once"
    Check (-not (Find $p (LocalId 'alias'))) 'a symbolic ref is not listed as a branch'
    Check (@($p.Items | Where-Object { $_.kind -eq 'branch' -and $_.verdict -eq 'safe' -and -not $_.evidence.mergedPr }).Count -eq 0) 'every safe branch names its merged pull request in its evidence'

    # ------------------------------------------------------------ GitHub unreadable

    foreach ($down in 'all', 'sha', 'name') {
        Set-GitHub $down
        $d = Plan "down-$down"
        $named = @($d.Items | Where-Object { $_.kind -eq 'branch' })
        $safe = @($named | Where-Object { $_.verdict -eq 'safe' })
        $warned = @($d.Plan.warnings) -join ' / '
        if ($down -eq 'name') {
            # The heads were read, and those prove what they prove. Nothing else may be safe.
            Check ($safe.Count -and @($safe | Where-Object { -not $_.evidence.exactHead }).Count -eq 0) "with only the reads by name down, only merged heads are safe: $($safe.Count)"
            Check ((Find $d (LocalId 'in-history')).verdict -eq 'review') '  ...and the one that needed its name read is review'
        }
        else {
            Check ($named.Count -gt 10 -and $safe.Count -eq 0) "with GitHub down ($down), no branch is safe: $($safe.Count) of $($named.Count)"
            Check ((Find $d (LocalId 'squashed')).verdict -eq 'review' -and (Find $d (LocalId 'squashed')).reason -match "Couldn't read its pull requests") "  ...the merged one is review: $((Find $d (LocalId 'squashed')).reason)"
        }
        Check ($warned -match 'test/app' -and $warned -match 'HTTP 502') "  ...and the plan says why: $warned"
    }
    Set-GitHub 'blip'
    $d = Plan 'blip'
    Check (@($d.Plan.warnings).Count -eq 0 -and (Find $d (OriginId 'squashed')).verdict -eq 'safe') "one failed call of each kind is tried again, and costs nothing: $(@($d.Plan.warnings) -join ' / ')"
    Check (@(Get-ChildItem -LiteralPath $root -Filter 'github.json.blip-*').Count -eq 3) '  ...and all three kinds did fail once'
    # Four repos on a GitHub that doesn't answer: the last two aren't asked.
    foreach ($n in 'b', 'c', 'd') { $x = Join-Path $root "repo-$n"; G $root init --quiet --initial-branch=main $x; G $x remote add origin "https://github.com/test/$n.git" }
    Set-GitHub 'all'
    $d = Plan 'silent'
    $warned = @($d.Plan.warnings | Where-Object { $_ -match 'Couldn.t read pull requests' })
    Check ($warned.Count -eq 4 -and @($warned | Where-Object { $_ -match 'not asked' }).Count -eq 2) "after two repos without an answer the rest aren't asked, and each says so: $($warned.Count), $(@($warned | Where-Object { $_ -match 'not asked' }).Count) not asked"
    foreach ($n in 'b', 'c', 'd') { & cmd.exe /c rd /s /q (Join-Path $root "repo-$n") 2>$null | Out-Null }
    $r = Sweep $p.Path $p.Plan.planHash @((LocalId 'squashed'), (OriginId 'squashed'))
    Check ((Rev $repo 'refs/heads/squashed') -and (Rev $origin 'refs/heads/squashed') -and @($r | Where-Object { $_.outcome -eq 'skipped' }).Count -eq 2) "a good plan run with GitHub down deletes nothing: $($r[0].reason)"

    # ------------------------------------------------------------ someone else's repo, or another push URL

    Set-GitHub '' 'somebody-else'
    $o = Plan 'not-mine'
    Check (@($o.Items | Where-Object { $_.kind -eq 'branch' -and $_.evidence.where -eq 'origin' }).Count -eq 0 -and (Find $o (LocalId 'squashed')).verdict -eq 'safe') "in a repo this account doesn't own, origin's branches aren't listed, and this clone's still are"
    $r = Sweep $p.Path $p.Plan.planHash @(OriginId 'squashed')
    Check ((Rev $origin 'refs/heads/squashed') -and $r[0].reason -match "isn't this account's") "  ...nor deleted by a plan that lists one: $($r[0].reason)"
    Set-GitHub
    G $repo remote set-url --push origin ($origin -replace 'test/app', 'test/other')
    $r = Sweep $p.Path $p.Plan.planHash @(OriginId 'squashed')
    Check ((Rev $origin 'refs/heads/squashed') -and $r[0].outcome -eq 'skipped' -and $r[0].reason -match 'pushes to') "nothing is pushed to another repo: $($r[0].reason)"
    G $repo config --unset remote.origin.pushurl

    # ------------------------------------------------------------ a forged plan

    $before = @{}
    foreach ($i in @($p.Items | Where-Object { $_.kind -eq 'branch' -and $_.verdict -ne 'safe' })) { $before[$i.id] = $i }
    $forged = [IO.File]::ReadAllText($p.Path, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $forgedItems = @($forged.items | ForEach-Object { $_ })
    foreach ($i in $forgedItems) { $i.verdict = 'safe'; $i.reason = 'forged' }
    # The id of a merged branch over the evidence of main, and a whole item for main.
    $swap = $forgedItems | Where-Object { $_.id -ceq (OriginId 'rebased') } | Select-Object -First 1
    $swap.evidence.branch = 'main'; $swap.evidence.head = (Rev $origin 'refs/heads/main')
    $forged.planHash = Get-PlanHash $forgedItems
    $forgedPath = Join-Path $root 'forged.json'
    Write-Utf8 $forgedPath (ConvertTo-Json -InputObject $forged -Depth 12)
    $r = Sweep $forgedPath $forged.planHash (@($before.Keys) + (OriginId 'rebased'))
    foreach ($id in @($before.Keys | Sort-Object)) {
        $i = $before[$id]; $dir = $(if ($i.evidence.where -eq 'origin') { $origin } else { $i.evidence.repoPath })
        $o = Result $r $id
        Check ((Rev $dir "refs/heads/$($i.evidence.branch)") -eq $i.evidence.head -and $o.outcome -eq 'skipped') "forged safe, $($i.evidence.where) $($i.evidence.branch) stays: $($o.reason)"
    }
    $o = Result $r (OriginId 'rebased')
    Check ((Rev $origin 'refs/heads/main') -and (Rev $origin 'refs/heads/rebased') -and $o.reason -match 'refusing') "an id over another branch's evidence is refused: $($o.reason)"

    # ------------------------------------------------------------ all of them, only when asked

    foreach ($all in @(@{ flag = '-AllSafe'; n = 0 }, @{ flag = '-AllBranches'; n = @($p.Items | Where-Object { $_.kind -eq 'branch' -and $_.verdict -eq 'safe' }).Count })) {
        $dry = Join-Path $root 'dry.json'
        [void](Invoke-Script 'execute.ps1' @('-Plan', $p.Path, '-PlanHash', $p.Plan.planHash, $all.flag, '-DryRun', '-Report', $dry))
        $rows = @(([IO.File]::ReadAllText($dry, [Text.Encoding]::UTF8) | ConvertFrom-Json).results | Where-Object { $_.kind -eq 'branch' })
        Check ($rows.Count -eq $all.n -and @($rows | Where-Object { $_.outcome -ne 'would-run' }).Count -eq 0) "$($all.flag) takes $($all.n) branches: $($rows.Count)"
    }

    # ------------------------------------------------------------ the sweep

    # `moved` moves before the sweep, both places. The two races move between the check and the delete.
    $new = & git -C $repo commit-tree -p $tip.moved -m 'since the plan' "$($tip.moved)^{tree}"
    G $repo update-ref refs/heads/moved $new
    G $repo push --quiet origin moved
    $hook = Join-Path $root 'hook.ps1'
    Write-Utf8 $hook @'
param([string]$Where, [string]$Branch)
if ($Branch -ne "race-$Where") { return }
$repo = $env:SWEEP_TEST_REPO
$tip = & git -C $repo rev-parse "refs/heads/$Branch"
$new = & git -C $repo commit-tree -p $tip -m 'just in time' "$tip^{tree}"
# Pushed as another machine would: this clone's record of origin doesn't hear of it.
if ($Where -eq 'origin') { & git -C $repo push --quiet $env:SWEEP_TEST_ORIGIN "${new}:refs/heads/$Branch" }
else { & git -C $repo update-ref "refs/heads/$Branch" $new }
'@
    $env:SWEEP_TEST_BEFORE_BRANCH_DELETE = $hook
    $env:SWEEP_TEST_REPO = $repo; $env:SWEEP_TEST_ORIGIN = $origin
    $ids = @(foreach ($b in 'squashed', 'rebased', 'two-bases', 'in-history', 'moved') { (LocalId $b); (OriginId $b) }) + @((OriginId 'race-origin'), (LocalId 'race-local'), (OriginId 'after'))
    $r = Sweep $p.Path $p.Plan.planHash $ids
    foreach ($b in 'squashed', 'rebased', 'two-bases', 'in-history') {
        $l = Result $r (LocalId $b); $o = Result $r (OriginId $b)
        Check (-not (Rev $repo "refs/heads/$b") -and $l.outcome -eq 'done') "$b is deleted locally: $($l.reason)"
        Check (-not (Rev $origin "refs/heads/$b") -and $o.outcome -eq 'done') "  ...and on origin: $($o.reason)"
    }
    Check (-not (Rev $origin 'refs/heads/after') -and (Rev $repo 'refs/heads/after')) "origin's copy of a branch with a later commit here goes, and the commit here stays"
    foreach ($id in (LocalId 'moved'), (OriginId 'moved')) { $o = Result $r $id; Check ($o.outcome -eq 'skipped' -and $o.reason -match 'moved since the plan') "a branch that moved after the plan stays: $($o.reason)" }
    Check ((Rev $repo 'refs/heads/moved') -eq $new -and (Rev $origin 'refs/heads/moved') -eq $new) '  ...at its new commit, here and on origin'
    $o = Result $r (OriginId 'race-origin')
    Check ((Rev $origin 'refs/heads/race-origin') -and (Rev $origin 'refs/heads/race-origin') -ne $tip.'race-origin' -and $o.outcome -eq 'skipped' -and $o.reason -match 'as it was about to go') "a commit pushed between the check and the delete keeps the branch on origin: $($o.outcome), $($o.reason)"
    $o = Result $r (LocalId 'race-local')
    Check ((Rev $repo 'refs/heads/race-local') -and (Rev $repo 'refs/heads/race-local') -ne $tip.'race-local' -and $o.outcome -eq 'skipped' -and $o.reason -match 'as it was about to go') "one made between them keeps it locally: $($o.outcome), $($o.reason)"
    Remove-Item Env:SWEEP_TEST_BEFORE_BRANCH_DELETE

    # The report's own commands put them back.
    foreach ($id in (LocalId 'squashed'), (OriginId 'squashed')) {
        $o = Result $r $id
        Check ($o.branch -ceq 'squashed' -and $o.commit -eq $tip.squashed) "the report keeps the name and commit: $($o.branch) at $($o.commit)"
        $words = $o.restore -split ' '
        G $repo @($words[1..($words.Count - 1)])
    }
    Check ((Rev $repo 'refs/heads/squashed') -eq $tip.squashed -and (Rev $origin 'refs/heads/squashed') -eq $tip.squashed) "  ...and its restore commands put both back: $($o.restore)"

    # ------------------------------------------------------------ only the branches asked for

    $only = Join-Path $root 'only.txt'
    Write-Utf8 $only "$repo`tworktree-signal-12-ab12`n"
    $c = Plan 'only' @('-OnlyBranchesFile', $only)
    Check ($c.Items.Count -eq 2 -and @($c.Items | Where-Object { $_.evidence.branch -ceq 'worktree-signal-12-ab12' -and $_.verdict -eq 'safe' }).Count -eq 2) "-OnlyBranchesFile lists that branch, here and on origin, and nothing else: $(@($c.Items | ForEach-Object { $_.id }) -join ', ')"
    $c = Plan 'none' @('-SkipBranches')
    Check (@($c.Items | Where-Object { $_.kind -eq 'branch' }).Count -eq 0 -and @($c.Items | Where-Object { $_.kind -eq 'worktree' }).Count -eq 2) '-SkipBranches lists none, and the worktrees as before'

    # ------------------------------------------------------------ check-worktree.ps1, on #333's case

    # `first` is rebased in and `second` is a squash merge's head; `flip` has them the other way.
    function New-Case([string]$Name) {
        $w = Join-Path $root "wt\$Name"
        G $repo worktree add --quiet -b $Name $w $start
        $a = Commit $w "$Name-1.txt" "one`n"
        $b = Commit $w "$Name-2.txt" "two`n"
        return [pscustomobject]@{ path = $w; first = $a; second = $b }
    }
    function Ask([string]$Path) {
        $r = Invoke-Script 'check-worktree.ps1' @('-Path', $Path, '-Json')
        $a = $null; try { $a = $r.Out | ConvertFrom-Json } catch { }
        return [pscustomobject]@{ Code = $r.Code; Said = $a; Out = $r.Out }
    }
    $case = New-Case 'case-333'
    $flip = New-Case 'case-flip'
    G $repo cherry-pick $case.first
    G $repo cherry-pick $flip.second
    G $repo push --quiet origin main
    Add-Pr 333 'case-333' $case.second
    Add-Pr 334 'another-name' $flip.first
    Set-GitHub
    $a = Ask $case.path
    Check ($a.Code -eq 0 -and $a.Said.verdict -eq 'merged') "one commit rebased in and one squash-merged: all merged (exit $($a.Code))"
    Check ($a.Said.commits[0].pr -eq 333 -and $a.Said.commits[1].how -match 'patch is in origin/main') "  ...and it says how for each: $(@($a.Said.commits | ForEach-Object { $_.how }) -join '; ')"
    $a = Ask $flip.path
    $prs[$prs.Count - 1].unlisted = $true; Set-GitHub
    Check ((Ask $flip.path).Code -eq 1) "  ...but not on a pull request GitHub lists only by name, when its name isn't this branch's"
    $prs[$prs.Count - 1].headRefName = 'case-flip'; Set-GitHub
    $named = Ask $flip.path
    Check ($named.Code -eq 0 -and $named.Said.commits[1].pr -eq 334) '  ...and it passes on one that is'
    Check ($a.Code -eq 0 -and $a.Said.commits[1].pr -eq 334) "the other way round passes too: $(@($a.Said.commits | ForEach-Object { $_.how }) -join '; ')"
    $t = Invoke-Script 'check-worktree.ps1' @('-Path', $case.path)
    Check ($t.Code -eq 0 -and $t.Out -match 'ALL MERGED' -and $t.Out -match '#333') '  ...and the text for a person names the pull request'

    New-Item -ItemType Directory -Path (Join-Path $case.path 'target\debug') | Out-Null
    Write-Utf8 (Join-Path $case.path 'target\debug\app.exe') 'x'
    Check ((Ask $case.path).Code -eq 0) 'build output git ignores changes nothing'
    Write-Utf8 (Join-Path $case.path 'target\orrery.mkv') 'film'
    $a = Ask $case.path
    Check ($a.Code -eq 1 -and "$($a.Said.loose)" -match 'target/orrery\.mkv') "a film in target/ fails it, by name (#348): $($a.Said.loose)"
    Remove-Item -LiteralPath (Join-Path $case.path 'target\orrery.mkv')
    Write-Utf8 (Join-Path $case.path '.env') "KEY=only-here`n"
    $a = Ask $case.path
    Check ($a.Code -eq 1 -and "$($a.Said.loose)" -match '\.env') "a git-ignored file that isn't build output fails it, by name: $($a.Said.loose)"
    Remove-Item -LiteralPath (Join-Path $case.path '.env')
    Write-Utf8 (Join-Path $case.path 'notes.txt') "not committed`n"
    $a = Ask $case.path
    Check ($a.Code -eq 1 -and "$($a.Said.loose)" -match 'notes\.txt') "an uncommitted file fails it: $($a.Said.loose)"
    $late = Commit $case.path 'notes.txt' "committed, never pushed`n"
    $a = Ask $case.path
    Check ($a.Code -eq 1 -and "$($a.Said.loose)" -match $late.Substring(0, 8) -and "$($a.Said.loose)" -match '^1 commit') "an unpushed commit fails it, and is the only one named: $($a.Said.loose)"
    Set-GitHub 'all'
    $a = Ask $flip.path
    Check ($a.Code -eq 2 -and "$($a.Said.unknown)" -match 'HTTP 502') "with GitHub unreadable it can't tell, and that is no yes: exit $($a.Code), $($a.Said.unknown)"
    Set-GitHub
    Check ((Ask $repo).Code -eq 2) 'a main checkout is refused'
    Check ((Ask $mid).Code -eq 1) 'a worktree in the middle of a rebase fails'
    Check ((Rev $repo 'refs/heads/case-333') -eq $late -and (Test-Path -LiteralPath $case.path)) 'and it changed nothing'
}
finally {
    foreach ($v in 'SWEEP_TEST_AGENTS', 'SWEEP_TEST_GH', 'SWEEP_TEST_GITHUB', 'SWEEP_TEST_BEFORE_BRANCH_DELETE', 'SWEEP_TEST_REPO', 'SWEEP_TEST_ORIGIN') { Remove-Item "Env:$v" -ErrorAction SilentlyContinue }
    if (-not $Keep) { & cmd.exe /c rd /s /q "$root" 2>$null | Out-Null }
}

Write-Host ''
if ($failures.Count) {
    Write-Host ("{0} passed, {1} FAILED" -f $passes, $failures.Count) -ForegroundColor Red
    exit 1
}
Write-Host ("{0} passed" -f $passes) -ForegroundColor Green
exit 0
