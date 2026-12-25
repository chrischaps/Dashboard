---
name: sweep
description: Find stale work and what it costs (idle Claude sessions on closed issues, worktrees of closed issues, the build output of worktrees that must stay, branches a pull request already merged, old ~/dev/target-* cargo caches, main checkouts' target/ dirs, cold Unity Library and node_modules folders) and clean up only what is provably safe. Use when asked to "sweep", "clean up worktrees", "free disk space", "what's eating my disk", "delete merged branches", "which sessions can I close", or "run sweep". Produces a read-only SweepPlan JSON with a safe/review/keep verdict and evidence for every item, then offers to remove only the safe ones after re-checking each against live state.
dashboard:
  label: Sweep
  scope: global
  icon: broom
  inputs: []
  result: json
  schema: ./result.schema.json
  # Signal names a file for the plan, the inventory writes it, and signald reads it (#120).
  resultFile: true
# The inventory only, by path (#90): `claude -p` can't ask, so without these it is denied.
# Its `-Out` is the one write it makes, to the file Signal named. Nothing else is granted.
# Bash, not PowerShell: the PowerShell tool refuses a nested `powershell -File`.
allowed-tools:
  - Bash(powershell -NoProfile -ExecutionPolicy Bypass -File *\.claude\skills\sweep\scripts\inventory.ps1*)
  - Bash(powershell -NoProfile -ExecutionPolicy Bypass -File */.claude/skills/sweep/scripts/inventory.ps1*)
---

# Sweep

Sweep finds stale work and what it costs, shows it with evidence, and cleans up only what is provably safe. The inventory is read-only. Nothing is removed until the user says so, and then only items marked `safe` go, each one re-checked against live state first.

It runs on Windows only (it uses `robocopy`, `Get-CimInstance` and Windows PowerShell 5.1). On any other system, say so and stop. The scripts are in this skill's folder, next to this file:

| Script                       | Does                                                                                                                                                                               |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/inventory.ps1`      | Builds the `SweepPlan` (see `result.schema.json`) and prints a summary. Read-only: no `git fetch`, no writes except the `-Out` file. About 3 minutes at 150 worktrees (see below). |
| `scripts/execute.ps1`        | Takes a plan and runs only its `safe`, non-manual items, after re-checking each: all of them, or build output until enough is free. Writes a `SweepReport`.                        |
| `scripts/check-worktree.ps1` | Answers for one worktree: everything in it is merged, or what isn't (#337, below). Read-only.                                                                                      |
| `scripts/lib.ps1`            | The probes and verdict rules both share.                                                                                                                                           |

Run them with the **Bash tool**, as `powershell -NoProfile -ExecutionPolicy Bypass -File "<this folder>\scripts\<script>.ps1" ...`, with the full path. The skill's `allowed-tools` grants exactly that command for `inventory.ps1`, so the inventory runs without a prompt, even under `claude -p`. Anything else, `execute.ps1` included, still asks.

## What it looks at

- **Sessions**: `claude agents --json`, the RAM of each pid and its children, and the state of the issue `#N` in the session's name (looked up in the repo that holds its cwd).
- **Worktrees**: `git worktree list --porcelain` for every repo directly under `~/dev` (without one, the first folder in Signal's `roots`; `-Root <folder>` names another), including worktrees that live elsewhere, such as scratchpads. For each one it checks the issue state (from an `issue-N` branch, Signal's `signal-N-<tag>` folder, or a `-N` folder suffix, though never a random tag such as the 6 hex characters the Claude app ends a name with), `git status --porcelain --ignored=matching`, commits not in origin's default branch (`git cherry`, plus merge commits), live `claim/issue-N` branches on origin (`git ls-remote`), Claude sessions in it, and processes whose command line names it.
- **A kept worktree's build output**: an item for each `target/` in it, when the worktree itself isn't `safe`. That is the one at its root and any git-ignored one beside a `Cargo.toml` git tracks deeper in, such as a game repo's `engine/target` (#349). It's the output of a worktree that stays for what it holds, so on a nearly full disk the space comes back and the work doesn't move. The worktree's size then leaves those folders out, so nothing is counted twice.
- **Branches** (#337): every branch in each clone under `~/dev`, and every branch on origin in the GitHub repos the signed-in account owns, with the pull request that merged it. Other people's repos keep their branches on origin out of the plan. Two clones of one repo list origin's branches once.
- **Cargo caches**: the `~/dev/target-*` folders that cargo marked as its own (#326, below), with the last write time, any process using them, and what their dep-info files say they were built from (#300).
- **Main checkouts' build output** (#350): an item for each `target/`, by the same rule as a worktree's. Includes a git-ignored `target/` beside any `Cargo.toml` git tracks deeper in the repo, such as a game repo's `engine/target` (#255). A clone one folder below `~/dev`, such as `closeout-1984/SkiMountain`, is a main repo too, with its worktrees and branches, and is named by its path (#349). A folder that is itself a repo, a worktree or a link isn't looked into.
- **The `incremental/` of a recent build** (#352): an item of its own beside each `target/` that is at review only because it is recent (below).
- **Cold project caches** (#353): a Unity project's `Library` and an installed `node_modules`, anywhere under `~/dev`, once nobody has written to one for 60 days. For review only, always (below).
- **Claude data for deleted paths**: `claude purge <path> --dry-run` for project paths that no longer exist. These are for review only.

Folders are sized with parallel `robocopy <dir> NULL /L /S /BYTES /NFL /NDL /NJH` in a runspace pool. `du` takes more than 20 minutes on these folders, and robocopy takes seconds.

**How long it takes** depends on how much is on the machine, and the plan's `phases` says where each run's time went (#257). Measured on 149 worktrees and 75 deleted project paths with nothing else running, a run took 184 s: about 0.5 s per worktree for its git state and about 0.9 s per deleted path for `claude purge --dry-run`, which together are three quarters of it. A busy machine takes longer: the same inventory took 325 s beside another job. The issue states were 5 s of the 185.

**The purge dry runs go `-Throttle` at a time (#304).** Each one starts a Node process (about 2 s), and the deleted paths only grow, since every worktree Sweep removes adds one. By 2026-11-16 there were 319, and run one after another they took 1017 s of a 1228 s inventory, so a sweep under `claude -p` hit the 20-minute limit on a background command. 8 at a time, the same 319 took 146 s inside an inventory that ran beside two others, with the same verdicts and reasons, and progress on the console (`purge dry runs: 64 of 319`). More slots don't help: 16 at a time was no faster than 8, because each dry run reads all of `~/.claude` (518 project folders and 830 file-history folders here), so they wait on the same disk. `purge` takes one path per call, and `--all --dry-run` answers per project entry, not per path, so it can't say which project a deleted worktree's path would resolve to. `purge-dry-runs.test.ps1` proves the parallel runs with a stand-in `claude`. `-SkipClaudeData` leaves out both Claude-data phases; Signal's cleanup on close passes it, since it takes only worktrees and their `target/`.

**Reading issue states.** One GraphQL call per repo. A failed read tries twice more, 1 s and then 3 s later, asking only for the numbers still unread. A read that then still fails puts the reason `gh` or GitHub gave in the plan's `warnings`. A number that doesn't exist is an answer, not a failure: it isn't retried, it gets a warning of its own, and it costs the rest of the repo's answer nothing. Whatever names an unread number stays out of `safe`. `scripts/issue-states.test.ps1` proves all of this with a stand-in `gh`.

**Reading the sessions (#325).** An empty list from `claude agents --json` means no sessions. A non-zero exit, or output that isn't a JSON array of sessions, means nobody knows: no session is listed, every worktree, `target/` and fresh cache that one could be using waits at `review` with `evidence.sessionsKnown: false`, and `warnings` gives what `claude` said. `scripts/sessions.test.ps1` proves it with a stand-in `claude`, from the read to the executor.

## The verdicts

`lib.ps1` holds the rules. Anything that holds work or might be in use is decided before the issue state is looked at:

| Kind                                    | `keep`                                                                                                                                                                                        | `review`                                                                                                                                                                                                                                         | `safe`                                                                                                                                                                                          |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| worktree                                | locked, unless by a dead session; a process or Claude session is in it; live claim (its issue isn't closed); issue open; not tied to an issue                                                 | uncommitted files; git-ignored files that aren't build output (#324); files in a `target/` that cargo didn't make (#348); unmerged commits that no merged pull request has as its head; issue state, git state, claims or sessions can't be read | issue closed, clean, no ignored files but build output, 0 unmerged (or HEAD is the head of a merged pull request), no live claim, no session, no process; or its folder is already gone (prune) |
| worktree `target/`                      | a link; tracked files in it; files in it that cargo didn't make (#348); not git-ignored; a process or Claude session in the worktree; locked, unless by a dead session                        | sessions can't be read; or written in the last 7 days, and its issue is open, claimed or can't be read, or the claims can't be; or written in the last 24 h in a worktree tied to no issue                                                       | none of those, and no write for 7 days, whatever its issue or a claim says (#350). Sooner: its issue is closed (however recently it built), or its worktree is tied to none and it is a day old |
| `incremental/` of a `target/` at review | written in the last 24 h; whatever keeps the `target/`                                                                                                                                        | never                                                                                                                                                                                                                                            | no write anywhere in the `target/` for a day, and nobody in the checkout (#352)                                                                                                                 |
| cargo cache                             | a process names it; files in it that cargo didn't make (#348)                                                                                                                                 | written in the last 24 h, unless every place its dep-info names is finished with it; a place that may build into it is named                                                                                                                     | every worktree it was built for is on a closed issue with nothing in it, or gone (however recently it built); otherwise a day old (it's rebuildable)                                            |
| project cache                           | its Unity project is open in the editor; a process names the project; a Claude session is in its repo                                                                                         | 60 days without a write, and none of those                                                                                                                                                                                                       | never                                                                                                                                                                                           |
| session                                 | busy; status or kind unknown; no `#N`; issue open                                                                                                                                             | uncommitted files in its own worktree; issue state unknown                                                                                                                                                                                       | idle and its issue is closed                                                                                                                                                                    |
| branch                                  | the default branch; `claim/*`; checked out, or being rebased or bisected, in any worktree (for one on origin, of any clone); the head or base of an open pull request; no merged pull request | its pull request merged into another branch; commits after the head that was merged (the reason counts them); GitHub or the checkouts can't be read                                                                                              | a merged pull request into the default branch, and the tip is exactly its head or already in the default branch's history                                                                       |
| main checkout `target/`                 | the same, for the whole checkout, less any worktree inside it (a main checkout has no lock)                                                                                                   | written in the last 7 days; sessions can't be read                                                                                                                                                                                               | none of those, and no write for 7 days                                                                                                                                                          |
| Claude data                             | `purge` would resolve to another project                                                                                                                                                      | path is gone                                                                                                                                                                                                                                     | never                                                                                                                                                                                           |

**One rule for build output (#350).** A `target/` is build output wherever it is, so one rule decides it in a worktree or a main checkout: nobody is in it, it holds nothing but what cargo made, and nothing has been written to it for 7 days (`$TargetIdleDays` in `lib.ps1`). A claim or an open issue still keeps the worktree. It no longer keeps the `target/`: a claim says who may work on an issue, not that anyone is building, and one can stand for weeks while a pull request waits. Main checkouts were never offered at all, and on 2026-12-24 they held 171 GB nobody had built in for a week, `KeepItWarm/engine/target` since September.

- **The price is one cold build**, about 7 minutes for Flint, for whoever comes back after more than a week. No work is in the folder.
- **"Nobody in it" is about the whole checkout.** A session anywhere in a main checkout keeps every `target/` in it, and the reason names the session or the process. One in a worktree inside it (`.claude/worktrees/...`) is that worktree's, and doesn't.
- **The last write is read down to `deps`** (`Get-BuildLastWrite`). A build for a target triple changes only `target/<triple>/debug/deps`, one level deeper than the old look went, so such a build had looked a month old while it ran. Cargo 1.100 has no `deps`: it writes in `build/<crate>/<hash>/` and touches nothing above, so each of those is asked too (#352).
- **A build that starts after the plan stops the delete.** Processes are matched by command line and image, never by the folder they run in, so a bare `cargo build` can go unseen between two compilers. Its writes can't: the executor reads the last write again right before each delete, and skips one written since the plan, even one the user said yes to.

`idle-targets.test.ps1` proves it for main checkouts, `kept-targets.test.ps1` for worktrees, and `fresh-targets.test.ps1` for the build that starts mid-sweep.

**A recent build gives up its `incremental/` first (#352).** A build from this week is too useful to delete, but part of it is cheap to lose: `incremental/` was 105 GB of the cargo output here on 2026-12-24. So a `target/` that waits at `review` only for its age gets a second item, a `target-trim`, for the `incremental/` folders in it, across profiles and target triples.

- **What it costs:** cargo decides what to build from its fingerprints, not from `incremental/`, so with nothing changed the next `cargo build` compiles nothing. The next time a crate of the workspace changes, it and the crates that use it compile whole, once. Every dependency stays built. `trim.test.ps1` proves it with a real `cargo build`.
- **`safe` or `keep`, never `review`:** `safe` once nothing in the whole `target/` was written for a day, and `keep` until then. A yes can't change that, since the risk is a build running now, not a rebuild's cost. A `target/` at `safe` or `keep` has no trim: it goes whole, or stays whole.
- **Bytes are counted once.** The `target/`'s `sizeBytes` leaves out what the trim owns, and `evidence.trimBytes` says how much that is. Taking the whole `target/` takes both, so its result counts both, and a trim named beside its `target/` is dropped.
- **Its `path` is the `target/`, which stays.** The executor never deletes that path for a trim (its action is `trim-target`, not `delete-dir`). It finds the `incremental/` folders again itself, each beside cargo's own `.fingerprint` or lock and none through a link, after the same last look as any `target/`.
- **The week goes on.** Deleting a folder marks the one above it as written now, which would make a trimmed `target/` wait another week to go whole. The executor puts that time back.

**What git ignores counts as work too (#324).** `git status` never lists ignored files unless asked, and `git worktree remove` deletes them without `--force`, so a closed worktree holding an ignored `.env` or `renders/` used to read as clean. Now any ignored file or folder holds the worktree at review, and the reason names some of them. Four things don't:

- **Build output**, which a build makes again: folders called `target`, `node_modules`, `dist`, `__pycache__` or `.astro`, Flint's `.flint/procgen-cache`, and mdBook's `book/` when its `book.toml` is beside it. That is the list 87 real worktrees called for on 2026-12-23. To add to it, edit `Test-BuildOutput` in `lib.ps1`. A name not on it costs disk, never a file.
- **`.claude/settings.local.json` while it is byte for byte the main checkout's.** Claude Code copies it into each worktree it makes, and 40 of those 87 held one. A changed copy holds the worktree.
- **An empty folder.**
- **An ignored file inside build output other than a `target/`**, since git names only the folder. A `target/` is looked through, below.

`evidence.ignoredCount` and `ignoredSample` hold what was found. The worktree's `target/` is still decided on its own. The executor reads all of this again before it removes anything.

**A `target/` is looked through for files cargo didn't make (#348).** Everything in a git-ignored `target/` used to count as build output. On 2026-12-24 `~/dev/Modular/target` held 16 GB of films, takes and stems in `showcase/`, and a closed issue's worktree laid out the same way would have lost them unattended. Now `Get-ForeignFiles` in `lib.ps1` walks each `target/` and cache by cargo's own layout, and whatever the layout doesn't explain keeps the folder: a `target/` or cache at `keep`, its worktree at `review`. The reason gives the count, the total size and the three largest names, and `evidence` has `foreignCount`, `foreignBytes` and `foreignSample`. For a worktree that covers every ignored `target/` in it, `engine/target` too. What passes:

- **A profile's folder**, known by cargo's `.fingerprint` or lock in it, or by the name `debug` or `release` directly in a target folder. Its `deps`, `incremental`, `build`, `.fingerprint` and `examples` are cargo's and never opened, which is why this takes milliseconds: nearly all of a `target/` is in them. Loose files beside them pass only as something a compiler writes (`.exe`, `.pdb`, `.d`, `.rlib`, `.dll`, `.wasm` and the like), so a film in `target/release/` is found.
- **`doc`, `tmp` and `package`**, only in a folder that has cargo's marker or a profile in it. That is the `target/`, a triple's folder, or a target folder inside this one. A song's own `release/` or `tmp/` isn't one.
- **What trunk and Flint's builds and tests write there:** `wasm-bindgen`, `wasm-opt`, `wasm-clippy`, `flint-launch`, `flint-games`, `test-output` and `web-player-<key>`.
- **An empty file or folder, and a link**, which is unlinked and never followed.

The lists are what 53 real cargo folders called for. Run over the 52 still there, it held four, each rightly, in 0.7 s for all of them. To add a name, edit `$CargoRootFolders` or `$CargoProfileFolders`. One that isn't listed costs disk, never a file. A folder that can't be read through is held as well. For a main checkout the reason also says to move them out before running `cargo clean`, which would delete them. The executor looks again right before each delete. `foreign-files.test.ps1` proves the layout, and `held-files.test.ps1` the holds.

**Closed work doesn't wait on rules meant for live work (#300).** Three rules held most of a closed issue's disk: a `target/` or cache written in the last day, a claim branch left on origin after its issue closed, and commits a squash merge never puts in main. Now:

- **A claim on a closed issue holds nothing.** The claim kit's own rule is that a claim ends when its issue closes, and `scripts/issue.sh reap` deletes it; the branch is left only in a repo whose reaper didn't run. The evidence still holds the claim's SHA, with `claimLive: false`, and the reason says to reap it. A claim on an issue that is open, or can't be read, still keeps the worktree, and its `target/` until that has gone a week without a write (#350).
- **Squash merges count as merged only when GitHub says so.** For a worktree on a closed issue whose commits `git cherry` can't find in the default branch, the inventory asks GitHub (one GraphQL call per 40 commits, `associatedPullRequests` of each HEAD) for a merged pull request whose head is exactly this HEAD. Then `evidence.mergedPr` names it and the worktree is safe. A commit made after that head, a HEAD never pushed, or a read that fails leaves it in review. Uncommitted files still keep it in review. The executor asks again before removing.
- **A closed issue's `target/` is safe however recently it built**, once no session, process, live claim or live lock is in its worktree. Nobody is building there; a build from the last day was the last build of finished work. A worktree tied to no issue still waits a day, and one on an open issue a week (#350).
- **A cargo cache says what it was built for.** Cargo writes a dep-info file beside every artifact (`target-391\debug\flint.d`), whose first line names each source it read by absolute path. The inventory reads them (the top-level ones of each profile, else the newest in `deps\`), drops sources under `~/.cargo`, `~/.rustup` and the cache itself, and maps the rest to the longest worktree or main checkout that holds them. `evidence.builtFor` lists each place with `holds`, why it may still build into the cache, or null. When every place is a worktree on a closed issue with nothing in it, or a folder that is gone, the cache is safe however recent; a main checkout, a folder still there that isn't a worktree, an open issue, a claim, a session or a process keeps the day's wait.
- **A dead session's lock no longer keeps a `target/`**, as it already didn't keep its worktree.

The never-safe cases stand: uncommitted work, a live claim, a live session or process. `closed-work.test.ps1` proves each fix against a throwaway repo, and that what holds work is still kept by a forged plan.

**A merged branch is proved merged by GitHub (#337).** Git can't see a squash merge, so finished branches read as unmerged and pile up: on 2026-12-24, 139 of Dashboard's 159 branches on GitHub were exactly the head of a merged pull request. The proof is the one squash-merged worktrees already go by (#300): a merged pull request whose head is this very commit. A branch in the default branch's history needs a merged pull request made from a branch of its name as well, since one just cut from main has main's tip, which some other pull request merged. `evidence` says which held: `mergedPr`, `exactHead`, `inDefault`, `commitsAfter`. If GitHub can't be read, no branch there is safe and `warnings` says why; after two repos in a row get no answer, the rest aren't asked. A call that gets nothing back is tried twice more. On 2026-12-24 the whole of `~/dev` took 395 s for 2,688 branches over a poor connection, of which 2,007 were safe; Dashboard's 225 alone took 23 s. `branches.test.ps1` proves the rules and the deletes against a throwaway origin and two clones.

**A `target-*` folder is a cache only if cargo says so (#326).** The name used to be enough, so a git repo called `target-practice` was deleted with its unpushed commit. Now the folder must hold cargo's own marker, `.rustc_info.json` or a `CACHEDIR.TAG` that says cargo made it, and no `.git` (a repo's folder or a worktree's file), which outweighs both. A name ending in a dot or a space is out too, since Windows reads it as the folder without it. The inventory doesn't list anything else, and the executor asks again and refuses it, so a forged plan can't name one.

**Cold project caches are offered, never taken (#353).** On 2026-12-24 ten Unity projects held 19 GB of `Library`, none written in 84 days, and old `node_modules` about 4 GB more. Neither comes back as surely as a cargo build: a reimport needs an editor version and packages that may no longer be available, and an install loses an edit made by hand inside. So these are never `safe`, and the reason says what brings each back.

- **Unity**: a `Library` beside both `Assets` and `ProjectSettings`, in any folder, git repo or not, that holds Unity's own `ArtifactDB` or `SourceAssetDB`. The reason names the version in `ProjectSettings/ProjectVersion.txt`.
- **Node**: a `node_modules` that git ignores, beside a `package.json` and a lockfile. The reason names the command that installs from that lockfile. A project in no git repo isn't offered, since nothing there says the folder is ignored. pnpm hard-links its files to its store, so the reason says one of its folders may free less than its size.
- Neither is offered if git tracks a file in it, or if it is a link.
- **Open in the editor** means something holds the project's `Temp/UnityLockfile`, not that the file is there: a crash leaves it behind, and Stillwater's was ten months old.
- One inside a worktree that is `safe` isn't listed, since it goes with the worktree. In any other, its bytes come off the worktree's size.
- **The last write is read from two levels** (`Get-LastWrite`), and each folder there is opened for its time, since the one its parent lists can be a second or more out of date (#360). A write deeper than that, in a folder that was already there, doesn't show.
- The walk that finds them takes about 15 s and runs beside the git reads. `-SkipProjectCaches` leaves it out; Signal's cleanup on close passes that.

`project-caches.test.ps1` proves the rules and the deletes.

**A lock is passed over only when it is provably stale (#256).** Claude Code locks a session's worktree with the reason `claude session <name> (pid N)`, and the lock outlives the session. When that pid is gone, or now belongs to another program, the other rules decide as if there were no lock, and the evidence holds `lockReason`, `lockPid` and `lockPidAlive`. A live `claude` pid keeps the worktree. So does any other lock, including one with no reason, since someone chose it.

**Desktop sessions are never closed by Sweep.** A safe interactive session gets the `close-in-app` action, and the user closes it in the Claude app. Only background (`claude --bg`) sessions can be stopped, with `claude stop`.

A worktree that is safe has no `target/` item of its own: every `target/` in it goes with it. The one exception is `inventory.ps1 -TargetsForFile <file>` (one worktree path per line), which lists each `target/` of those worktrees as an item even when the worktree is safe. Its verdict is then `safe` however recently it was built, because the worktree around it is safe to remove whole, and the executor checks that again from live state (#277).

## Is everything in this worktree merged? (#337)

```
powershell -NoProfile -ExecutionPolicy Bypass -File "<skill>\scripts\check-worktree.ps1" -Path "<worktree>"
```

Run `git fetch origin` first: the script fetches nothing. It looks up each commit the default branch lacks, and says how it was merged: its patch is there (a rebase), or it is the head of a merged pull request into it, or under one (a squash). It names uncommitted files, git-ignored files that aren't build output, and a rebase or merge left halfway. `-Json` gives the same as an object.

| Exit | Means                                                                                            |
| ---- | ------------------------------------------------------------------------------------------------ |
| 0    | everything in it is merged                                                                       |
| 1    | something isn't, and the output names it                                                         |
| 2    | it couldn't tell (GitHub or git couldn't be read, or this is a main checkout). That is not a yes |

It is for the moment a tool says a worktree's commits "will be lost". Bring the user this answer with the question. It says nothing about sessions, claims or locks, and whether a pass may stand in for the user's own yes is the user's to decide.

## Cleanup on close (#277)

Signal runs Sweep itself when an issue closes, so nobody has to remember to. Each minute signald (`apps/signald/src/sweep/cleanup.ts`) looks for worktrees whose issue has closed and whose PR is no longer open. For those it runs this inventory and takes only the items the plan calls `safe` for those worktrees: the worktree whole, or else every safe `target/` in it, `engine/target` included. Then it hands them by id to `execute.ps1`, which checks each one against live state again. No rule there decides what is safe; the ones above do. Whatever stays is named in the Stream with the plan's reason, and looked at again after 30 minutes, when the retirer may have stopped the session that held it. A cleanup that removed anything leaves a "Sweep on close" note in the Vault, when Signal's config names one.

**Then its branch (#337).** The branch is `keep` while its worktree has it checked out. So signald remembers which branch each issue's worktree was on, and once the worktree is gone, whoever removed it, asks for that branch alone with `inventory.ps1 -OnlyBranchesFile <file>` (`<repo path><tab><branch>` lines). That sizes no folder and takes seconds. Whatever is `safe` of it, here and on origin, goes to the executor. Only `worktrees` mode does this, only for the closed issue's own branch. It leaves no Vault note; the run keeps the name, the commit and the command that restores it. A restart of signald forgets the branches still waiting, and a sweep from the panel finds them. The worktree inventory itself passes `-SkipBranches`.

Each project picks how far it goes with `cleanOnClose`, under `projects` in Signal's config (`~/.signal`): `worktrees` (the default), `targets` (only the `target/`, passed to the inventory with `-TargetsForFile`), or `off`. signald reads it each time it looks, and again once the inventory is done, so an edit takes effect without a restart (#324). While either config file doesn't parse or validate, nothing is cleaned, since an `off` in it can't be read; signald's log says so.

**When the disk runs low (#351)**, signald (`apps/signald/src/sweep/room.ts`) runs this for build output alone. Under `keepFree.belowGb` free (60 GB unless the config says otherwise) it takes an inventory and passes the `safe` `worktree-target`, `repo-target`, `cargo-cache` and `target-trim` items to `execute.ps1 -UntilFreeGb <keepFree.untilGb>` (150). A project with `cleanOnClose: "off"` is left out, and so is a cache built from one of its checkouts. It shares a lock with cleanup on close. If everything safe goes and the goal isn't met, the Stream says how far it got and what holds the rest, and it looks again after an hour.

signald runs the copy of this skill in `~/.claude/skills/sweep`, so sync that copy after changing these scripts.

## Flow

### 1. Inventory

Write the plan to the session's scratchpad (or a temp folder):

```
powershell -NoProfile -ExecutionPolicy Bypass -File "<skill>\scripts\inventory.ps1" -Out "<scratch>\sweep-plan.json"
```

**If the arguments end with `result-file=<path>`, Signal is running you** (`claude -p`, nobody to ask). Run the inventory with `-Out` set to exactly that path, and nothing else:

```
powershell -NoProfile -ExecutionPolicy Bypass -File "<skill>\scripts\inventory.ps1" -Out "<the result-file path>"
```

Then answer in one sentence, such as "Wrote the plan: 173 items, 12 safe." Don't print, read or summarize the plan, and don't touch the file: signald reads it, checks it against the schema and renders it. Reading a 190 KB plan back as the answer is what made a sweep take ten minutes instead of one (#120). If the command fails or is denied, say so in that sentence and stop. Don't try another way to run it, and never write the file yourself: Signal fails a run that had a tool denied (#90), and one with no file.

**If you're running non-interactively without a `result-file`** (plain `claude -p`, or the arguments include `--json`), run it with `-Json` instead, print exactly the JSON object it outputs, and stop. The plan is large, so the Bash tool may save the output to a file and show you a preview; then open that file with the **Read** tool and answer with the JSON it holds, unchanged. Run no other command on it: no `python`, `jq`, `node` or PowerShell to parse, minify or check it. The skill grants none of them, and Signal fails a run that had a tool denied (#118).

### 2. Summarize

Read the plan JSON and tell the user, in this order:

1. One sentence with the headline: how many items and GB are safe, against the free space on the drive (`disk.freeBytes`), and how much RAM the idle sessions on closed issues hold.
2. A short table by kind: count and GB that are safe, review and keep.
3. **Every `review` item**, with its evidence (the `project-cache` ones as one line per kind, with the total and the oldest, since they hold no work): the uncommitted files (`evidence.dirtySample`), or the unmerged commits (run `git -C <path> log --oneline <defaultRef>..HEAD` to show them). These hold work, so the user decides what happens to them.
4. The `safe` branches on a line of their own, by repo, with how many are on GitHub, since deleting those reaches every machine.
5. `keep` items grouped by reason, in a line each (for example "3 with live claims: TheCapitol-302, -410, -520").
6. The desktop sessions to close in the Claude app, by name.
7. Any `warnings`, in the words the plan gives them: they say why a read failed, and which worktrees that held back.

### 3. Offer

Ask once, with AskUserQuestion: "Sweep the N safe items (X GB)?" The options are: sweep them all; dry run first (`-DryRun`, which re-checks and lists what would run); pick items (then pass `-Ids`); or not now.

**Ask about branches apart from the rest (#337).** `-AllSafe` leaves them out. If there are safe ones, ask a second question that says how many, and how many of them are on GitHub. On a yes add `-AllBranches`, or name some in `-Ids`.

Only `safe` items are offered. A `review` worktree or session holds work: if the user wants one gone, show them the evidence and the command to run themselves, and don't run it for them as part of the sweep.

Review build output is different (#321). A `worktree-target`, `repo-target` or `cargo-cache` at `review` costs a rebuild and nothing else, since whatever could lose something or break a build is `keep`. If the user asks for one, pass its id in `-Ids`: the executor runs a named one while its live re-check finds nothing that keeps it. `-AllSafe` never takes it.

A `project-cache` (#353) goes the same way, by its id and on the user's word. Say what it costs first, from its `reason`: a reimport in a named Unity version, or an install.

### 4. Execute

Run it in the background, because deleting a few hundred GB takes minutes:

```
powershell -NoProfile -ExecutionPolicy Bypass -File "<skill>\scripts\execute.ps1" -Plan "<scratch>\sweep-plan.json" -PlanHash "<the plan's planHash>" -AllSafe -Report "<scratch>\sweep-report.json"
```

If the user wants a certain amount free rather than everything gone ("get me to 150 GB"), pass `-UntilFreeGb 150` in place of `-AllSafe` (#351). It takes only `safe` build output, the folder written longest ago first, whichever kind it is, and trims (#352) only once nothing is left that can go whole. It deletes one at a time, reads the drive after each, and stops at the goal. With `-Ids` or `-IdsFile` it chooses only among those, and refuses any that isn't safe build output. The report's `goal` says whether it was `reached`, and how much safe output it left alone (`leftCount`, `leftBytes`). `-DryRun` adds up the plan's sizes instead, which run about 9% high, so it can name a folder too few.

`-PlanHash` is the hash of the plan you summarized to the user. The executor runs a plan only by its hash: if the plan's items no longer hash to it (a verdict or reason changed since the inventory), it refuses the whole plan and touches nothing. Never edit a plan to make it pass. Run the inventory again.

The executor:

1. Checks the hash. Then it refuses anything not marked `safe` in the plan, and lists manual items (desktop sessions) without touching them.
2. Re-checks every item against live state: it fetches the default branch, re-lists claims, worktrees and sessions, re-reads git status and issue state, and requires the same HEAD. Anything whose evidence changed is skipped, with the reason.
3. Deletes cargo caches, and each git-ignored `target/` of a worktree being removed, in parallel, each looked through once more for files cargo didn't make as its turn comes (#348). Then each `target/` of the checkouts that stay, worktrees and main ones, also in parallel: sessions, processes, git state, the lock and the last write are read once more as each delete starts (the repo's claims and issue states on a 30 s window, below), and only that folder goes. One written since the plan is skipped (#350). The item's path must be a `target/` that the inventory's own search finds in a linked worktree git lists for that repo (#349), or in a main checkout under the root for a `repo-target`, so a plan can't aim this anywhere else. The delete is .NET's own on the literal `\\?\` path, with no `cmd` and no `robocopy` (#326): `cmd /c rd` split a path at its `&` and deleted the sibling, and `robocopy /MIR /XJ`, the fallback when a file was in use, went through junctions and emptied what they pointed at. The cold project caches named by id go last in this step, each after its own re-check: that it still is one, under the root and through no link, 60 days without a write, and that no editor, process or session is using it (#353). The last write is read again after all of that, and one written since the plan is skipped (#360). Junctions are unlinked, long paths and read-only files go, and a cache that can't all go keeps cargo's marker, so the next inventory still finds it. `cache-folders.test.ps1` proves each of these.
4. Re-checks each worktree once more, right before it goes (see **What the last re-check reads** below). If it is locked, the lock must be the one the plan showed, its pid still not a `claude` process, or the worktree is skipped; then it runs `git worktree unlock`. It then unlinks the git-ignored folder links inside it (pnpm's junctions in `node_modules`: the link only, never what it points at), then runs `git -c core.longpaths=true worktree remove <path>` (never `--force`) and `git worktree prune`. The branch stays, for a later sweep. Git for Windows follows a junction as if it were a folder, deleting its target and stopping at the first one left dangling with "Directory not empty" (#206), so a worktree holding a link git doesn't ignore fails with that link named, and git never runs on it. A removal that still fails names what is left in the folder.
5. Deletes each branch it was given, one at a time, only at the commit the plan showed (#337). Right before each it reads the checkouts again, in every clone for a branch on origin, and the repo's open pull requests and origin's branches when they are 30 s old. git compares the commit itself as it deletes: `git update-ref --no-deref -d <ref> <sha>` in a clone, `git push --force-with-lease=<ref>:<sha> origin :<ref>` on origin. A branch that moved in between is skipped. It refuses a repo the signed-in account doesn't own, and an origin whose push URL is another repo. Each result has `branch`, `commit` and `restore`, the command that puts it back; if the commit is gone here, `git fetch origin pull/<n>/head` still has it.
6. Reads the sessions again before each stop and runs the whole session check on that row (#325), since the deletions before it can take minutes: a session that is busy now, or a list that can't be read, is skipped and left running. Then runs `claude stop <id>` for safe background sessions, with the short id `claude agents --json` gives (the uuid's first 8 characters; the full uuid finds no job, #170). A session that ended on its own before its stop is skipped, not failed.
7. Writes a `SweepReport`: free space before and after, every item's outcome, and `phases`, how long each phase took and how many of each live read it made. Each worktree and `target/` result has `checkMs`, the part of its `ms` the last re-check took, so a slow run says whether the checks or the removals were slow.

**What the last re-check reads (#302).** Right before each `target/` delete (step 3) and each worktree remove (step 4), the executor reads again whatever could make that one folder unsafe. Some of it belongs to the folder and some to its whole repo, and only the repo's part is shared:

| Read                                                                                       | How often                                                   | Why                                                                                        |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `git worktree list` (this worktree's HEAD, lock and whether its folder is there)           | every worktree                                              | a moved HEAD or a new lock means someone is working there                                  |
| `git status`, commits not in the default branch                                            | every worktree                                              | uncommitted, git-ignored or unmerged work, and files in a `target/` that cargo didn't make |
| the process table (`Get-CimInstance Win32_Process`), once                                  | every worktree                                              | a process in the folder, and whether a lock's pid is still a `claude`                      |
| `claude agents --json`, from that same table                                               | every worktree                                              | a session that started in it                                                               |
| claim branches on origin (`git ls-remote origin refs/heads/claim/*`)                       | once per repo, then again when 30 s old (`-RepoTtlSeconds`) | a live claim, which only an open issue has                                                 |
| the state of the repo's issues, every number the sweep has read there, in one GraphQL call | with the claims                                             | an issue reopened since the plan                                                           |
| whether a merged pull request has this HEAD as its head (#300)                             | once per HEAD per sweep                                     | a merged pull request stays merged; a new HEAD is a new read                               |

So a claim pushed, or an issue reopened, during a sweep is seen within 30 s, plus the time of the read itself; on a repo's first worktree in steps 3 and 4 both are always read fresh. A claim matters only on an open issue, and the issue state is read on the same window. A read that fails leaves the claims unknown, the issue unread or the sessions unknown, and that worktree is skipped. A failed session read also skips a `target/` named by id (#325): a yes accepts a rebuild, not a delete under a build nobody could look for. Before this, every worktree re-read its repo's claims, worktree list, sessions and the process table (twice): on 2026-11-09, 88 worktrees took about 40 minutes. `closed-work.test.ps1` proves that a session started in a worktree, or a file written in it, after phase 1 and after the repo was read, keeps that worktree, and that with the window at 0 a reopened issue does too.

With `-Progress <path>` it also rewrites a small `SweepProgress` there as it goes (#303): the phase, items settled of all, the free space gained so far and the item in hand, at each item and every 5 s while a deletion runs. A long sweep can be watched by reading that file. One that hasn't changed it in minutes is stuck on its `current` item.

Signal's panel does this step itself (#29): **Sweep** posts the run and the plan's hash to signald, which takes the plan from the finished run (never from the browser), recomputes its hash, refuses any item that isn't safe and Sweep's to run, and runs this script with `-IdsFile` and `-Progress`, whose readings the panel shows while it runs. Then it writes the report to the Vault, when there is one, as a note, which shows in the Stream. `skills/sweep/scripts/execute.test.ps1` proves, against a throwaway repo, that a dirty worktree, an unmerged commit, a live claim and a busy session are never removed, even by a plan forged to call them safe, and that a worktree with a pnpm `node_modules` is removed without following a junction out of it; `locks.test.ps1` proves that of all locks only a dead session's is ever cleared. `test-kit.ps1` lists the six parts of the executor's test, which share it.

### 5. Report

Report the GB freed (`freedBytes`, measured on the drive) against what the plan expected (`plannedBytes`), anything skipped or failed with its reason, and the desktop sessions still to close. If the user keeps a notes vault, offer a note such as "Sweep – reclaimed 214 GB, kept 4 worktrees with work in them – <date>".

## Never

- Never `rm -rf`, `Remove-Item` or `rd` a worktree. Only `git worktree remove` without `--force`, and `git worktree prune`.
- Never `git worktree unlock` anything but an approved item whose lock names a pid the re-check just found dead.
- Never mark a worktree `safe` when it has uncommitted or unmerged work, a live claim, or a session or process in it. Never edit a plan to change a verdict.
- Never delete a branch with `git branch -D` or `git push --delete`. A `safe` `branch` item is the one way, since it goes only at the commit that was proved merged. Never delete a `claim/*` branch: `scripts/issue.sh` does.
- Never delete a `target/`, or the `incremental/` in one, by hand or outside the plan. A `worktree-target`, `repo-target` or `target-trim` item is the one way, and it leaves the checkout's HEAD, branch and status as they were.
- Never take a `project-cache` the user didn't name, however old it is or full the disk.
- Never run `claude purge --all`, and never purge a path inside a repo: `claude purge <worktree path>` resolves to the **main repo's** project and would delete its transcripts.
- Never close or stop interactive desktop sessions, and never run `cargo clean`: it empties a folder whatever is in it.
- Never `git fetch` during the inventory. It must have no side effects, so every git call goes through `Invoke-Git` with `--no-optional-locks`, which keeps `git status` from rewriting a worktree's index.
