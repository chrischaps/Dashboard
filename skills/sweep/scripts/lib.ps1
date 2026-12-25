# Shared probes for Sweep. Everything in this file only reads state; the executor
# (execute.ps1) is the one place that changes anything.
# Windows PowerShell 5.1 compatible: no ?:, no ??, and ConvertFrom-Json arrays are
# enumerated through the pipeline before use.

$ErrorActionPreference = 'Stop'

function ConvertTo-NormPath([string]$Path) {
    if (-not $Path) { return $null }
    return ($Path -replace '\\', '/').TrimEnd('/').ToLowerInvariant()
}

function Test-PathWithin([string]$Child, [string]$Parent) {
    $c = ConvertTo-NormPath $Child
    $p = ConvertTo-NormPath $Parent
    if (-not $c -or -not $p) { return $false }
    return ($c -eq $p) -or $c.StartsWith($p + '/')
}

# --no-optional-locks: otherwise `git status` takes index.lock and rewrites the index of
# every worktree it reads, which is a write, can collide with a live agent's commit, and
# moves the lastIndexWriteAt that the evidence reports.
function Invoke-Git([string]$Dir, [string[]]$GitArgs) {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $out = & git --no-optional-locks -C $Dir @GitArgs 2>$null
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prev
    return [pscustomobject]@{ Code = $code; Out = @($out | Where-Object { $_ -ne $null }) }
}

function ConvertFrom-JsonArray([string]$Text) {
    if (-not $Text) { return @() }
    return @(ConvertFrom-Json $Text | ForEach-Object { $_ })
}

# ---------------------------------------------------------------- disk

function Get-DiskInfo([string]$Root) {
    $d = New-Object System.IO.DriveInfo ((Split-Path -Qualifier $Root))
    return [ordered]@{
        drive      = $d.Name.TrimEnd('\')
        freeBytes  = [int64]$d.AvailableFreeSpace
        usedBytes  = [int64]($d.TotalSize - $d.TotalFreeSpace)
        totalBytes = [int64]$d.TotalSize
    }
}

# Sizes folders with parallel `robocopy /L` in a runspace pool. `du` takes more than
# 20 minutes on a few hundred GB of cargo targets here; this takes about a minute.
function Start-DirSizes([string[]]$Paths, [int]$Throttle = 8) {
    $pool = [runspacefactory]::CreateRunspacePool(1, $Throttle)
    $pool.Open()
    $probe = {
        param($dir)
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $out = & robocopy.exe $dir NULL /L /S /BYTES /NFL /NDL /NJH /NC /NS /NP /XJ /R:0 /W:0 2>$null
        $bytes = $null; $files = $null
        foreach ($l in $out) {
            if ($l -match '^\s*Bytes\s*:\s*(\d+)') { $bytes = [int64]$Matches[1] }
            elseif ($l -match '^\s*Files\s*:\s*(\d+)') { $files = [int64]$Matches[1] }
        }
        [pscustomobject]@{ Path = $dir; Bytes = $bytes; Files = $files; Ms = $sw.ElapsedMilliseconds }
    }
    $jobs = foreach ($p in ($Paths | Select-Object -Unique)) {
        $ps = [powershell]::Create()
        $ps.RunspacePool = $pool
        [void]$ps.AddScript($probe).AddArgument($p)
        [pscustomobject]@{ PS = $ps; Handle = $ps.BeginInvoke(); Path = $p }
    }
    return [pscustomobject]@{ Pool = $pool; Jobs = @($jobs) }
}

function Wait-DirSizes($Handle) {
    $sizes = @{}
    foreach ($j in $Handle.Jobs) {
        $r = @($j.PS.EndInvoke($j.Handle)) | Select-Object -First 1
        $sizes[(ConvertTo-NormPath $j.Path)] = $r
        $j.PS.Dispose()
    }
    $Handle.Pool.Close()
    return $sizes
}

# `claude purge <path> --dry-run` for every missing project path, $Throttle at a time (#304).
# Each one starts a Node process and takes about 2 s: one after another, 319 paths took 17
# minutes, and a Signal sweep hit claude -p's 20-minute background limit. 16 at once took
# 4.3 s. A dry run only reads. Returns path -> its output lines, stderr included, as the
# serial `2>&1` gave them. $OnDone(done, total) is called as each one is collected.
function Invoke-PurgeDryRuns([string[]]$Paths, [int]$Throttle = 8, [scriptblock]$OnDone) {
    $result = @{}
    if (-not $Paths -or $Paths.Count -eq 0) { return $result }
    $pool = [runspacefactory]::CreateRunspacePool(1, $Throttle)
    $pool.Open()
    $probe = {
        param($p)
        $ErrorActionPreference = 'Continue'
        @(& claude purge $p --dry-run 2>&1 | ForEach-Object { "$_" })
    }
    try {
        $jobs = @(foreach ($p in $Paths) {
            $ps = [powershell]::Create()
            $ps.RunspacePool = $pool
            [void]$ps.AddScript($probe).AddArgument($p)
            [pscustomobject]@{ PS = $ps; Handle = $ps.BeginInvoke(); Path = $p }
        })
        $done = 0
        foreach ($j in $jobs) {
            $out = @($j.PS.EndInvoke($j.Handle) | ForEach-Object { "$_" })
            $err = @($j.PS.Streams.Error | ForEach-Object { "$_" })
            $result[$j.Path] = @($out + $err)
            $j.PS.Dispose()
            $done++
            if ($OnDone) { & $OnDone $done $jobs.Count }
        }
    } finally { $pool.Close() }
    return $result
}

# ---------------------------------------------------------------- processes and sessions

function Get-ProcessTable {
    $procs = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, WorkingSetSize, Name, CommandLine, ExecutablePath)
    $byParent = @{}
    foreach ($p in $procs) {
        $k = [int]$p.ParentProcessId
        if (-not $byParent.ContainsKey($k)) { $byParent[$k] = New-Object System.Collections.ArrayList }
        [void]$byParent[$k].Add($p)
    }
    $byId = @{}
    foreach ($p in $procs) { $byId[[int]$p.ProcessId] = $p }
    # This script and the shells that launched it carry plan paths and ids on their
    # command lines; they must not count as "using" a folder.
    $self = @{}
    $id = $PID
    while ($id -and $byId.ContainsKey($id) -and -not $self.ContainsKey($id)) {
        $self[$id] = $true
        $id = [int]$byId[$id].ParentProcessId
    }
    return [pscustomobject]@{ All = $procs; ById = $byId; ByParent = $byParent; Self = $self }
}

function Get-TreeWorkingSet($Table, [int]$ProcessId) {
    $total = [int64]0
    $seen = @{}
    $stack = New-Object System.Collections.Stack
    $stack.Push($ProcessId)
    while ($stack.Count -gt 0) {
        $id = [int]$stack.Pop()
        if ($seen.ContainsKey($id)) { continue }
        $seen[$id] = $true
        if ($Table.ById.ContainsKey($id)) { $total += [int64]$Table.ById[$id].WorkingSetSize }
        if ($Table.ByParent.ContainsKey($id)) { foreach ($c in $Table.ByParent[$id]) { $stack.Push([int]$c.ProcessId) } }
    }
    return $total
}

# `claude agents --json` is the supported list of live sessions. The per-pid file in
# ~/.claude/sessions adds the entrypoint and when the status last changed.
# An entry can leave fields out: a background job with no live process has no pid and no
# status, only a `state` (#241). So every field is read here, once, into what the rest of
# Sweep can rely on: a status and a kind are always strings, 'unknown' when not given, and
# unknown is never idle. No pid means no process, not pid 0, whose tree is half the machine.
function Get-SessionText($Value, $Default) {
    if ($Value -is [string] -and $Value.Trim()) { return $Value }
    return $Default
}

# What `claude agents --json` printed, as its rows, or why it can't be believed (#325). An empty
# list is an answer: nothing is open. A non-zero exit, or anything that isn't a JSON array of
# objects, is not one, whatever else it printed, so it never reads as "no sessions".
function Read-AgentRows {
    $code = 0; $lines = @(); $thrown = $null
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try {
        if ($env:SWEEP_TEST_AGENTS) { $lines = @(Get-Content -LiteralPath $env:SWEEP_TEST_AGENTS -ErrorAction Stop) }
        else {
            $global:LASTEXITCODE = 0
            $lines = @(& claude agents --json 2>&1)
            $code = $LASTEXITCODE
        }
    } catch { $thrown = $_.Exception.Message }
    $ErrorActionPreference = $prev
    $errs = @($lines | Where-Object { $_ -is [Management.Automation.ErrorRecord] } | ForEach-Object { "$_" })
    $text = (@($lines | Where-Object { $_ -isnot [Management.Automation.ErrorRecord] } | ForEach-Object { "$_" }) -join "`n").Trim()
    $failure = $null; $rows = @()
    if ($thrown) { $failure = "claude agents --json didn't run: $thrown" }
    elseif ($code -ne 0) {
        $said = $(if ($errs.Count) { $errs -join ' ' } else { $text })
        $failure = "claude agents --json exited $code$(if ($said) { ": $said" })"
    }
    elseif (-not $text) { $failure = 'claude agents --json printed nothing.' }
    else {
        $parsed = $false
        if ($text.StartsWith('[')) { try { $rows = @(ConvertFrom-JsonArray $text); $parsed = $true } catch { $rows = @() } }
        if (-not $parsed -or @($rows | Where-Object { $_ -isnot [Management.Automation.PSCustomObject] }).Count) {
            $rows = @()
            $failure = "claude agents --json didn't print a list of sessions: $text"
        }
    }
    return [pscustomobject]@{ Rows = $rows; Failure = $(if ($failure) { Format-ReadCause $failure } else { $null }) }
}

# Returns Sessions, and Failure: why they couldn't be read, or $null. Callers must treat a
# failure as "unknown", as they do Get-Claims' $null, and never as no sessions (#325).
function Get-ClaudeSessions($Table) {
    $read = Read-AgentRows
    return [pscustomobject]@{ Sessions = @(ConvertTo-Sessions $read.Rows $Table); Failure = $read.Failure }
}

function ConvertTo-Sessions($Rows, $Table) {
    $dir = Join-Path $env:USERPROFILE '.claude\sessions'
    foreach ($s in $Rows) {
        $procId = $(if ($s.pid) { [int]$s.pid } else { $null })
        $meta = $null
        $proc = $null
        if ($procId) {
            $file = Join-Path $dir ("{0}.json" -f $procId)
            if (Test-Path -LiteralPath $file) {
                try { $meta = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json } catch { $meta = $null }
            }
            if ($Table.ById.ContainsKey($procId)) { $proc = $Table.ById[$procId] }
        }
        $stopId = Get-StopId $s
        $name = Get-SessionText $s.name $(if ($stopId) { $stopId } else { 'unnamed session' })
        $issue = $null
        if ($name -match '#(\d+)') { $issue = [int]$Matches[1] }
        $statusSince = $null; $entrypoint = $null
        if ($meta) {
            if ($meta.PSObject.Properties['statusUpdatedAt']) { $statusSince = [int64]$meta.statusUpdatedAt }
            if ($meta.PSObject.Properties['entrypoint']) { $entrypoint = $meta.entrypoint }
        }
        [pscustomobject]@{
            pid           = $procId
            sessionId     = Get-SessionText $s.sessionId (Get-SessionText $s.id $null)
            stopId        = $stopId
            name          = $name
            cwd           = Get-SessionText $s.cwd ''
            kind          = Get-SessionText $s.kind 'unknown'
            status        = Get-SessionText $s.status 'unknown'
            entrypoint    = $entrypoint
            startedAt     = [int64]$s.startedAt
            statusSince   = $statusSince
            issueNumber   = $issue
            rssBytes      = $(if ($proc) { [int64]$proc.WorkingSetSize } else { $null })
            treeRssBytes  = $(if ($proc) { Get-TreeWorkingSet $Table $procId } else { $null })
        }
    }
}

# The id `claude stop` takes: the short `id` that `claude agents --json` gives a background
# session, the first 8 characters of its uuid. Handed the full uuid, `claude stop` answers
# "No job matching" (#170), as the Sessions tab and the retirer in signald already know.
function Get-StopId($Session) {
    if ($Session.PSObject.Properties['id'] -and $Session.id) { return [string]$Session.id }
    if ($Session.sessionId) { return ([string]$Session.sessionId).Substring(0, [math]::Min(8, ([string]$Session.sessionId).Length)) }
    return $null
}

# ---------------------------------------------------------------- repos and issues

# ~/dev when it's there; else the first of the roots in Signal's config.local.json that is.
function Get-DefaultRoot {
    $dev = Join-Path $env:USERPROFILE 'dev'
    if (Test-Path -LiteralPath $dev -PathType Container) { return $dev }
    $signal = if ($env:SIGNAL_HOME) { $env:SIGNAL_HOME } else { Join-Path $env:USERPROFILE '.signal' }
    try { $roots = @((Get-Content -LiteralPath (Join-Path $signal 'config.local.json') -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json).roots) }
    catch { $roots = @() }
    foreach ($r in $roots) {
        $path = "$r" -replace '^~(?=$|[\\/])', $env:USERPROFILE.Replace('$', '$$') -replace '/', '\'
        if ($path -and (Test-Path -LiteralPath $path -PathType Container)) { return $path }
    }
    $dev
}

# The main checkouts under the root, and the ones a folder deeper, as in closeout-1984/SkiMountain
# (#349). Only a plain folder is looked into: what is inside a repo or a worktree (a `.git` folder
# or file) belongs to it, and a link would list a repo from elsewhere a second time.
function Get-MainRepos([string]$Root) {
    $link = [IO.FileAttributes]::ReparsePoint
    foreach ($d in @(Get-ChildItem -LiteralPath $Root -Directory)) {
        $git = Join-Path $d.FullName '.git'
        if (Test-Path -LiteralPath $git -PathType Container) { $d.FullName; continue }
        if ((Test-Path -LiteralPath $git) -or ($d.Attributes -band $link)) { continue }
        foreach ($c in @(Get-ChildItem -LiteralPath $d.FullName -Directory -ErrorAction SilentlyContinue)) {
            if (-not ($c.Attributes -band $link) -and (Test-Path -LiteralPath (Join-Path $c.FullName '.git') -PathType Container)) { $c.FullName }
        }
    }
}

# A checkout as the plan names it: its path from the root, so closeout-1984/SkiMountain and
# SkiMountain aren't both "SkiMountain".
function Get-RepoLabel([string]$RepoPath, [string]$Root) {
    $p = $RepoPath -replace '\\', '/'
    $r = ($Root -replace '\\', '/').TrimEnd('/')
    if ((ConvertTo-NormPath $p) -ne (ConvertTo-NormPath $r) -and (Test-PathWithin $p $r)) { return $p.Substring($r.Length + 1).TrimEnd('/') }
    return (Split-Path -Leaf $RepoPath)
}

# A checkout's build output, a repo's or a worktree's: its root target/, and the target/ beside any Cargo.toml git tracks
# deeper in, as a game repo has in engine/ from the engine subtree (#255). Git's own list
# means no walk, and leaves out node_modules and what's inside another target/. A nested
# one counts only if git ignores it, since a folder that happens to be called target beside
# a manifest can be source. `dir` is where its Cargo.toml is, relative to the checkout. One inside
# another that is listed isn't: its bytes are already that one's.
function Get-RepoTargets([string]$RepoPath) {
    $root = Join-Path $RepoPath 'target'
    $listed = @()
    if (Test-Path -LiteralPath $root -PathType Container) { $listed += $root; [pscustomobject]@{ path = $root; dir = $null } }
    $manifests = Invoke-Git $RepoPath @('-c', 'core.quotepath=off', 'ls-files', '--', '*Cargo.toml')
    foreach ($m in $manifests.Out) {
        if ($m -notmatch '^(.+)/Cargo\.toml$') { continue }
        $dir = $Matches[1]
        $path = Join-Path $RepoPath (($dir -replace '/', '\') + '\target')
        if (-not (Test-Path -LiteralPath $path -PathType Container)) { continue }
        if (@($listed | Where-Object { Test-PathWithin $path $_ }).Count) { continue }
        if ((Invoke-Git $RepoPath @('check-ignore', '-q', '--', "$dir/target")).Code -ne 0) { continue }
        $listed += $path
        [pscustomobject]@{ path = $path; dir = $dir }
    }
}

function Get-RepoInfo([string]$RepoPath) {
    $url = (Invoke-Git $RepoPath @('remote', 'get-url', 'origin')).Out | Select-Object -First 1
    $owner = $null; $name = $null
    if ($url -match 'github\.com[:/]([^/]+)/(.+?)(\.git)?/?$') { $owner = $Matches[1]; $name = $Matches[2] }
    $default = $null
    $sym = Invoke-Git $RepoPath @('symbolic-ref', '--short', 'refs/remotes/origin/HEAD')
    if ($sym.Code -eq 0 -and $sym.Out.Count) { $default = $sym.Out[0] }
    else {
        foreach ($cand in 'origin/main', 'origin/master') {
            if ((Invoke-Git $RepoPath @('rev-parse', '--verify', '--quiet', $cand)).Code -eq 0) { $default = $cand; break }
        }
    }
    return [pscustomobject]@{ path = $RepoPath; remote = $url; owner = $owner; name = $name; defaultRef = $default }
}

# Live claims are `claim/issue-N` branches on origin, pushed by agents on any machine.
# Returns $null when origin can't be reached: callers must treat that as "unknown".
function Get-Claims([string]$RepoPath) {
    $r = Invoke-Git $RepoPath @('ls-remote', 'origin', 'refs/heads/claim/*')
    if ($r.Code -ne 0) { return $null }
    $claims = @{}
    foreach ($l in $r.Out) {
        if ($l -match '^([0-9a-f]+)\s+refs/heads/claim/issue-(\d+)$') { $claims[[int]$Matches[2]] = $Matches[1] }
    }
    return $claims
}

# One GraphQL call for the numbers asked. The query has no double quotes, because Windows
# PowerShell 5.1 mangles embedded quotes in native-command arguments. stderr is kept apart
# from stdout, because it is the only place a failure says why (#257): on a number that
# doesn't resolve, gh exits 1 and still prints the partial answer on stdout. SWEEP_TEST_GH
# names a script that runs in place of `gh`.
function Invoke-IssueQuery([string]$Owner, [string]$Name, [int[]]$Numbers) {
    $fields = ($Numbers | ForEach-Object {
        "n${_}: issueOrPullRequest(number: $_) { __typename ... on Issue { state title closedAt } ... on PullRequest { state title closedAt } }"
    }) -join ' '
    $q = 'query($o: String!, $n: String!) { repository(owner: $o, name: $n) { ' + $fields + ' } }'
    $gh = $(if ($env:SWEEP_TEST_GH) { $env:SWEEP_TEST_GH } else { 'gh' })
    $lines = @(); $code = 0; $thrown = $null
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try {
        $global:LASTEXITCODE = 0
        $lines = @(& $gh api graphql -f "query=$q" -f "o=$Owner" -f "n=$Name" 2>&1)
        $code = $LASTEXITCODE
    } catch {
        # gh missing, or a command line past Windows's limit: it never ran.
        $thrown = $_.Exception.Message; $code = -1
    }
    $ErrorActionPreference = $prev
    $errs = @($lines | Where-Object { $_ -is [Management.Automation.ErrorRecord] } | ForEach-Object { "$_" })
    $outs = @($lines | Where-Object { $_ -isnot [Management.Automation.ErrorRecord] } | ForEach-Object { "$_" })
    return [pscustomobject]@{
        Code = $code
        Out  = ($outs -join "`n")
        Err  = $(if ($thrown) { $thrown } else { $errs -join ' ' })
    }
}

# What a failed read says, on one line and short enough for a plan's warnings.
function Format-ReadCause([string]$Text) {
    $t = ($Text -replace '\s+', ' ').Trim()
    if ($t.Length -gt 300) { $t = $t.Substring(0, 297) + '...' }
    return $t
}

# Reads the state of each number. A failed read tries twice more, asking only for what is
# still unread; a number GitHub says doesn't exist is an answer, not a failure, so it is
# never asked again. Returns:
#   States      number -> state, for every number that was read
#   Unresolved  number -> what GitHub said, for the numbers that don't exist
#   Failure     why the rest couldn't be read; $null when nothing is left unread
#   Attempts    how many calls it took
# A number in neither table has no state, and the verdict rules send what names it to review.
function Read-IssueStates([string]$Owner, [string]$Name, [int[]]$Numbers) {
    $read = [pscustomobject]@{ States = @{}; Unresolved = @{}; Failure = $null; Attempts = 0 }
    $nums = @($Numbers | Where-Object { $_ } | Select-Object -Unique)
    if ($env:SWEEP_TEST_ISSUES) { $read.States = Get-TestIssueStates $nums; return $read }
    if ($nums.Count -eq 0) { return $read }
    if (-not $Owner) { $read.Failure = "its origin isn't on GitHub, so there are no issues to read."; return $read }
    $backoffSeconds = @(1, 3)
    $left = $nums
    for ($try = 0; $try -le $backoffSeconds.Count -and $left.Count -gt 0; $try++) {
        if ($try -gt 0) { Start-Sleep -Seconds $backoffSeconds[$try - 1] }
        $read.Attempts++
        $a = Invoke-IssueQuery $Owner $Name $left
        $data = $null
        try { if ($a.Out) { $data = ConvertFrom-Json $a.Out } } catch { $data = $null }
        $errors = @(); if ($data) { $errors = @($data.errors | Where-Object { $_ }) }
        $other = New-Object System.Collections.ArrayList
        foreach ($e in $errors) {
            $last = @($e.path | Where-Object { $_ -ne $null }) | Select-Object -Last 1
            if ($e.type -eq 'NOT_FOUND' -and "$last" -match '^n(\d+)$') { $read.Unresolved[[int]$Matches[1]] = Format-ReadCause $e.message }
            elseif ($e.message) { [void]$other.Add([string]$e.message) }
        }
        $repo = $(if ($data -and $data.data) { $data.data.repository } else { $null })
        foreach ($n in $left) {
            $node = $(if ($repo) { $repo."n$n" } else { $null })
            if ($node) {
                $read.States[[int]$n] = [ordered]@{
                    number   = [int]$n
                    type     = $node.__typename
                    state    = $node.state
                    title    = $node.title
                    closedAt = $node.closedAt
                    closed   = ($node.state -eq 'CLOSED' -or $node.state -eq 'MERGED')
                }
            }
        }
        $left = @($left | Where-Object { -not $read.States.ContainsKey([int]$_) -and -not $read.Unresolved.ContainsKey([int]$_) })
        if ($left.Count -eq 0) { $read.Failure = $null; break }
        $cause = $(
            if ($other.Count) { (@($other | Select-Object -Unique) -join '; ') }
            elseif ($a.Err) { $a.Err }
            elseif ($a.Code -ne 0) { "gh exited $($a.Code) and said nothing." }
            elseif (-not $a.Out) { 'gh answered with nothing.' }
            elseif (-not $data) { "gh's answer wasn't JSON: $($a.Out)" }
            else { "gh's answer had no state for $(($left | ForEach-Object { "#$_" }) -join ', ')." }
        )
        $read.Failure = Format-ReadCause $cause
    }
    return $read
}

function Get-IssueStates([string]$Owner, [string]$Name, [int[]]$Numbers) {
    return (Read-IssueStates $Owner $Name $Numbers).States
}

# A squash or rebase merge puts a branch's work in main under new commits, so `git cherry`
# never finds it and the worktree reads as unmerged for good (#300). What proves it merged is
# GitHub: a merged pull request whose head was exactly this commit. Only that counts, so a
# commit made after the merge, or one never pushed, is still unmerged. One GraphQL call per 40
# commits, with the oids as variables, since a query can't hold double quotes (see above).
# Returns:
#   Merged   sha -> { number, baseRefName, mergedAt } for each sha that is a merged PR's head
#   Failure  why a read failed; $null when every sha was read
# One commit can be the head of two of them, into a feature branch and into the default one: with
# $DefaultBranch given, the one into that branch is the one returned (#337).
# SWEEP_TEST_MERGED names a file mapping shas to a PR number (`{ "<sha>": 7 }`).
function Read-MergedPullRequests([string]$Owner, [string]$Name, [string[]]$Shas, [string]$DefaultBranch) {
    $read = [pscustomobject]@{ Merged = @{}; Failure = $null }
    $all = @($Shas | Where-Object { $_ -match '^[0-9a-f]{40}$' } | Select-Object -Unique)
    if ($all.Count -eq 0) { return $read }
    if ($env:SWEEP_TEST_MERGED) {
        $map = Get-Content -LiteralPath $env:SWEEP_TEST_MERGED -Raw | ConvertFrom-Json
        foreach ($s in $all) {
            $n = $map."$s"
            if ($n) { $read.Merged[$s] = [ordered]@{ number = [int]$n; baseRefName = 'main'; mergedAt = $null } }
        }
        return $read
    }
    if (-not $Owner) { $read.Failure = "its origin isn't on GitHub, so no merged pull request can be read."; return $read }
    $gh = $(if ($env:SWEEP_TEST_GH) { $env:SWEEP_TEST_GH } else { 'gh' })
    for ($at = 0; $at -lt $all.Count; $at += 40) {
        $chunk = @($all[$at..([math]::Min($at + 39, $all.Count - 1))])
        $vars = @(); $fields = @(); $ghArgs = @()
        for ($i = 0; $i -lt $chunk.Count; $i++) {
            $vars += "`$h${i}: GitObjectID!"
            $fields += "c${i}: object(oid: `$h${i}) { ... on Commit { associatedPullRequests(first: 10) { nodes { number merged headRefOid baseRefName mergedAt } } } }"
            $ghArgs += '-f'; $ghArgs += "h$i=$($chunk[$i])"
        }
        $q = 'query($o: String!, $n: String!, ' + ($vars -join ', ') + ') { repository(owner: $o, name: $n) { ' + ($fields -join ' ') + ' } }'
        $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        # Twice more when nothing came back at all (#337): one dropped call would hold 40 commits.
        foreach ($wait in 0, 1, 3) {
            if ($wait) { Start-Sleep -Seconds $wait }
            $lines = @(); $thrown = $null
            try { $lines = @(& $gh api graphql -f "query=$q" -f "o=$Owner" -f "n=$Name" @ghArgs 2>&1) } catch { $thrown = $_.Exception.Message }
            $outs = @($lines | Where-Object { $_ -isnot [Management.Automation.ErrorRecord] } | ForEach-Object { "$_" }) -join "`n"
            if ($outs) { break }
        }
        $ErrorActionPreference = $prev
        $errs = @($lines | Where-Object { $_ -is [Management.Automation.ErrorRecord] } | ForEach-Object { "$_" }) -join ' '
        $data = $null
        try { if ($outs) { $data = ConvertFrom-Json $outs } } catch { $data = $null }
        $repo = $(if ($data -and $data.data) { $data.data.repository } else { $null })
        # A commit GitHub has never seen is null with a NOT_FOUND error: unmerged, not a failure.
        $other = @($(if ($data) { @($data.errors | Where-Object { $_ -and $_.type -ne 'NOT_FOUND' } | ForEach-Object { [string]$_.message }) }))
        if (-not $repo -or $other.Count) {
            $read.Failure = Format-ReadCause $(if ($thrown) { $thrown } elseif ($other.Count) { $other -join '; ' } elseif ($errs) { $errs } else { 'gh answered with no repository.' })
        }
        if (-not $repo) { continue }
        for ($i = 0; $i -lt $chunk.Count; $i++) {
            $node = $repo."c$i"
            if (-not $node -or -not $node.associatedPullRequests) { continue }
            $prs = @($node.associatedPullRequests.nodes | Where-Object { $_.merged -and $_.headRefOid -eq $chunk[$i] })
            $pr = @(@($prs | Where-Object { $DefaultBranch -and $_.baseRefName -ceq $DefaultBranch }) + $prs) | Select-Object -First 1
            if ($pr) { $read.Merged[$chunk[$i]] = [ordered]@{ number = [int]$pr.number; baseRefName = $pr.baseRefName; mergedAt = $pr.mergedAt } }
        }
    }
    return $read
}

# The test seams (execute.test.ps1). SWEEP_TEST_AGENTS names a file that stands in for
# `claude agents --json`, and SWEEP_TEST_ISSUES one that maps issue numbers to a state
# (`{ "12": "CLOSED" }`), for a repo whose origin is a local folder rather than GitHub. They
# replace only what Sweep reads: every rule and every re-check still runs. SWEEP_TEST_CLAUDE
# names a script that execute.ps1 runs in place of `claude` for `claude stop`, and
# SWEEP_TEST_BEFORE_WORKTREE one it runs with each worktree's path before that worktree's last
# re-check in phase 3, to change it mid-sweep (#302); SWEEP_TEST_BEFORE_FOLDER does the same for
# each build folder phase 2 deletes (#348). SWEEP_TEST_FREE is one that prints the drive's free
# bytes, for a run to a free-space goal (#351). SWEEP_TEST_GH
# (issue-states.test.ps1) stands in for `gh` one level lower, so a failed read goes through
# the real parsing, retries and warnings.
function Get-TestIssueStates([int[]]$Numbers) {
    $states = @{}
    $map = Get-Content -LiteralPath $env:SWEEP_TEST_ISSUES -Raw | ConvertFrom-Json
    foreach ($n in $Numbers) {
        $st = $map."$n"
        if ($st) {
            $states[[int]$n] = [ordered]@{
                number = [int]$n; type = 'Issue'; state = $st; title = "test #$n"; closedAt = $null
                closed = ($st -eq 'CLOSED' -or $st -eq 'MERGED')
            }
        }
    }
    return $states
}

function Get-Worktrees([string]$RepoPath) {
    $r = Invoke-Git $RepoPath @('worktree', 'list', '--porcelain')
    $all = New-Object System.Collections.ArrayList
    $cur = $null
    foreach ($l in @($r.Out) + @('')) {
        if ($l -eq '') { if ($cur) { [void]$all.Add([pscustomobject]$cur); $cur = $null }; continue }
        $parts = $l -split ' ', 2
        $k = $parts[0]; $v = $(if ($parts.Count -gt 1) { $parts[1] } else { $null })
        switch ($k) {
            'worktree' { $cur = [ordered]@{ path = $v; head = $null; branch = $null; detached = $false; locked = $false; lockReason = $null; prunable = $false; bare = $false } }
            'HEAD'     { $cur.head = $v }
            'branch'   { $cur.branch = $v -replace '^refs/heads/', '' }
            'detached' { $cur.detached = $true }
            'locked'   { $cur.locked = $true; $cur.lockReason = $v }
            'prunable' { $cur.prunable = $true }
            'bare'     { $cur.bare = $true }
        }
    }
    # The first entry is the main checkout.
    return @($all | Select-Object -Skip 1)
}

# Names end in a random tag that can be all digits, so a bare `-N` suffix is trusted only
# when no tag is there: Signal's launcher makes `signal-<n>-<4 hex>` (or several issues, or a
# skill's name, before the tag), and the Claude app makes `claude/<slug>-<6 hex>` branches.
function Get-WorktreeIssueNumber($Wt) {
    if ($Wt.branch -and $Wt.branch -match '(?:^|/)issue-(\d+)$') { return [int]$Matches[1] }
    $leaf = Split-Path -Leaf $Wt.path
    if ($leaf -match '^signal-(\d+)-[0-9a-f]{4}$') { return [int]$Matches[1] }
    if ($leaf -match '^signal-') { return $null }
    if ($Wt.branch -like 'claude/*' -and $leaf -match '-[0-9a-f]{6}$') { return $null }
    if ($leaf -match '-(\d+)$') { return [int]$Matches[1] }
    return $null
}

# What a worktree holds that git ignores (#324). `git status` never lists these on its own, and
# `git worktree remove` deletes them without --force, so an .env or a folder of renders used to
# read as clean. Build output is let go: a build makes it again. These names are what 87 real
# worktrees held on 2026-12-23. Any name not here holds the worktree at review, so a new kind of
# cache costs disk until it's added, never a file. A target/ is let go here for its name only:
# what is in it is Get-IgnoredTargetFiles' to say (#348).
$BuildOutputFolders = @('target', 'node_modules', 'dist', '__pycache__', '.astro')

function Test-BuildOutput([string]$Dir, [string]$Rel) {
    $path = $Rel.TrimEnd('/')
    $full = Join-Path $Dir $path
    # A folder, never a file of that name. git prints a linked folder without the slash.
    if (-not $Rel.EndsWith('/') -and -not (Test-Path -LiteralPath $full -PathType Container)) { return $false }
    $leaf = ($path -split '/')[-1]
    if ($BuildOutputFolders -ccontains $leaf) { return $true }
    # Flint's bakes, keyed by what made them.
    if ($path -cmatch '(^|/)\.flint/procgen-cache$') { return $true }
    # mdBook's output, which sits beside its book.toml. `book` alone could be anything.
    return ($leaf -ceq 'book' -and (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $full) 'book.toml') -PathType Leaf))
}

# Claude Code copies the main checkout's .claude/settings.local.json into each worktree it makes.
# While the two are the same, byte for byte, removing the copy loses nothing. A copy that has
# changed, or whose original is gone or unreadable, is held like any other file.
function Test-SettingsCopy([string]$Dir, [string]$Rel, [string]$MainPath) {
    if ($Rel -cne '.claude/settings.local.json' -or -not $MainPath) { return $false }
    try {
        $mine = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $Dir $Rel)))
        return $mine -ceq [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $MainPath $Rel)))
    } catch { return $false }
}

# An ignored folder with no file anywhere in it. One that can't be read isn't called empty.
function Test-NoFilesIn([string]$Dir, [string]$Rel) {
    if (-not $Rel.EndsWith('/')) { return $false }
    try {
        foreach ($f in [IO.Directory]::EnumerateFiles((Join-Path $Dir $Rel), '*', [IO.SearchOption]::AllDirectories)) { return $false }
        return $true
    } catch { return $false }
}

# The path in a `git status --ignored` line. git quotes one that holds a space or a character
# outside ASCII, which it writes in octal.
function Get-IgnoredPath([string]$Line) {
    $rel = $Line.Substring(3)
    if ($rel.Length -ge 2 -and $rel[0] -eq '"') { $rel = $rel.Substring(1, $rel.Length - 2) }
    return $rel
}

# The ignored paths that would be lost with the worktree, from `git status --ignored` lines.
function Get-IgnoredWork([string]$Dir, [string[]]$Lines, [string]$MainPath) {
    foreach ($l in $Lines) {
        $rel = Get-IgnoredPath $l
        if ((Test-BuildOutput $Dir $rel) -or (Test-SettingsCopy $Dir $rel $MainPath) -or (Test-NoFilesIn $Dir $rel)) { continue }
        $rel
    }
}

# What the worktree's ignored target folders hold that cargo didn't make (#348): the one at its
# root, and any deeper, as engine/target. Paths are relative to the worktree, each folder's largest first.
# Count is $null when one of them couldn't be read.
function Get-IgnoredTargetFiles([string]$Dir, [string[]]$Lines) {
    $all = [pscustomobject]@{ Count = 0; Bytes = [int64]0; Sample = @() }
    foreach ($l in $Lines) {
        $rel = (Get-IgnoredPath $l)
        if (($rel.TrimEnd('/') -split '/')[-1] -cne 'target' -or -not (Test-BuildOutput $Dir $rel)) { continue }
        $rel = $rel.TrimEnd('/')
        $f = Get-ForeignFiles (Join-Path $Dir $rel)
        $all.Sample = @($all.Sample) + @($f.Sample | ForEach-Object { "$rel/$_" })
        if ($f.Failure) { $all.Count = $null; $all.Bytes = $null }
        elseif ($null -ne $all.Count) { $all.Count += $f.Count; $all.Bytes += $f.Bytes }
    }
    $all.Sample = @($all.Sample | Select-Object -First 6)
    return $all
}

# Git facts about one worktree. Unmerged counts commits whose patch is not already in
# origin's default branch (`git cherry`), plus any merge commits, which cherry skips.
# $MainPath is the repo's main checkout, for Test-SettingsCopy.
# -ForVerdict reads only what Get-WorktreeVerdict decides on (exists, head, dirty, ignored,
# foreign and unmerged counts) and leaves out onDefault, lastCommitAt and lastIndexWriteAt, which only the plan's
# evidence shows: three fewer git processes for each worktree the executor re-checks (#302).
function Get-WorktreeGit($Wt, [string]$DefaultRef, [string]$MainPath, [switch]$ForVerdict) {
    $g = [ordered]@{
        exists = (Test-Path -LiteralPath $Wt.path -PathType Container)
        head = $Wt.head
        dirtyCount = $null; dirtySample = @()
        ignoredCount = $null; ignoredSample = @()
        foreignCount = $null; foreignBytes = $null; foreignSample = @()
        aheadCount = $null; unmergedCount = $null; onDefault = $null
        lastCommitAt = $null; lastIndexWriteAt = $null
    }
    if (-not $g.exists) { return $g }
    # `matching` names what an ignore rule matches. The default folds a folder that holds nothing
    # else into its own name, so packages/old/node_modules/ would read as packages/old/.
    $st = Invoke-Git $Wt.path @('status', '--porcelain', '--untracked-files=normal', '--ignored=matching')
    if ($st.Code -eq 0) {
        $dirty = @($st.Out | Where-Object { $_ -notlike '!! *' })
        $g.dirtyCount = $dirty.Count; $g.dirtySample = @($dirty | Select-Object -First 6)
        $lines = @($st.Out | Where-Object { $_ -like '!! *' })
        $ignored = @(Get-IgnoredWork $Wt.path $lines $MainPath)
        $g.ignoredCount = $ignored.Count; $g.ignoredSample = @($ignored | Select-Object -First 6)
        $foreign = Get-IgnoredTargetFiles $Wt.path $lines
        $g.foreignCount = $foreign.Count; $g.foreignBytes = $foreign.Bytes; $g.foreignSample = @($foreign.Sample)
    }
    if ($DefaultRef) {
        $ahead = Invoke-Git $Wt.path @('rev-list', '--count', "$DefaultRef..HEAD")
        if ($ahead.Code -eq 0) {
            $g.aheadCount = [int]$ahead.Out[0]
            if ($g.aheadCount -eq 0) { $g.unmergedCount = 0 }
            else {
                $cherry = Invoke-Git $Wt.path @('cherry', $DefaultRef, 'HEAD')
                $merges = Invoke-Git $Wt.path @('rev-list', '--count', '--merges', "$DefaultRef..HEAD")
                if ($cherry.Code -eq 0 -and $merges.Code -eq 0) {
                    $g.unmergedCount = @($cherry.Out | Where-Object { $_ -like '+*' }).Count + [int]$merges.Out[0]
                }
            }
        }
        if (-not $ForVerdict) { $g.onDefault = ((Invoke-Git $Wt.path @('merge-base', '--is-ancestor', 'HEAD', $DefaultRef)).Code -eq 0) }
    }
    if ($ForVerdict) { return $g }
    $lc = Invoke-Git $Wt.path @('log', '-1', '--format=%cI')
    if ($lc.Code -eq 0 -and $lc.Out.Count) { $g.lastCommitAt = $lc.Out[0] }
    $gd = Invoke-Git $Wt.path @('rev-parse', '--absolute-git-dir')
    if ($gd.Code -eq 0 -and $gd.Out.Count) {
        $idx = Join-Path $gd.Out[0] 'index'
        if (Test-Path -LiteralPath $idx) { $g.lastIndexWriteAt = (Get-Item -LiteralPath $idx).LastWriteTime.ToString('o') }
    }
    return $g
}

# A session counts as living in a worktree when its cwd is inside it, or when the
# worktree sits in that session's scratchpad (the path contains its session id).
function Get-SessionsIn([string]$Path, $Sessions) {
    $p = ConvertTo-NormPath $Path
    @($Sessions | Where-Object { (Test-PathWithin $_.cwd $Path) -or ($_.sessionId -and $p.Contains($_.sessionId.ToLowerInvariant())) })
}

# What a worktree's lock says about who holds it (#256). Claude Code locks the worktree of a
# session with exactly `claude session <name> (pid N)`, and the lock outlives the session.
# Only that form can be stale: any other lock is somebody's intent, and stays. A pid still
# held by a claude process keeps its lock; one gone, or now another program's, doesn't. With
# no process table to read, nothing can be called dead.
function Get-WorktreeLock($Wt, $Table) {
    $lock = [pscustomobject]@{ reason = $Wt.lockReason; pid = $null; pidAlive = $null; stale = $false }
    if (-not $Wt.locked -or -not $Wt.lockReason) { return $lock }
    if ($Wt.lockReason -cnotmatch '^claude session \S+ \(pid ([1-9]\d{0,8})\)$') { return $lock }
    $lock.pid = [int]$Matches[1]
    if (-not $Table -or -not $Table.ById -or -not $Table.ById.Count) { return $lock }
    $proc = $Table.ById[$lock.pid]
    $lock.pidAlive = [bool]($proc -and ($proc.Name -match '^claude(\.exe)?$' -or $proc.CommandLine -match 'claude-code'))
    $lock.stale = -not $lock.pidAlive
    return $lock
}

# A claim guards an issue someone is working on. Once the issue is closed it guards nothing
# (the claim kit's own rule: `scripts/issue.sh reap` deletes it), and it is left behind only in
# a repo whose reaper didn't run (#300). So a claim is live unless its issue is read as closed.
function Test-ClaimLive($E) {
    return [bool]($E.claim -and -not ($E.issue -and $E.issue.closed))
}

function Get-ClaimNote($E) {
    if ($E.claim -and -not (Test-ClaimLive $E)) { return " Its claim branch claim/issue-$($E.issueNumber) outlived the issue; ``scripts/issue.sh reap`` in that repo clears it." }
    return ''
}

# Why an item waits when the sessions couldn't be read (#325). The cause is in the plan's
# warnings, so this stays the same from one failure to the next.
$SessionsUnread = "Couldn't read Claude sessions, so one may be open in it."

# The verdict rules. Order matters: anything that holds work or might be in use is
# decided before the issue state is even looked at. A stale lock holds nothing, so the
# rules after it decide, and a session that might be resumed is still kept by them
# when its issue is open, its claim is live, or its work is unmerged. Commits git can't
# find in the default branch count as merged only when GitHub says a merged pull request's
# head is this very HEAD ($E.mergedPr, #300), which a squash merge leaves.
function Get-WorktreeVerdict($E) {
    $stale = ($E.locked -and $E.lock -and $E.lock.stale)
    if ($E.locked -and -not $stale) {
        if ($E.lock -and $E.lock.pidAlive) { return @('keep', "The worktree is locked by a running Claude session (pid $($E.lock.pid)).") }
        if ($E.lock -and $E.lock.reason) { return @('keep', "The worktree is locked: $($E.lock.reason)") }
        return @('keep', 'The worktree is locked.')
    }
    $staleNote = $(if ($stale) { " Its lock names pid $($E.lock.pid), which is no longer a Claude session." } else { '' })
    if ($E.usedBy -and $E.usedBy.Count -gt 0) { return @('keep', "In use by $($E.usedBy -join ', ').") }
    if ($E.liveSessions.Count -gt 0) {
        $names = ($E.liveSessions | ForEach-Object { '"{0}" ({1})' -f $_.name, $_.status }) -join ', '
        return @('keep', "A Claude session is open in it: $names.")
    }
    if (-not $E.sessionsKnown) { return @('review', $SessionsUnread) }
    if ($null -eq $E.claimsKnown -or -not $E.claimsKnown) { return @('review', "Couldn't reach origin to check for claim branches.") }
    if (Test-ClaimLive $E) { return @('keep', "Issue #$($E.issueNumber) has a live claim (claim/issue-$($E.issueNumber)).") }
    $claimNote = Get-ClaimNote $E
    if ($E.prunable -or -not $E.git.exists) { return @('safe', "The directory is gone; only its worktree record is left to prune.$staleNote") }
    if ($null -eq $E.issueNumber) { return @('keep', 'Not tied to one issue (no issue-N branch, and no issue number in its name).') }
    if (-not $E.issue) { return @('review', "Couldn't read the state of #$($E.issueNumber).") }
    if (-not $E.issue.closed) { return @('keep', "Issue #$($E.issueNumber) is $($E.issue.state.ToLower()).") }
    if ($null -eq $E.git.dirtyCount) { return @('review', "Couldn't read git status.") }
    if ($null -eq $E.git.unmergedCount) { return @('review', "Couldn't compare with $($E.defaultRef).") }
    if ($E.git.dirtyCount -gt 0) { return @('review', "$($E.git.dirtyCount) uncommitted file(s).") }
    $merged = ($E.git.unmergedCount -gt 0 -and $E.mergedPr -and $E.mergedPr.headRefOid -and $E.mergedPr.headRefOid -eq $E.git.head)
    if ($E.git.unmergedCount -gt 0 -and -not $merged) {
        $why = $(if ($null -ne $E.mergedPrKnown -and -not $E.mergedPrKnown) { " Couldn't ask GitHub whether a pull request merged them." } else { ' No merged pull request has this HEAD as its head.' })
        return @('review', "$($E.git.unmergedCount) commit(s) not in $($E.defaultRef).$why")
    }
    # Last, as these are the holds a clean, merged worktree can still have (#324, #348).
    if ($null -eq $E.git.ignoredCount) { return @('review', "Couldn't read which of its files git ignores.") }
    if ($E.git.ignoredCount -gt 0) {
        $names = @($E.git.ignoredSample | Select-Object -First 3)
        $more = $(if ($E.git.ignoredCount -gt $names.Count) { " and $($E.git.ignoredCount - $names.Count) more" } else { '' })
        return @('review', "It holds git-ignored files that would be deleted with it: $($names -join ', ')$more.")
    }
    if ($null -eq $E.git.foreignCount) { return @('review', "Couldn't read all of its build folders, so one may hold files cargo didn't make.") }
    if ($E.git.foreignCount -gt 0) {
        return @('review', "Its build folders hold $(Format-Foreign $E.git.foreignCount $E.git.foreignBytes $E.git.foreignSample). They would be deleted with it.")
    }
    if ($merged) {
        return @('safe', "#$($E.issueNumber) is closed and clean; its $($E.git.unmergedCount) commit(s) were merged as pull request #$($E.mergedPr.number), whose head is this HEAD. No live claim, no session.$claimNote$staleNote")
    }
    return @('safe', "#$($E.issueNumber) is closed; clean, nothing unmerged, no live claim, no session.$claimNote$staleNote")
}

# ---------------------------------------------------------------- branches (#337)

# A branch is finished when GitHub says a pull request merged this very commit into the default
# branch, the same proof a squash-merged worktree goes by (#300). Everything below gathers what
# that needs, and what holds a branch whatever its pull request says: a checkout, an open pull
# request, a claim. Ref names are case-sensitive and PowerShell's @{} isn't, so names that prove
# something live in one of these, and names that only protect can stay in a @{}, which holds more.
function New-NameMap { return (New-Object System.Collections.Hashtable ([StringComparer]::Ordinal)) }

# One GraphQL call. $Vars are its string variables, since a query can't hold double quotes (see
# Invoke-IssueQuery). Data is $null whenever Failure says why it can't be believed. Reached says
# whether GitHub answered at all: a call that got nothing back is tried twice more, as the issue
# states are, and an answer, whatever it says, isn't.
function Invoke-GhQuery([string]$Query, $Vars) {
    foreach ($wait in 0, 1, 3) {
        if ($wait) { Start-Sleep -Seconds $wait }
        $a = Invoke-GhQueryOnce $Query $Vars
        if ($a.Reached) { break }
    }
    return $a
}
function Invoke-GhQueryOnce([string]$Query, $Vars) {
    $gh = $(if ($env:SWEEP_TEST_GH) { $env:SWEEP_TEST_GH } else { 'gh' })
    $ghArgs = @(foreach ($k in $Vars.Keys) { '-f'; "$k=$($Vars[$k])" })
    $lines = @(); $code = 0; $thrown = $null
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try {
        $global:LASTEXITCODE = 0
        $lines = @(& $gh api graphql -f "query=$Query" @ghArgs 2>&1)
        $code = $LASTEXITCODE
    } catch { $thrown = $_.Exception.Message }
    $ErrorActionPreference = $prev
    $outs = @($lines | Where-Object { $_ -isnot [Management.Automation.ErrorRecord] } | ForEach-Object { "$_" }) -join "`n"
    $errs = @($lines | Where-Object { $_ -is [Management.Automation.ErrorRecord] } | ForEach-Object { "$_" }) -join ' '
    $data = $null
    try { if ($outs) { $data = ConvertFrom-Json $outs } } catch { $data = $null }
    $said = @($(if ($data) { @($data.errors | Where-Object { $_ } | ForEach-Object { [string]$_.message }) }))
    $failure = $(
        if ($thrown) { $thrown }
        elseif ($said.Count) { $said -join '; ' }
        elseif ($code -ne 0) { if ($errs) { $errs } else { "gh exited $code and said nothing." } }
        elseif (-not $data -or -not $data.data -or -not $data.data.repository) { 'gh answered with no repository.' }
        else { $null }
    )
    if ($failure) { return [pscustomobject]@{ Data = $null; Failure = (Format-ReadCause $failure); Reached = [bool]$data } }
    return [pscustomobject]@{ Data = $data.data; Failure = $null; Reached = $true }
}

# What a repo's pull requests say about all of its branches at once. Returns:
#   DefaultBranch  as GitHub has it, which a clone's origin/HEAD can lag behind
#   Mine           whether the signed-in account owns the repo. Sweep deletes nobody else's branches
#   Open           branch name -> { number, role } for the head and base of every open pull request
#   Failure        why it couldn't be read; nothing in the repo is safe then
#   Reached        whether GitHub answered at all
function Read-RepoPulls([string]$Owner, [string]$Name) {
    $read = [pscustomobject]@{ DefaultBranch = $null; Mine = $false; Open = @{}; Failure = $null; Reached = $true }
    if (-not $Owner) { $read.Failure = "its origin isn't on GitHub, so it has no pull requests to read."; return $read }
    $after = $null
    do {
        $vars = [ordered]@{ o = $Owner; n = $Name }
        if ($after) { $vars.c = $after }
        $a = Invoke-GhQuery ('query($o: String!, $n: String!, $c: String) { viewer { login } repository(owner: $o, name: $n) { owner { login } defaultBranchRef { name } ' +
            'openPulls: pullRequests(states: OPEN, first: 100, after: $c) { nodes { number headRefName baseRefName } pageInfo { hasNextPage endCursor } } } }') $vars
        if ($a.Failure) { $read.Failure = $a.Failure; $read.Reached = $a.Reached; return $read }
        $repo = $a.Data.repository
        if (-not $repo.defaultBranchRef -or -not $repo.openPulls) { $read.Failure = "gh's answer had no default branch or no pull requests."; return $read }
        $read.DefaultBranch = [string]$repo.defaultBranchRef.name
        $read.Mine = [bool]($a.Data.viewer.login -and $a.Data.viewer.login -eq $repo.owner.login)
        foreach ($p in @($repo.openPulls.nodes | Where-Object { $_ })) {
            $read.Open[[string]$p.headRefName] = [ordered]@{ number = [int]$p.number; role = 'head' }
            if (-not $read.Open.ContainsKey([string]$p.baseRefName)) { $read.Open[[string]$p.baseRefName] = [ordered]@{ number = [int]$p.number; role = 'base' } }
        }
        $after = $(if ($repo.openPulls.pageInfo.hasNextPage) { [string]$repo.openPulls.pageInfo.endCursor } else { $null })
    } while ($after)
    return $read
}

# The latest merged pull request made from a branch of each name, for a tip that is no merged
# head: it says whether the branch was merged at all, and into what. One into the default branch
# comes first. It proves nothing by itself, as the branch may have moved since, unless its head is
# the tip. A fork's branch of the same name is another branch.
function Read-MergedByName([string]$Owner, [string]$Name, [string[]]$Branches, [string]$DefaultBranch) {
    $read = [pscustomobject]@{ Merged = (New-NameMap); Failure = $null }
    $all = @($Branches | Where-Object { $_ })
    for ($at = 0; $at -lt $all.Count; $at += 40) {
        $chunk = @($all[$at..([math]::Min($at + 39, $all.Count - 1))])
        $vars = [ordered]@{ o = $Owner; n = $Name }
        $decl = @(); $fields = @()
        for ($i = 0; $i -lt $chunk.Count; $i++) {
            $decl += "`$b${i}: String!"
            $fields += "b${i}: pullRequests(headRefName: `$b${i}, states: MERGED, first: 20, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { number headRefOid baseRefName mergedAt isCrossRepository } }"
            $vars["b$i"] = $chunk[$i]
        }
        $a = Invoke-GhQuery ('query($o: String!, $n: String!, ' + ($decl -join ', ') + ') { repository(owner: $o, name: $n) { ' + ($fields -join ' ') + ' } }') $vars
        if ($a.Failure) { $read.Failure = $a.Failure; continue }
        for ($i = 0; $i -lt $chunk.Count; $i++) {
            $prs = @($a.Data.repository."b$i".nodes | Where-Object { $_ -and -not $_.isCrossRepository })
            $pr = @(@($prs | Where-Object { $_.baseRefName -ceq $DefaultBranch }) + $prs) | Select-Object -First 1
            if ($pr) { $read.Merged[$chunk[$i]] = [ordered]@{ number = [int]$pr.number; headRefOid = $pr.headRefOid; baseRefName = $pr.baseRefName; mergedAt = $pr.mergedAt } }
        }
    }
    return $read
}

# Branch name -> commit, for this clone's branches and for origin's. $null when it can't be read.
# A symbolic ref is only another name for a branch, so it isn't one here.
function Get-LocalBranches([string]$RepoPath) {
    $r = Invoke-Git $RepoPath @('for-each-ref', '--format=%(objectname) %(refname) %(symref)', 'refs/heads')
    if ($r.Code -ne 0) { return $null }
    $map = New-NameMap
    foreach ($l in $r.Out) { if ($l -match '^([0-9a-f]{40}) refs/heads/(\S+) *$') { $map[$Matches[2]] = $Matches[1] } }
    return $map
}
function Get-OriginBranches([string]$RepoPath) {
    $r = Invoke-Git $RepoPath @('ls-remote', '--heads', 'origin')
    if ($r.Code -ne 0) { return $null }
    $map = New-NameMap
    foreach ($l in $r.Out) { if ($l -match '^([0-9a-f]{40})\s+refs/heads/(\S+)$') { $map[$Matches[2]] = $Matches[1] } }
    return $map
}

# Branches a checkout holds: name -> the folder. `git branch -D` refuses one of these, and
# `update-ref`, which takes the commit it expects, doesn't look. That is every worktree's branch,
# the main checkout's too, and the ones a rebase or bisect will come back to, when HEAD is
# detached and `git worktree list` no longer names them. $null when git can't say.
function Get-HeldBranches([string]$RepoPath) {
    $r = Invoke-Git $RepoPath @('worktree', 'list', '--porcelain')
    $c = Invoke-Git $RepoPath @('rev-parse', '--path-format=absolute', '--git-common-dir')
    if ($r.Code -ne 0 -or $c.Code -ne 0 -or -not $c.Out.Count) { return $null }
    $held = @{}
    $path = $null
    foreach ($l in $r.Out) {
        if ($l -match '^worktree (.+)$') { $path = $Matches[1] }
        elseif ($l -match '^branch refs/heads/(.+)$') { $held[$Matches[1]] = $path }
    }
    $common = $c.Out[0]
    try {
        $dirs = @($common) + @(Get-ChildItem -LiteralPath (Join-Path $common 'worktrees') -Directory -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
        foreach ($d in $dirs) {
            foreach ($f in 'rebase-merge\head-name', 'rebase-apply\head-name', 'rebase-merge\update-refs', 'BISECT_START') {
                $file = Join-Path $d $f
                if (-not [IO.File]::Exists($file)) { continue }
                foreach ($l in [IO.File]::ReadAllLines($file)) {
                    $n = $l.Trim() -replace '^refs/heads/', ''
                    if ($n -and -not $held.ContainsKey($n)) { $held[$n] = "$d ($(($f -split '\\')[0]) in progress)" }
                }
            }
        }
    } catch { return $null }
    return $held
}

# origin's branches are shared by every clone of it, so one checked out in any of them is held.
function Get-HeldInClones([string[]]$RepoPaths) {
    $all = @{}
    foreach ($p in $RepoPaths) {
        $held = Get-HeldBranches $p
        if ($null -eq $held) { return $null }
        foreach ($k in $held.Keys) { if (-not $all.ContainsKey($k)) { $all[$k] = $held[$k] } }
    }
    return $all
}

function Get-BranchId([string]$Where, $Info, [string]$Branch) {
    if ($Where -eq 'origin') { return "branch:origin:$("$($Info.owner)/$($Info.name)".ToLowerInvariant()):$Branch" }
    return "branch:local:$(ConvertTo-NormPath $Info.path):$Branch"
}

# Names that keep a branch without asking GitHub about its commit.
function Test-BranchReserved([string]$Branch, $Info, $Pulls) {
    return $Branch -like 'claim/*' -or $Branch -eq $Pulls.DefaultBranch -or ($Info.defaultRef -and $Branch -eq ($Info.defaultRef -replace '^origin/', ''))
}

# What Get-BranchVerdict reads about one branch. $Held is Get-HeldBranches (this clone's, or every
# clone's for origin), $Pulls Read-RepoPulls, $BySha Read-MergedPullRequests, and $ByName
# Read-MergedByName, asked only about tips $BySha doesn't know.
function Get-BranchFacts([string]$Where, $Info, [string]$Branch, [string]$Head, $Held, $Pulls, $BySha, $ByName) {
    $e = [pscustomobject]@{
        where = $Where; branch = $Branch; head = $Head; defaultBranch = $Pulls.DefaultBranch
        reserved = (Test-BranchReserved $Branch $Info $Pulls)
        checkoutsKnown = ($null -ne $Held); checkedOutIn = $(if ($Held -and $Held.ContainsKey($Branch)) { $Held[$Branch] } else { $null })
        pullsKnown = (-not $Pulls.Failure); openPull = $(if ($Pulls.Open.ContainsKey($Branch)) { $Pulls.Open[$Branch] } else { $null })
        mergedPr = $null; exactHead = $false; inDefault = $null; commitsAfter = $null
    }
    if (-not $e.pullsKnown -or $e.reserved) { return $e }
    if ($BySha -and $BySha.Merged.ContainsKey($Head)) {
        $m = $BySha.Merged[$Head]
        $e.exactHead = $true
        $e.mergedPr = [ordered]@{ number = $m.number; headRefOid = $Head; baseRefName = $m.baseRefName; mergedAt = $m.mergedAt }
        return $e
    }
    if (-not $BySha -or $BySha.Failure) { $e.pullsKnown = $false; return $e }
    if ($ByName -and $ByName.Merged.ContainsKey($Branch)) {
        $e.mergedPr = $ByName.Merged[$Branch]
        # The same proof by the other road: GitHub doesn't list every pull request under its head
        # commit (five of Dashboard's 139 on 2026-12-24), and then only the name finds it.
        if ($e.mergedPr.headRefOid -ceq $Head) { $e.exactHead = $true; return $e }
        $in = Invoke-Git $Info.path @('merge-base', '--is-ancestor', $Head, "refs/remotes/origin/$($Pulls.DefaultBranch)")
        $e.inDefault = $(if ($in.Code -eq 0) { $true } elseif ($in.Code -eq 1) { $false } else { $null })
        $n = Invoke-Git $Info.path @('rev-list', '--count', "$($e.mergedPr.headRefOid)..$Head")
        if ($n.Code -eq 0 -and $n.Out.Count) { $e.commitsAfter = [int]$n.Out[0] }
    }
    elseif (-not $ByName -or $ByName.Failure) { $e.pullsKnown = $false }
    return $e
}

# The rules. What holds a branch comes before what its pull request says. Only a merged pull
# request into the default branch makes one safe, and only while the tip is exactly what it
# merged, or is in the default branch already. That second half needs a pull request made from
# this branch: a branch just cut from main has main's tip, which some other pull request merged.
function Get-BranchVerdict($E) {
    if ($E.branch -like 'claim/*') { return @('keep', 'A claim branch: only `scripts/issue.sh` ends a claim.') }
    if ($E.reserved) { return @('keep', 'The default branch.') }
    if ($E.checkedOutIn) { return @('keep', "Checked out in $($E.checkedOutIn).") }
    if ($E.openPull) { return @('keep', "The $($E.openPull.role) of open pull request #$($E.openPull.number).") }
    # PowerShell 5.1 can't hand git a double quote, and reads git's UTF-8 in another code page.
    if ($E.branch -cnotmatch '^[!#-~]+$') { return @('keep', "Its name holds characters Sweep can't pass to git safely.") }
    if (-not $E.checkoutsKnown) { return @('review', "Couldn't read which branches are checked out.") }
    if (-not $E.pullsKnown) { return @('review', "Couldn't read its pull requests from GitHub.") }
    if (-not $E.mergedPr) { return @('keep', 'No merged pull request has it as its head.') }
    $n = $E.mergedPr.number
    if ($E.mergedPr.baseRefName -cne $E.defaultBranch) { return @('review', "Pull request #$n merged it into $($E.mergedPr.baseRefName), not $($E.defaultBranch).") }
    if ($E.exactHead) { return @('safe', "Merged into $($E.defaultBranch) as pull request #$n, whose head is this very commit.") }
    if ($E.inDefault) { return @('safe', "Merged into $($E.defaultBranch) as pull request #$n, and its tip is in $($E.defaultBranch)'s history.") }
    if ($null -eq $E.commitsAfter) { return @('review', "It isn't the head that pull request #$n merged, and that head isn't in this clone to count the commits after it.") }
    if ($E.commitsAfter -eq 0) { return @('review', "An earlier commit than the head that pull request #$n merged, with none after it.") }
    return @('review', "$($E.commitsAfter) commit(s) after the head that pull request #$n merged.")
}

# ---------------------------------------------------------------- caches

# A path that means exactly the folder it spells (#326): \\?\ has Windows take it as it is, so
# it isn't cut at 260 characters, nor "target-a." trimmed to its sibling target-a.
function ConvertTo-LiteralPath([string]$Path) {
    $p = ($Path -replace '/', '\').TrimEnd('\')
    if ($p.StartsWith('\\?\')) { return $p }
    if ($p.StartsWith('\\')) { return '\\?\UNC\' + $p.Substring(2) }
    return '\\?\' + $p
}

# Cargo marks every target folder it makes, with a CACHEDIR.TAG that says so (other tools leave
# that file too, in their own words) and with .rustc_info.json. $P is a ConvertTo-LiteralPath.
function Test-CargoMarked([string]$P) {
    if ([IO.File]::Exists("$P\.rustc_info.json")) { return $true }
    try { return [IO.File]::ReadAllText("$P\CACHEDIR.TAG") -match 'created by cargo' } catch { return $false }
}

# Why a target-* folder isn't a cargo cache, or $null when it is one (#326). The name proves
# nothing: a repo can be called target-practice. Cargo's marker does (Test-CargoMarked), and a
# .git, a repo's folder or a worktree's file, outweighs it. The inventory lists no folder this
# names a reason for, and the executor refuses it.
function Get-NotCargoCacheReason([string]$Dir) {
    # Everything else that reads a folder here takes such a name for its sibling's.
    if ($Dir -match '[. ]$') { return 'Its name ends in a dot or a space, which Windows reads as another folder' }
    $p = ConvertTo-LiteralPath $Dir
    if ([IO.Directory]::Exists("$p\.git") -or [IO.File]::Exists("$p\.git")) { return 'It holds a .git, so it is a repo or a worktree' }
    if (Test-CargoMarked $p) { return $null }
    return 'It holds no cargo marker (CACHEDIR.TAG or .rustc_info.json), so it may be work'
}

# What a build folder holds that no build made (#348). A git-ignored target/ was taken for build
# output whole, and on 2026-12-24 ~/dev/Modular/target held 16 GB of films and stems. So Sweep
# walks it by cargo's own layout, and what the layout doesn't explain is a person's until it is
# named here. These lists are what 53 real cargo folders held that day; a name that isn't in them
# holds its folder, so a new tool costs disk until it's added, never a file.
# In a target folder: what cargo, trunk (wasm-*) and Flint's own builds and tests make there.
$CargoRootFolders = @('doc', 'tmp', 'package', 'wasm-bindgen', 'wasm-opt', 'flint-launch', 'test-output', 'wasm-clippy')
$CargoRootFiles = @('.rustc_info.json', '.rustdoc_fingerprint.json', '.future-incompat-report.json', 'CACHEDIR.TAG')
# In a profile's folder (debug, release or a custom one). Nearly every file of a target/ is in the
# first five, which are cargo's alone and never opened. flint-games is Flint's copy of each game.
$CargoProfileFolders = @('deps', 'incremental', 'build', '.fingerprint', 'examples', 'flint-games')
$CargoArtifact = '\.(exe|dll|pdb|d|rlib|rmeta|lib|exp|ilk|a|so|dylib|wasm)$|^\.cargo(-[a-z]+)*-lock$|^\.flint-launch-linked$'

# Returns Count, Bytes, Sample (the six largest, relative to $Dir) and Failure: why it couldn't all
# be read, or $null. Callers must treat a failure as "may hold work". A link is never followed, as
# the executor never follows one: it goes, and what it points at stays. An empty file holds nothing
# to lose (Flint's flint-build.lock is one).
function Get-ForeignFiles([string]$Dir) {
    $read = [pscustomobject]@{ Count = $null; Bytes = $null; Sample = @(); Failure = $null }
    $base = ConvertTo-LiteralPath $Dir
    $link = [IO.FileAttributes]::ReparsePoint
    $found = New-Object System.Collections.ArrayList
    $bytes = [int64]0
    try {
        $top = New-Object IO.DirectoryInfo $base
        if (-not $top.Exists) { throw 'It is not there.' }
        $stack = New-Object System.Collections.Stack
        if (-not ($top.Attributes -band $link)) { $stack.Push(@($top, $false)) }
        while ($stack.Count) {
            $dirInfo, $isProfile = $stack.Pop()
            $folders = New-Object System.Collections.ArrayList; $files = New-Object System.Collections.ArrayList
            foreach ($e in $dirInfo.GetFileSystemInfos()) {
                if ($e -isnot [IO.DirectoryInfo]) { if ($e.Length) { [void]$files.Add($e) } }
                elseif (-not ($e.Attributes -band $link)) { [void]$folders.Add($e) }
            }
            if ($isProfile) {
                $names = @{}; foreach ($f in $files) { $names[$f.Name] = $true }
                # A program for Linux or a Mac has no extension, but cargo's <name>.d is beside it.
                $files = @($files | Where-Object { $_.Name -notmatch $CargoArtifact -and -not ($_.Name -notmatch '\.' -and $names.ContainsKey("$($_.Name).d")) })
                foreach ($f in $folders) { if ($CargoProfileFolders -cnotcontains $f.Name) { $stack.Push(@($f, $false)) } }
            }
            else {
                # Any folder can be one of cargo's: the target/ itself, a triple's
                # (wasm32-unknown-unknown/) or a whole target folder inside this one. Its marker says
                # so, or a profile's folder in it, which cargo keeps a .fingerprint or a lock in. The
                # name debug or release is enough only where a target folder is known to be, since a
                # song can have a release/ too.
                $marked = Test-CargoMarked $dirInfo.FullName
                $known = $marked -or $dirInfo -eq $top
                $profiles = @{}
                foreach ($f in $folders) {
                    if (($known -and $f.Name -cin 'debug', 'release') -or [IO.Directory]::Exists("$($f.FullName)\.fingerprint") -or [IO.File]::Exists("$($f.FullName)\.cargo-lock")) { $profiles[$f.Name] = $true }
                }
                $cargos = $marked -or $profiles.Count
                if ($cargos) { $files = @($files | Where-Object { $CargoRootFiles -cnotcontains $_.Name }) }
                foreach ($f in $folders) {
                    # `flint build --web` names its player web-player-<key>.
                    if ($cargos -and ($CargoRootFolders -ccontains $f.Name -or $f.Name -cmatch '^web-player-[0-9a-f]{8}$')) { continue }
                    $stack.Push(@($f, $profiles.ContainsKey($f.Name)))
                }
            }
            foreach ($f in $files) {
                $bytes += $f.Length
                [void]$found.Add([pscustomobject]@{ rel = $f.FullName.Substring($base.Length + 1).Replace('\', '/'); length = $f.Length })
            }
        }
        $read.Count = $found.Count
        $read.Bytes = $bytes
    } catch { $read.Failure = Format-ReadCause $_.Exception.GetBaseException().Message }
    $read.Sample = @($found | Sort-Object @{ e = 'length'; Descending = $true }, rel | Select-Object -First 6 | ForEach-Object { $_.rel })
    return $read
}

# "3 file(s) cargo didn't make (17.0 GB): showcase/orrery.mkv, ...", as every reason says it.
function Format-Foreign($Count, $Bytes, $Sample) {
    $names = @($Sample | Select-Object -First 3)
    $more = $(if ($Count -gt $names.Count) { " and $($Count - $names.Count) more" } else { '' })
    return "$Count file(s) cargo didn't make ($(Format-Bytes $Bytes)): $($names -join ', ')$more"
}

# Why a build folder must stay for what is in it (Get-ForeignFiles), or $null. $What: 'Its target/' or 'It'.
function Get-ForeignHold($Foreign, [string]$What) {
    if ($Foreign.Failure) { return "$What couldn't all be read, so it may hold files cargo didn't make: $($Foreign.Failure)" }
    if ($Foreign.Count) { return "$What holds $(Format-Foreign $Foreign.Count $Foreign.Bytes $Foreign.Sample)." }
    return $null
}

# When a project cache (#353) was last written to, from the two levels under it. Each folder is opened
# for its time (Refresh), as Get-BuildLastWrite does: the copy its parent lists still said 90 days
# a second after a file was made inside (#360). A file's own time is listed right at once.
function Get-LastWrite([string]$Dir) {
    $top = New-Object IO.DirectoryInfo (ConvertTo-LiteralPath $Dir)
    $latest = $top.LastWriteTime
    $level = @($top)
    foreach ($depth in 1, 2) {
        $below = New-Object System.Collections.ArrayList
        foreach ($at in $level) {
            try { $entries = $at.GetFileSystemInfos() } catch { continue }
            foreach ($e in $entries) {
                if ($e -is [IO.DirectoryInfo]) { $e.Refresh(); [void]$below.Add($e) }
                if ($e.LastWriteTime -gt $latest) { $latest = $e.LastWriteTime }
            }
        }
        $level = $below
    }
    return $latest
}

# When a build folder was last written to. Get-LastWrite looks two levels down, and a build for a
# triple changes only target\<triple>\debug\deps, three down: a check that had just finished read
# as 30 days old (#350). So this goes down every folder but cargo's own big ones, whose own times
# are enough, since rustc makes and removes files in deps on every compile. doc/ and its like
# (Get-ForeignFiles) are read one level in. The 28 in Legion's main checkouts took 75 ms together.
# Each folder is opened for its time (Refresh). NTFS updates the copy its parent lists up to a
# second late, so the first compile of a build would show nothing just when it matters.
# Cargo 1.100 has no deps/ and no .fingerprint/: each crate has build/<crate>/<hash>/, and compiling it
# again changes nothing above that, so a `cargo check` that had just ended read as 10 days old (#352).
# So each of those is asked for the file cargo writes as it starts on the crate, and for its out/.
function Get-BuildLastWrite([string]$Dir) {
    $top = New-Object IO.DirectoryInfo (ConvertTo-LiteralPath $Dir)
    $latest = $top.LastWriteTime
    $stack = New-Object System.Collections.Stack
    $stack.Push(@($top, $true))
    while ($stack.Count) {
        $at, $deeper = $stack.Pop()
        try { $entries = $at.GetFileSystemInfos() } catch { continue }
        foreach ($e in $entries) {
            if ($e -is [IO.DirectoryInfo]) { $e.Refresh() }
            if ($e.LastWriteTime -gt $latest) { $latest = $e.LastWriteTime }
            if ($e -is [IO.DirectoryInfo] -and $e.Name -ceq 'build' -and -not ($e.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                foreach ($crate in $e.GetDirectories()) {
                    try { $units = [IO.Directory]::GetDirectories($crate.FullName) } catch { continue }
                    foreach ($unit in $units) {
                        # What isn't there reads as 1601, as all three do in the older layout.
                        foreach ($when in [IO.File]::GetLastWriteTime("$unit\fingerprint\invoked.timestamp"), [IO.Directory]::GetLastWriteTime("$unit\fingerprint"), [IO.Directory]::GetLastWriteTime("$unit\out")) {
                            if ($when -gt $latest) { $latest = $when }
                        }
                    }
                }
            }
            if (-not $deeper -or $e -isnot [IO.DirectoryInfo] -or ($e.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $CargoProfileFolders -ccontains $e.Name) { continue }
            $stack.Push(@($e, ($CargoRootFolders -cnotcontains $e.Name)))
        }
    }
    return $latest
}

# A folder is in use when a running process (cargo, rustc, rust-analyzer...) names it on its
# command line, or runs from it: `cargo run` starts target\debug\game.exe by a relative path,
# so only the process's image says where it lives (#254). $Except are folders inside $Dir that are
# decided apart from it: naming only one of those isn't using $Dir (#350).
function Get-ProcessesUsing($Table, [string]$Dir, [string[]]$Except) {
    $end = '(?=$|[/"''\s;,])'
    $pattern = [regex]::Escape((ConvertTo-NormPath $Dir)) + $end
    $others = @($Except | Where-Object { $_ } | ForEach-Object { [regex]::Escape((ConvertTo-NormPath $_)) }) -join '|'
    $names = {
        param([string]$Text)
        $t = ConvertTo-NormPath $Text
        if (-not $t -or -not [regex]::IsMatch($t, $pattern)) { return $false }
        return (-not $others -or [regex]::IsMatch([regex]::Replace($t, "(?:$others)$end", '?'), $pattern))
    }
    @($Table.All | Where-Object {
        -not $Table.Self.ContainsKey([int]$_.ProcessId) -and ((& $names $_.CommandLine) -or (& $names $_.ExecutablePath))
    } |
        ForEach-Object { '{0} ({1})' -f $_.Name, $_.ProcessId })
}

# What a cargo cache was built from (#300). Cargo writes a dep-info file (`<name>.d`) beside
# every artifact, and its first line names each source file it read, by absolute path: so
# `target-391\debug\flint.d` says it was built from Flint's signal-391-231b worktree. The
# top-level .d files of each profile are read first (one per binary or library, rewritten on
# every build); only when they name nothing, the newest few in deps\. Sources under ~/.cargo,
# ~/.rustup or the cache itself (a build script's OUT_DIR) say nothing about who built it.
function Get-CacheSources([string]$Dir, [int]$Max = 100) {
    $files = New-Object System.Collections.ArrayList
    $profiles = New-Object System.Collections.ArrayList
    foreach ($c in @(Get-ChildItem -LiteralPath $Dir -Directory -Force -ErrorAction SilentlyContinue)) {
        [void]$profiles.Add($c.FullName)
        foreach ($cc in @(Get-ChildItem -LiteralPath $c.FullName -Directory -Force -ErrorAction SilentlyContinue)) {
            if ($cc.Name -notin 'deps', 'build', 'incremental', '.fingerprint', 'examples') { [void]$profiles.Add($cc.FullName) }
        }
    }
    foreach ($p in $profiles) {
        foreach ($f in @(Get-ChildItem -LiteralPath $p -Filter '*.d' -File -Force -ErrorAction SilentlyContinue)) { [void]$files.Add($f.FullName) }
    }
    $sources = Read-DepInfoSources $files $Dir $Max
    if ($sources.Count -eq 0) {
        $deps = @($profiles | ForEach-Object { Join-Path $_ 'deps' } | Where-Object { Test-Path -LiteralPath $_ -PathType Container } |
            ForEach-Object { Get-ChildItem -LiteralPath $_ -Filter '*.d' -File -Force -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 12 } |
            ForEach-Object { $_.FullName })
        $sources = Read-DepInfoSources $deps $Dir $Max
    }
    return @($sources)
}

function Read-DepInfoSources([string[]]$Files, [string]$Dir, [int]$Max) {
    $seen = @{}
    $out = New-Object System.Collections.ArrayList
    $self = ConvertTo-NormPath $Dir
    foreach ($f in $Files) {
        $line = $null
        try {
            $sr = New-Object IO.StreamReader($f)
            try { $line = $sr.ReadLine() } finally { $sr.Dispose() }
        } catch { continue }
        if (-not $line) { continue }
        $at = $line.IndexOf(': ')
        if ($at -lt 0) { continue }
        # Make's escaping: a space inside a path is `\ `.
        $mark = [string][char]1
        foreach ($tok in ($line.Substring($at + 2).Replace('\ ', $mark) -split ' ')) {
            $path = $tok.Replace($mark, ' ').Trim()
            if (-not $path -or $path -notmatch '^[A-Za-z]:[\\/]') { continue }
            $n = ConvertTo-NormPath $path
            if ($n -match '/\.cargo/|/\.rustup/' -or (Test-PathWithin $n $self) -or $seen.ContainsKey($n)) { continue }
            $seen[$n] = $true
            [void]$out.Add($path)
            if ($out.Count -ge $Max) { return @($out) }
        }
    }
    return @($out)
}

# Who a cache was built for: each source maps to the longest known worktree or main checkout
# that holds it, else to a folder that is still there, or to one that is gone. $Places is
# @{ path; kind = 'worktree' | 'repo'; label; facts }, where a worktree's facts are what
# Get-WorktreeVerdict reads.
function Resolve-CacheOwners([string[]]$Sources, $Places) {
    $owners = [ordered]@{}
    # By normalized path, so a source finds its place by walking up its own folders: the first
    # folder that is a place is the longest one that holds it.
    $byPath = @{}
    foreach ($p in $Places) { $k = ConvertTo-NormPath $p.path; if ($k -and -not $byPath.ContainsKey($k)) { $byPath[$k] = $p } }
    $dirs = @{}
    foreach ($s in $Sources) {
        $dir = ConvertTo-NormPath $s
        $at = $dir.LastIndexOf('/'); if ($at -gt 0) { $dir = $dir.Substring(0, $at) }
        if ($dirs.ContainsKey($dir)) { continue }
        $dirs[$dir] = $true
        $place = $null
        $up = $dir
        while ($up) {
            if ($byPath.ContainsKey($up)) { $place = $byPath[$up]; break }
            $at = $up.LastIndexOf('/')
            if ($at -le 0) { break }
            $up = $up.Substring(0, $at)
        }
        if ($place) {
            $k = "$($place.kind):$(ConvertTo-NormPath $place.path)"
            if (-not $owners.Contains($k)) { $owners[$k] = [pscustomobject]@{ kind = $place.kind; path = $place.path; label = $place.label; facts = $place.facts; sample = $s } }
            continue
        }
        $kind = $(if (Test-Path -LiteralPath $s) { 'elsewhere' } else { 'gone' })
        if (-not $owners.Contains($kind)) { $owners[$kind] = [pscustomobject]@{ kind = $kind; path = $null; label = $null; facts = $null; sample = $s } }
    }
    return @($owners.Values)
}

# Why a worktree a cache was built for may still build into it, or $null when nobody can:
# its issue is closed (or its folder is gone) and no session, process, live claim or live
# lock is in it. Uncommitted or unmerged work doesn't matter here, as for a target/.
function Get-CacheOwnerHold($Owner) {
    switch ($Owner.kind) {
        'gone' { return $null }
        'repo' { return "it was built from the main checkout $($Owner.label), which may build into it again" }
        'elsewhere' { return "it was built from $($Owner.sample), which is still there" }
    }
    $E = $Owner.facts
    if (-not $E) { return "it was built from $($Owner.label), which couldn't be read" }
    if ($E.prunable -or ($E.git -and -not $E.git.exists)) { return $null }
    if ($E.usedBy -and $E.usedBy.Count -gt 0) { return "$($Owner.label) is in use by $($E.usedBy -join ', ')" }
    if ($E.liveSessions -and $E.liveSessions.Count -gt 0) { return "a Claude session is open in $($Owner.label)" }
    if ($E.locked -and -not ($E.lock -and $E.lock.stale)) { return "$($Owner.label) is locked" }
    if (-not $E.sessionsKnown) { return "couldn't check $($Owner.label) for a Claude session" }
    if (-not $E.claimsKnown) { return "couldn't check $($Owner.label) for a claim" }
    if (Test-ClaimLive $E) { return "#$($E.issueNumber) has a live claim" }
    if ($null -eq $E.issueNumber) { return "$($Owner.label) is tied to no issue" }
    if (-not $E.issue) { return "couldn't read the state of #$($E.issueNumber)" }
    if (-not $E.issue.closed) { return "#$($E.issueNumber) is open" }
    return $null
}

function Format-CacheOwner($Owner) {
    switch ($Owner.kind) {
        'gone' { return 'a folder that is gone' }
        'worktree' {
            if ($Owner.facts -and $Owner.facts.issueNumber) { return "$($Owner.label) (#$($Owner.facts.issueNumber))" }
            return $Owner.label
        }
        default { return $Owner.label }
    }
}

# $E: foreign (Get-ForeignFiles), usedBy, hoursSinceWrite, and owners (Resolve-CacheOwners; empty
# when no dep-info says). A file cargo didn't make keeps the cache whatever else is true (#348).
# A cache written in the last day may be someone's build, unless every source it was built from
# is in a worktree nobody can build in any more, or is gone (#300). Then how recently it was
# written says nothing: it was the last build of finished work.
function Get-CacheVerdict($E) {
    $hold = Get-ForeignHold $E.foreign 'It'
    if ($hold) { return @('keep', $hold) }
    if ($E.usedBy.Count -gt 0) { return @('keep', "In use by $($E.usedBy -join ', ').") }
    $owners = @($E.owners | Where-Object { $_ })
    if ($owners.Count -gt 0) {
        $holds = @($owners | ForEach-Object { Get-CacheOwnerHold $_ } | Where-Object { $_ })
        $for = ($owners | ForEach-Object { Format-CacheOwner $_ }) -join ', '
        if ($holds.Count -eq 0) {
            return @('safe', ('A rebuildable cargo cache built only for {0}: finished, and nothing is in it. Last written {1:N0} h ago.' -f $for, $E.hoursSinceWrite))
        }
        if ($E.hoursSinceWrite -lt 24) { return @('review', ('Written {0:N0} h ago, and {1}.' -f $E.hoursSinceWrite, $holds[0])) }
    }
    if ($E.hoursSinceWrite -lt 24) { return @('review', ('Written {0:N0} h ago; it may still be in use, and no dep-info in it says what it was built for.' -f $E.hoursSinceWrite)) }
    return @('safe', ('A rebuildable cargo cache, last written {0:N0} days ago.' -f ($E.hoursSinceWrite / 24)))
}

# ---------------------------------------------------------------- build output: every target/

# A checkout is decided as a whole, so one unmerged commit used to keep all its build output
# (#254), and a main checkout's was never offered at all. The checkout keeps its own verdict; these
# decide each target/ in it on its own, by one rule wherever it is (#350): the one at its root, and
# one like engine/target, where a game repo builds (#349). $Target is one that Get-RepoTargets found
# in it. Returns $null when that folder is gone. `check-ignore` already says no for a folder holding
# a tracked file; `ls-files` is what lets the plan say that this is why.
function Get-TargetFacts([string]$CheckoutPath, $Target) {
    $path = $Target.path
    $dir = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if (-not $dir -or -not $dir.PSIsContainer) { return $null }
    $rel = $(if ($Target.dir) { "$($Target.dir)/target" } else { 'target' })
    # A link anywhere from the checkout down puts what the folder holds somewhere else, where the
    # sessions and processes that use it go by another path. A checkout can be a link itself.
    $isLink = $false
    $at = $path
    foreach ($part in @($rel -split '/') + 'the checkout') {
        if ((Get-Item -LiteralPath $at -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { $isLink = $true }
        $at = Split-Path -Parent $at
    }
    $tracked = Invoke-Git $CheckoutPath @('ls-files', '--', $rel)
    $last = $(if ($isLink) { $null } else { Get-BuildLastWrite $path })
    return [pscustomobject]@{
        path            = $path
        dir             = $Target.dir
        isLink          = $isLink
        ignored         = ((Invoke-Git $CheckoutPath @('check-ignore', '-q', '--', $rel)).Code -eq 0)
        trackedCount    = $(if ($tracked.Code -eq 0) { $tracked.Out.Count } else { $null })
        foreign         = (Get-ForeignFiles $path)
        lastWriteAt     = $(if ($last) { $last.ToString('o') } else { $null })
        hoursSinceWrite = $(if ($last) { ((Get-Date) - $last).TotalHours } else { $null })
    }
}

# What Get-TargetVerdict reads about a main checkout, as Get-WorktreeVerdict's facts are for a
# worktree. It has no issue, claim or lock. Signal puts a repo's worktrees inside it, in
# .claude/worktrees, and a session or a build in one of those isn't in the main checkout:
# $Worktrees are their paths.
function Get-MainCheckoutFacts([string]$RepoPath, [string[]]$Worktrees, $Table, $SessionRead) {
    $inside = @($Worktrees | Where-Object { $_ -and (Test-PathWithin $_ $RepoPath) })
    $head = Invoke-Git $RepoPath @('rev-parse', '--verify', '--quiet', 'HEAD')
    return [pscustomobject]@{
        mainCheckout = $true
        head = $(if ($head.Code -eq 0 -and $head.Out.Count) { $head.Out[0] } else { $null })
        usedBy = @(Get-ProcessesUsing $Table $RepoPath $inside)
        sessionsKnown = (-not $SessionRead.Failure)
        liveSessions = @(Get-SessionsIn $RepoPath $SessionRead.Sessions | Where-Object {
            $cwd = $_.cwd
            -not @($inside | Where-Object { Test-PathWithin $cwd $_ }).Count
        })
    }
}

# How long a target/ goes without a write before it's nobody's next build (#350).
$TargetIdleDays = 7

function Format-Age([double]$Hours) {
    if ($Hours -lt 48) { return '{0:N0} h' -f [math]::Max(0, $Hours) }
    return '{0:N0} days' -f [math]::Floor($Hours / 24)
}

# $E is what Get-WorktreeVerdict reads, or Get-MainCheckoutFacts. What the checkout itself holds
# doesn't matter here: uncommitted files and unmerged commits are outside target/. So the question
# is only whether the folder is plain build output, and whether anyone is or may soon be using it.
# Order matters as it does above: what can never go is decided first. Then a week without a write
# settles it, whatever the issue or a claim says: a claim says who may work on an issue, not that
# anyone is building, and one can stand for weeks while a pull request waits. What is left was
# written this week, and goes sooner only when its work is finished or tied to nothing.
function Get-TargetVerdict($E, $T) {
    if ($T.isLink) { return @('keep', 'Its target/ is a link, or behind one, so what it holds is somewhere else.') }
    if ($null -eq $T.trackedCount) { return @('keep', "Couldn't read which files in its target/ git tracks.") }
    if ($T.trackedCount -gt 0) { return @('keep', "Its target/ holds $($T.trackedCount) file(s) git tracks.") }
    if (-not $T.ignored) { return @('keep', "Git doesn't ignore its target/, so it may be work and not build output.") }
    $hold = Get-ForeignHold $T.foreign 'Its target/'
    # `cargo clean` is what people run in a main checkout, and it empties the whole folder (#348).
    if ($hold -and $E.mainCheckout) { $hold += ' `cargo clean` would delete them too, so move them out first.' }
    if ($hold) { return @('keep', $hold) }
    if ($E.usedBy -and $E.usedBy.Count -gt 0) { return @('keep', "In use by $($E.usedBy -join ', ').") }
    if ($E.liveSessions.Count -gt 0) {
        $names = ($E.liveSessions | ForEach-Object { '"{0}" ({1})' -f $_.name, $_.status }) -join ', '
        return @('keep', "A Claude session is open in it: $names.")
    }
    # A lock is passed over only when it names a Claude session that is gone (#256), as for the
    # worktree itself (#300: such a lock used to keep the target/ whatever the worktree's verdict).
    if ($E.locked -and -not ($E.lock -and $E.lock.stale)) {
        if ($E.lock -and $E.lock.reason) { return @('keep', "The worktree is locked: $($E.lock.reason)") }
        return @('keep', 'The worktree is locked.')
    }
    if (-not $E.sessionsKnown) { return @('review', $SessionsUnread) }

    $age = Format-Age $T.hoursSinceWrite
    $claimNote = Get-ClaimNote $E
    if ($T.hoursSinceWrite -ge 24 * $TargetIdleDays) {
        $stays = $(if ($E.mainCheckout) { 'The checkout stays, and the next build there starts cold.' } else { 'The worktree and its work stay.' })
        return @('safe', "Git-ignored build output, last written $age ago, with nothing using it. $stays$claimNote")
    }
    $wait = "It goes on its own after $TargetIdleDays days without a write."
    if ($E.mainCheckout) { return @('review', "Written $age ago in a main checkout, so a rebuild may cost whoever is working there. $wait") }
    if (-not $E.claimsKnown) { return @('review', "Couldn't reach origin to check for claim branches, and it was written $age ago. $wait") }
    if (Test-ClaimLive $E) { return @('review', "Issue #$($E.issueNumber) has a live claim (claim/issue-$($E.issueNumber)), and it was written $age ago, so a rebuild may cost whoever holds it. $wait") }
    if ($E.issueNumber -and -not $E.issue) { return @('review', "Couldn't read the state of #$($E.issueNumber), and it was written $age ago. $wait") }
    if ($E.issueNumber -and -not $E.issue.closed) { return @('review', "Issue #$($E.issueNumber) is open and it was written $age ago, so a rebuild may cost whoever comes back to it. $wait") }
    # The worktree itself is safe to remove (#277): closed, clean, every commit merged, and no
    # claim, session or process. Nobody is working here, and Sweep would take the whole folder,
    # so how recently it built doesn't hold back its build output alone.
    if ($E.worktreeSafe) { return @('safe', "#$($E.issueNumber) is closed and its worktree is safe to remove; only the build output goes, and the worktree stays.$claimNote") }
    # Its issue is closed and nothing above holds it: no session, process, live claim or live
    # lock. Nobody is building here, so a build from the last day is the last build of finished
    # work, not someone's next one (#300). Only an untied worktree still waits a day.
    if ($E.issueNumber) {
        return @('safe', "#$($E.issueNumber) is closed and nothing is in its worktree (no session, process, live claim or lock), so its build output is done with, though last written $age ago. The worktree and its work stay.$claimNote")
    }
    if ($T.hoursSinceWrite -lt 24) { return @('review', "Written $age ago, and the worktree is tied to no issue, so it may be someone's build.") }
    return @('safe', "Git-ignored build output, last written $age ago, in a worktree tied to no issue, with nothing using it. The worktree and its work stay.")
}

# ---------------------------------------------------------------- the trim: incremental/ alone (#352)

# Every incremental/ cargo keeps in a target/, relative to it with /: debug/incremental, and one for
# each other profile and target triple. It is rustc's memory of a crate's last compile, so without it
# the next change to a crate of the workspace compiles that crate whole, once, and every dependency
# stays built. Only one beside cargo's own .fingerprint or lock counts, and no link is followed.
function Get-IncrementalFolders([string]$Dir) {
    $base = ConvertTo-LiteralPath $Dir
    $link = [IO.FileAttributes]::ReparsePoint
    $found = New-Object System.Collections.ArrayList
    $top = New-Object IO.DirectoryInfo $base
    $stack = New-Object System.Collections.Stack
    if ($top.Exists -and -not ($top.Attributes -band $link)) { $stack.Push($top) }
    while ($stack.Count) {
        $at = $stack.Pop()
        try { $folders = $at.GetDirectories() } catch { continue }
        $isProfile = [IO.Directory]::Exists("$($at.FullName)\.fingerprint") -or [IO.File]::Exists("$($at.FullName)\.cargo-lock")
        foreach ($f in $folders) {
            if ($f.Attributes -band $link) { continue }
            if ($isProfile -and $f.Name -ceq 'incremental') { [void]$found.Add($f.FullName.Substring($base.Length + 1).Replace('\', '/')) }
            elseif ($CargoProfileFolders -cnotcontains $f.Name -and $CargoRootFolders -cnotcontains $f.Name) { $stack.Push($f) }
        }
    }
    return @($found | Sort-Object)
}

# How long a target/ goes without a write before its incremental/ may go.
$TrimIdleHours = 24

# Whether the incremental/ in a target/ that stays may go, from the facts the target/ itself is
# decided by. Whatever keeps the target/ keeps this too. There is no review: it is safe after a day,
# and until then a build may be in it, which is not the user's to wave through by a tick.
function Get-TrimVerdict($E, $T) {
    $whole = Get-TargetVerdict $E $T
    if ($whole[0] -eq 'keep') { return $whole }
    if (-not $E.sessionsKnown) { return @('keep', $SessionsUnread) }
    $age = Format-Age $T.hoursSinceWrite
    if ($T.hoursSinceWrite -lt $TrimIdleHours) { return @('keep', "Its target/ was written $age ago, so a build may be using it. It can go after a day without a write.") }
    return @('safe', "Incremental state in a target/ last written $age ago, with nothing using it. Every dependency stays built; a crate of the workspace compiles whole the next time it changes.")
}

# ---------------------------------------------------------------- cold project caches (#353)

# Rebuildable space that isn't cargo's: a Unity project's Library, and an installed node_modules.
# What brings one back is a slow reimport, or an install from the network that may no longer
# serve it, so neither is ever safe: listed only after this long without a write, and run only
# when somebody names it.
$ProjectCacheIdleDays = 60

# Lockfiles, and the command that installs from each. The first one found speaks for the folder.
$NodeLockfiles = [ordered]@{
    'pnpm-lock.yaml' = 'pnpm install --frozen-lockfile'; 'package-lock.json' = 'npm ci'; 'npm-shrinkwrap.json' = 'npm ci'
    'yarn.lock' = 'yarn install'; 'bun.lock' = 'bun install'; 'bun.lockb' = 'bun install'
}

# Every folder under the root that may be one, by name and neighbours alone. Most Unity projects
# here aren't git repos, so this walks, and stays out of links, .git, build output and the
# folders it is looking for: 61,000 folders in 15 s on 2026-12-24.
function Find-ProjectCaches([string]$Root) {
    $stack = New-Object System.Collections.Stack
    $stack.Push((New-Object IO.DirectoryInfo $Root))
    while ($stack.Count) {
        $dir = $stack.Pop()
        try { $subs = $dir.GetDirectories() } catch { continue }
        $names = @($subs | ForEach-Object { $_.Name })
        $unity = ($names -contains 'Library' -and $names -contains 'Assets' -and $names -contains 'ProjectSettings')
        foreach ($s in $subs) {
            if ($s.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
            if ($s.Name -eq 'node_modules' -or ($unity -and $s.Name -eq 'Library')) { $s.FullName; continue }
            if ($s.Name -eq '.git' -or $s.Name -eq 'target' -or $s.Name -like 'target-*') { continue }
            $stack.Push($s)
        }
    }
}

# The same walk in a runspace of its own, so the inventory's git reads don't wait for it.
function Start-ProjectCacheSearch([string]$Root) {
    $ps = [powershell]::Create()
    [void]$ps.AddScript({ param($lib, $root) . $lib; Find-ProjectCaches $root }).AddArgument((Join-Path $PSScriptRoot 'lib.ps1')).AddArgument($Root)
    return [pscustomobject]@{ PS = $ps; Handle = $ps.BeginInvoke() }
}
function Wait-ProjectCacheSearch($Search) {
    try { return @($Search.PS.EndInvoke($Search.Handle) | ForEach-Object { "$_" }) } finally { $Search.PS.Dispose() }
}

# The nearest folder at or above $Dir that holds a .git, a repo's folder or a worktree's file.
function Get-EnclosingRepo([string]$Dir) {
    for ($d = $Dir; $d; $d = [IO.Path]::GetDirectoryName($d)) {
        if ([IO.Directory]::Exists("$d\.git") -or [IO.File]::Exists("$d\.git")) { return $d }
    }
    return $null
}

# Whether an editor has the project open. Unity holds Temp\UnityLockfile for as long as it does,
# and a crash leaves the file behind (Stillwater's was ten months old), so what counts is
# whether it is held. One that can't be tried counts as held.
function Test-UnityOpen([string]$Project) {
    try { [IO.File]::Open("$Project\Temp\UnityLockfile", 'Open', 'Read', 'None').Dispose(); return $false }
    catch {
        $e = $_.Exception.GetBaseException()
        return -not ($e -is [IO.FileNotFoundException] -or $e -is [IO.DirectoryNotFoundException])
    }
}

# What a folder is, read from disk: the inventory lists none that gives no facts, and the executor
# refuses it, so a name alone proves nothing here either (#326). `why` says what it lacks.
function Get-ProjectCacheFacts([string]$Path) {
    $no = { param($why) [pscustomobject]@{ why = $why; cache = $null } }
    $project = Split-Path -Parent $Path
    $leaf = Split-Path -Leaf $Path
    $dir = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (-not $dir -or -not $dir.PSIsContainer) { return (& $no 'It is gone') }
    if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { return (& $no 'It is a link, so what it holds is somewhere else') }
    $repo = Get-EnclosingRepo $project
    if ($repo) {
        $tracked = Invoke-Git $project @('ls-files', '--', $leaf)
        if ($tracked.Code -ne 0) { return (& $no "Couldn't read which files in it git tracks") }
        if ($tracked.Out.Count) { return (& $no "It holds $($tracked.Out.Count) file(s) git tracks") }
    }
    $f = [ordered]@{ why = $null; cache = $null; project = $project; repo = $repo; unityVersion = $null; lockfile = $null; install = $null; pnpm = $false }
    if ($leaf -eq 'Library') {
        foreach ($n in 'Assets', 'ProjectSettings') { if (-not [IO.Directory]::Exists("$project\$n")) { return (& $no "There is no $n beside it, so it isn't a Unity project's") } }
        # Unity's own databases of what it imported.
        if (-not ([IO.File]::Exists("$Path\ArtifactDB") -or [IO.File]::Exists("$Path\SourceAssetDB"))) { return (& $no 'It holds no Unity asset database (ArtifactDB or SourceAssetDB), so it may be work') }
        $f.cache = 'unity-library'
        try { if ([IO.File]::ReadAllText("$project\ProjectSettings\ProjectVersion.txt") -match '(?m)^m_EditorVersion:\s*(\S+)') { $f.unityVersion = $Matches[1] } } catch { }
    }
    elseif ($leaf -eq 'node_modules') {
        if (-not [IO.File]::Exists("$project\package.json")) { return (& $no 'There is no package.json beside it') }
        $f.lockfile = $NodeLockfiles.Keys | Where-Object { [IO.File]::Exists("$project\$_") } | Select-Object -First 1
        if (-not $f.lockfile) { return (& $no 'There is no lockfile beside it to install the same packages from') }
        if ((Invoke-Git $project @('check-ignore', '-q', '--', 'node_modules')).Code -ne 0) { return (& $no "Git doesn't ignore it, so it may be work") }
        $f.cache = 'node-modules'
        $f.install = $NodeLockfiles[$f.lockfile]
        $f.pnpm = [IO.Directory]::Exists("$Path\.pnpm") -or [IO.File]::Exists("$Path\.modules.yaml")
    }
    else { return (& $no 'Not a Library or node_modules folder') }
    $last = Get-LastWrite $Path
    $f.lastWriteAt = $last.ToString('o')
    $f.hoursSinceWrite = ((Get-Date) - $last).TotalHours
    return [pscustomobject]$f
}

# Who is using one: an editor with the project open, a process that names the project, or a
# session anywhere in its repo, since one at the root of a repo works on the frontend/ below.
function Get-ProjectCacheUse($F, $Table, $SessionRead) {
    return [pscustomobject]@{
        editorOpen = ($F.cache -eq 'unity-library' -and (Test-UnityOpen $F.project))
        usedBy = @(Get-ProcessesUsing $Table $F.project)
        sessionsKnown = (-not $SessionRead.Failure)
        liveSessions = @(Get-SessionsIn $(if ($F.repo) { $F.repo } else { $F.project }) $SessionRead.Sessions)
    }
}

# Never safe: keep while something uses it, else review, with what brings it back. keptWhy in
# packages/shared/src/sweep.ts knows these reasons by their first words.
function Get-ProjectCacheVerdict($F, $Use) {
    if ($Use.editorOpen) { return @('keep', 'Its project is open in the Unity editor.') }
    if ($Use.usedBy.Count -gt 0) { return @('keep', "In use by $($Use.usedBy -join ', ').") }
    if ($Use.liveSessions.Count -gt 0) {
        $names = ($Use.liveSessions | ForEach-Object { '"{0}" ({1})' -f $_.name, $_.status }) -join ', '
        return @('keep', "A Claude session is open in it: $names.")
    }
    $days = [math]::Floor($F.hoursSinceWrite / 24)
    if ($F.hoursSinceWrite -lt 24 * $ProjectCacheIdleDays) { return @('keep', "Last written $days days ago, and Sweep waits $ProjectCacheIdleDays.") }
    if ($F.cache -eq 'unity-library') {
        $editor = $(if ($F.unityVersion) { "Unity $($F.unityVersion)" } else { 'Unity (ProjectVersion.txt names no version)' })
        $why = "A Unity project's imported assets, last written $days days ago. $editor makes them again when it next opens the project, a slow reimport that needs that version and the project's packages to still be available. The build platform picked in the editor is forgotten."
    } else {
        $why = "Installed packages, last written $days days ago. ``$($F.install)`` brings them back from $($F.lockfile), but not an edit made by hand inside."
        if ($F.pnpm) { $why += " pnpm hard-links its files to its store, so this may free less than its size." }
    }
    if (-not $Use.sessionsKnown) { $why += " $SessionsUnread" }
    return @('review', $why)
}

# ---------------------------------------------------------------- plan helpers

# Build output held at review waits for a yes (#321): its open or claimed issue, its last week of
# writes or an unread claim is a rebuild's cost, not a risk of loss, since what could lose something or
# break a build is keep. So Sweep runs one when the user names it by id, never under -AllSafe,
# and only while a live check still finds nothing that keeps it. A target/ also needs the live
# sessions read (#325). Worktrees and sessions at review hold work, and are never run.
# A cold Library or node_modules (#353) is only ever review, so this is the one way it goes.
$SweepByYesKinds = @('worktree-target', 'repo-target', 'cargo-cache', 'project-cache')
function Test-SweepByYes($Item) {
    return $Item.verdict -eq 'review' -and -not $Item.action.manual -and $SweepByYesKinds -contains $Item.kind
}

# Whether a live verdict still lets an item run: safe always, review only for one run by a yes.
function Test-LiveVerdictRuns([string]$Live, [switch]$ByYes) {
    return $Live -eq 'safe' -or ($ByYes -and $Live -eq 'review')
}

function Get-PlanHash($Items) {
    $basis = ($Items | ForEach-Object { '{0}|{1}|{2}' -f $_.id, $_.verdict, $_.reason }) -join "`n"
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $bytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($basis))
    return 'sha256:' + (($bytes | ForEach-Object { $_.ToString('x2') }) -join '')
}

function Format-Bytes($Bytes) {
    if ($null -eq $Bytes) { return '?' }
    if ($Bytes -ge 1GB) { return '{0:N1} GB' -f ($Bytes / 1GB) }
    if ($Bytes -ge 1MB) { return '{0:N0} MB' -f ($Bytes / 1MB) }
    return '{0:N0} KB' -f ($Bytes / 1KB)
}
