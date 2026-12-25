# Signal: a development dashboard

*Design document, v0.1. Written 2026-10-28.*
*Visual direction: **D · Glass** from the [Dashboard Directions canvas](https://claude.ai/artifact/SzNjs9gbhmQAhr2DWwRcuY) (page "Round 2 · techno").*

## 1. Why this exists

Work now happens in many places at once. On a normal day there are a dozen Claude sessions on The Capitol, claims on GitHub branches, worktrees piling up in `~/dev`, CI runs, and notes landing in Claude's Vault faster than anyone reads them. Each piece is visible somewhere, but nothing shows the whole workshop: what's alive, what's waiting on you, what has been learned, and what's left lying around.

Signal is the one place to start the day and to go back to during it. It should do four things:

1. **Show the whole workshop at a glance.** Projects are panes in space. Each is sized by its open work and set back according to how long it has been untouched. Agents at work are visible traces.
2. **Let you drill in and act.** Open a project to see its issues, sessions, Vault notes, worktrees and CI. From there you can decide, launch agents and run skills.
3. **Make the Vault a working memory.** Every issue shows the notes that talk about it, and every note links back to its issues and projects.
4. **Keep the workshop clean.** One-off skills, starting with **Sweep**, find stale sessions, worktrees and caches, show what they cost, and clean up safely.

The data moves quickly: claims changed twice while the mock-ups were being drawn. So Signal is **live**: it is built from collectors and an event stream, not from snapshots.

### Principles

- **Real data only.** Every number on screen comes from a collector and shows how old it is. If a value is missing, the screen says so and shows no number.
- **Size means work, depth means time, light means activity.** The visual encodings are few and the same everywhere.
- **Every action is safe by default.** Destructive actions show a dry-run plan first, re-check before they act, and log what they did.
- **Use the tools you already have.** Signal calls `git`, `gh` and `claude` with your existing sign-ins. It doesn't add OAuth apps or tokens of its own.
- **Local first.** Signal binds to `127.0.0.1` only, keeps its cache on this machine and syncs nothing. One exception, opt-in per phone: a sealed alert through the phone's push service, which [§5](#telling-the-phone-250) says exactly.

### Non-goals (v1)

- It doesn't replace GitHub, Obsidian or the Claude desktop app. It links into them.
- It doesn't aggregate several machines. Each machine runs its own Signal; claims on GitHub already work across machines.
- It doesn't edit notes, and it doesn't have a code editor or terminal emulator.
- It isn't hosted or multi-user.

## 2. Who uses it, and for what

There is one user, whoever's machine it runs on, plus the agents they dispatch. It was built for Chris, whose workshop this document describes, so its examples are his: his projects, his Vault, his two machines. None of that is in the code. What's particular to a person is in their own configuration ([CONFIG.md](CONFIG.md)), and Signal starts with none. The jobs it does:

| Job | Where | What it needs |
|---|---|---|
| Morning glance: what moved, what's alive, what needs me | Field (landing) | Panes sized by open issues, agent traces, the stream, the *needs you* count |
| Decide a `needs-decision` issue | Issue focus | The issue, its Vault threads, and "draft a decision memo" |
| Send agents at issues | Project › Board / Issues, command bar | Select issues → skill, model, where → launch |
| Run a one-off skill | Skills dock, command bar | Skill registry; structured result rendered as a panel |
| Clean up | Sweep | Disk, memory and session inventory with safe actions |
| Find what we know about X | Vault, command bar | Full-text and link index across 776+ notes |
| Pick a quiet project back up | Field (panes set back) | Last touch, last note, top open issues |

## 3. Visual language (Glass)

Signal is holographic and techno: thin light on dark glass, with a little terminal under it. The look comes from *Minority Report* and modern TUIs. There is no astronomy and no skeuomorphism.

### Tokens

| Token | Value | Use |
|---|---|---|
| `--ground` | `#03060B` → radial `#0B1A26` | Page background |
| `--glass` | `linear-gradient(160deg, rgba(92,225,255,.10), rgba(92,225,255,.03))` + `backdrop-filter: blur(6px)` | Pane fill. Panes at depth 2–3 keep the fill but drop the live blur, which costs GPU on every frame and barely shows through their faded frame (#233) |
| `--edge` | `rgba(92,225,255,.32)`; `#5CE1FF` on hover or focus | Pane border, corner brackets |
| `--signal` | `#5CE1FF` (cyan) | Primary accent, claims, focus |
| `--ice` | `#CFF6FF` | Pane titles |
| `--text` / `--muted` | `#DDEBF5` / `#7F96AB` | Body / labels (muted is 6.6:1 on ground) |
| `--live` | `#B6FF5C` (lime) | A working agent, live traces, CI passing |
| `--attention` | `#FF9F43` (amber) | Needs a decision; destructive actions |
| Display face | **Oxanium** 300/400/600, tracked caps for titles | Pane names, big numbers |
| Body face | **JetBrains Mono** 300/400/500 | Everything else |

### Encodings, which are the same everywhere

| Channel | Meaning |
|---|---|
| Pane **area** | Open issues, on a square-root scale with a floor for repos that have none |
| Pane **depth** (translateZ, opacity, blur) | Time since the last touch (commit, session or note): in front if it was today, at the back after 10+ days |
| Pane **tilt** | Layout only; it carries no meaning |
| **Lime trace** with a moving dot | An agent session working on this project, one per session |
| **Cyan tick** | A claim held (`claim/issue-N` branch) |
| **Amber ◆** | A `needs-decision` issue |
| Dotted **link line** | Code or links shared between projects (configured, e.g. Capitol ↔ Flint, Soba ↔ Seoul) |
| Block **sparkline** | Commits per week, last 8 weeks |

### Pane anatomy

A pane has corner brackets at top-left and bottom-right, a tracked-caps title, a big Oxanium number (its open count), a body (traces, the last commit, the latest note) and a footer (sparkline, ◆ count, note count). Hovering lights the edge and shows a glow. Clicking brings the pane forward: it scales to fill the viewport while the others recede, which is the drill-down transition.

### Motion

- Trace dots run at a constant 2.4 s per crossing. They stop when the session goes idle.
- When something changes, the pane edge pulses once in the color of what changed. Nothing animates continuously apart from live traces.
- `prefers-reduced-motion`: there are no traces in motion, no tilt, and drill-down is a crossfade.
- Anything that loops or beats animates only `transform` and `opacity`, so it runs on the compositor and no frame lays out or repaints (#233). A color, glow or shadow that has to change is painted once on its own layer and faded by opacity, never animated itself. Every frame something moves, the panes it crosses re-blur their backdrop, so the live blur stays on the panes where it shows.

### Accessibility and layout

- Every pane is a real `<a>` or `<button>`. The Field has a list view (toggled with `L`) that shows the same panes as a ranked, keyboard-navigable list.
- `?` opens the keys overlay: every binding, from one list (`apps/web/src/keys/keymap.ts`), with the groups that work where you are lit. The bindings are the same everywhere: `Esc` steps back one layer, `j` / `k` move a cursor in every table, `x` picks, `/` searches, `Ctrl K` opens the command bar.
- Text contrast is at least 4.5:1. Amber and lime differ in lightness, not only in hue.
- Below 760 px the Field turns into a stacked list of panes with no 3D.
- **On a phone (#249).** `apps/web/src/styles/phone.css` holds it all, inside media queries, so desktop layouts can't change: `max-width: 760px` for layout and `hover: none` for hiding hints about keys. The Field leads with Needs you, then Working, then the projects. Every target is at least 44 px, tables stack as cards, and Issue focus, PR focus and the launch form take the whole screen, with PR focus's verbs ahead of its reading. A thumb bar (`ui/PhoneDock.tsx`), which isn't in the page at desktop widths, has Field (Close while a focus is open), Needs you, Working and Go, the command bar.
- **The line down (#249).** A phone's line fails in ways a desktop's doesn't. A proxy's 502 closes an EventSource for good, and a sleeping machine can leave it open and silent, so `store/connect.ts` reopens a closed stream, treats 45 s of silence as gone (signald beats every 15 s), and looks at once when the phone wakes. Over the tailnet, `ui/LinkNotice.tsx` then names the machine and says how old the page is.

## 4. Information architecture

```
Field (landing)
├── Stream (side pane): claims, session state changes, notes, CI
├── Needs you: count + top needs-decision issue
├── Command bar (Ctrl K): search everything, run skills, launch agents
└── Project  (pane pulled forward)
    ├── Board      agent lanes: Working · Claimed · Landed today · Decide
    ├── Issues     filterable table, multi-select → Launch
    ├── Sessions   claude sessions for this project (live state, memory, issue state)
    ├── Vault      notes for this project, timeline, backlinks
    ├── Worktrees  each with its branch, dirty/unmerged status, issue state, size
    ├── CI         recent runs
    └── Issue focus (overlay pane): body, labels, Vault threads (direct / keyword), actions
Sweep (global skill pane): inventory → plan → confirm → report
Skills dock: global and per-project skills as buttons
```

The mock-ups for the Field and the Project board are on the canvas: `D-Glass`, `D-Project` and `D-Sweep`.

## 5. Architecture

```
┌──────────────────────── browser (localhost) ────────────────────────┐
│ React + Vite + TS  ·  Zustand store  ·  Glass components            │
│   ▲ SSE /events (snapshot + patches)      │ POST /actions/*         │
└───┼───────────────────────────────────────┼─────────────────────────┘
    │                                       ▼
┌───┴──────────── signald (Node 22 + TS, Hono, 127.0.0.1:4317) ────────┐
│ Collectors ──► Store (SQLite: better-sqlite3, FTS5) ──► Event bus    │
│  · repos     git CLI, fs watch on .git/HEAD, refs                    │
│  · github    gh api (GraphQL batch, ETag), claims via ls-remote      │
│  · sessions  `claude agents --json` + process memory                 │
│  · vault     fs watch, markdown parse, link extraction, FTS          │
│  · skills    ~/.claude/skills, <repo>/.claude/skills, plugins        │
│  · disk      worker thread, du-style walk, cached                    │
│ Actions ──► runner (spawns claude/git/gh) ──► run log ──► events     │
└──────────────────────────────────────────────────────────────────────┘
```

### Why this stack

- **Node + TypeScript** for the daemon and the UI. There's one language, it streams subprocess output well, and the Claude Agent SDK (TS) is available if headless runs ever need more than `claude -p`. Rust was considered because it fits Chris's other projects, but the UI is web either way, and one language halves the surface.
- **Web UI over native.** The Glass look depends on CSS 3D, `backdrop-filter` and fonts, and a browser does that best. A Tauri shell can wrap it later for a dedicated window and tray icon (a stretch milestone).
- **SQLite** as the cache, so a cold start paints the last known state at once while collectors refresh. FTS5 handles Vault search.
- **SSE, not WebSockets.** It's one-way, re-connects on its own, and actions go over plain POST.

### Security

Signal can start agents and delete worktrees, so it is locked down:

- It binds to `127.0.0.1` only and rejects any request whose `Host` or `Origin` isn't `localhost:4317`.
- A per-install random token sits in `~/.signal/token`. The UI receives it once through the launch URL and keeps it in memory. Every POST must carry it.
- Actions are allow-listed commands with structured arguments. No string is ever handed to a shell. Subprocesses are spawned with `execa` and argument arrays.
- **Paired devices (#247).** A phone reaches this machine through `tailscale serve`, which sends it to a second loopback listener, 4318, opened only when this machine's `config.local.json` sets `remoteHosts`. The listener a connection came in on picks the rules, because Serve forwards every client header untouched, `Host` included (measured on Tailscale 1.104.5): a tailnet client sending `Host: 127.0.0.1:4317` arrives with exactly that. On 4318, `Host` must be exactly a configured name, a mutating request must carry `Origin: https://<that name>`, a Funnel request is refused, and every path needs a paired device, the UI's files and all reads included. Only the pairing page is open, and what installing needs (#249): the manifest and three icons, by exact path, since the install flow may fetch them without the cookie and they hold nothing private. The install token isn't accepted there and never leaves the machine. 4317 refuses anything a proxy forwarded. See `apps/signald/src/remote/gate.ts`.
- **Installed on a phone (#249).** The manifest is built per request (`remote/manifest.ts`), so each machine's install is named for it, `Signal msi`. The service worker (`apps/web/public/sw.js`), registered only over https, caches nothing. It answers one thing: a page load that gets no answer, or a 502, 503 or 504 from Tailscale, gets a page built into the worker saying which machine can't be reached and retrying by itself. A 401 passes through, so a revoked phone still gets the pairing page and nothing private sits on the phone.
- **Moving between machines (#248).** Each machine's `peers` in `config.local.json` names the others: a label and a tailnet name, and nothing else, which the validator enforces. It's a list and not discovery from `tailscale status` because it is also an allowlist, and because the tailnet can't say which of its nodes run Signal. The phone's browser asks each machine directly, at `GET /peer` on the remote listener, every 3 seconds while the page is on screen, and gives up on a request after 3. No Signal talks to another, so none needs another's token. The device cookie has no `Domain`, so it goes only to the machine that set it, and because `ts.net` is on the public suffix list, two names on one tailnet are the same site and that `SameSite=Lax` cookie does go along on the cross-origin read. `/peer` is the only path open across origins, it only reads, and only a named peer's exact `https://` origin gets CORS headers. An unpaired asker learns the machine's label and `paired: false`, no more than the pairing page says. A paired one also gets `working` and `waiting`, counted by the Field bar's own `fieldCounts`, moved to `packages/shared` so the two can't disagree. A request the browser can't read is followed by a `no-cors` one, whose answer is opaque but still comes: that's how `awake` (its Signal is off, too old, or doesn't list this machine) differs from `asleep` (nothing answers). A look at `/peer` doesn't move a device's `lastSeenAt`.
- **Each device has its own credential.** Its random token lives in a `Secure; HttpOnly; SameSite=Lax` cookie, and `<home>/devices.json` holds only the hash. Pairing starts from the loopback UI: a QR code for `https://<host>/pair#<code>`, single use, five minutes, held in memory. The code is in the fragment so it isn't in any URL a server sees, and only a POST spends it so a link preview can't. A device can't list, make or revoke devices.
- **Presentations (#318)** are pages written by agents, with scripts from CDNs, served from signald's own origin. Every answer under `/api/presentations/` carries `Content-Security-Policy: sandbox allow-scripts allow-popups …` without `allow-same-origin`, so a page runs with an opaque origin. It can't reach the UI's memory or storage, and anything it asks of signald comes with `Origin: null`, which the Origin check refuses. Names are single path segments, and the real path, after links are followed, must stay inside the folder.
- Destructive actions require a plan hash: the UI can only execute a plan the daemon generated and the user saw.

### Telling the phone (#250)

A phone with Signal closed can't be reached over the tailnet: nothing on Android keeps a connection open for a closed web page. So an alert has to go through something that holds one, and that means something leaves the machine. This section is what, and why that route.

**Web Push, not a relay.**

| | Web Push from Signal's own page | ntfy.sh, hosted | ntfy, self-hosted |
|---|---|---|---|
| Who can read the message | Only the phone. It's encrypted to a key the browser made (RFC 8291) | ntfy.sh: it holds the text in the clear | Whoever runs it, so you |
| What the carrier learns | That this subscription got something, when, and that it's a fixed size | The text, the topic, the tap link | Nothing beyond you, until Android delivery brings FCM back |
| New things to run or install | None. The service worker comes with Signal, the HTTPS with the tailnet | An app, and a topic that works as a shared secret | An app and a server that stays up, when both machines sleep |
| Waking a sleeping phone | FCM, which Android gives priority | FCM, through ntfy.sh | ntfy.sh's FCM relay, or a permanent connection that costs battery |
| Two machines | Separate by construction: each origin has its own subscription, and a tap opens that origin | One topic per machine, by convention | The same |
| Knowing it was dismissed | Yes: the worker tells the machine | No | No |
| Lost phone | Revoke on the machine, and its subscription goes with it | Change the topic everywhere | Change the topic everywhere |

A relay's appeal is not touching Google, but on a stock Pixel it only gets there by running a server that stays up and holding a connection open. Web Push sends Google less than hosted ntfy would send anyone: ciphertext, not text.

**What leaves the machine, in full.** Only after you turn alerts on, on that phone, for that machine. One HTTPS POST per alert to the endpoint the browser was given, which signald checks is a real browser push service (`isPushEndpoint`), so a paired phone can't aim it at anything on the machine or the network:

| What | Holds | Who can read it |
|---|---|---|
| Body | 359 bytes, always the same size. Inside: "2 sessions waiting · 1 PR ready", and a sequence number | Only the phone |
| Endpoint | An opaque id for that phone's browser | Google |
| `TTL`, `Urgency`, `Topic` | `21600`, `high`, `signal-alerts`, the same on every push | Google |
| VAPID token | This machine's public key, an expiry, the push service's origin, and `https://signal.invalid/` as the contact, which names nobody | Google |
| The connection | This machine's public IP, and when | Google, and the network between |

So Google can see that a phone got an alert from a key at a time, how often, and from where. It can't see what about, and it isn't told a machine name, tailnet name, project, issue, PR, session or path. **The machine's name isn't in the push at all**: the service worker reads it from its own origin. Tapping opens that origin over the tailnet, and only there does the phone learn what's waiting. So a tap without Tailscale on fails, and tells nobody anything.

**What's kept.** Per machine, in `<home>`, like its devices: `alerts.json` holds each phone's subscription, its choices and which items it's been told about, and `vapid.json` holds this machine's private key. Neither leaves the machine. Revoking a device deletes its subscription.

**What counts, and when.** `alertItems` in `@signal/shared`, built on the same selectors as the Field's counts, so a phone and Needs you can't disagree:

- **Sessions waiting** is `claude agents` reporting `waiting` (`blocked` on a permission prompt or a question). A session that finished its turn by asking something in plain words reads as `idle` and doesn't count: there's no way to tell it from one that's simply done.
- **PRs ready** is the Review lane's `ready`, once per head commit.
- **Runs failed** is a workflow whose newest finished run on the default branch failed, or an agent or skill run Signal started that nothing later has answered, within a day.
- **Epics stalled** is the Field's `stalls`, once per stall.
- **Quiet by default.** Nothing is sent until a phone turns alerts on, and then only sessions waiting. The rest are per-phone, per-machine choices. What's already true when alerts or a kind are turned on counts as known, so turning something on is never a flood.
- **Bursts group.** A first item waits 15 s for others, and pushes stay 45 s apart, which keeps the worst case under a minute. One notification per machine, replaced by the next, and a newer push replaces an undelivered one at the push service. A session answered inside the hold never buzzes.
- **Nothing repeats.** Every item told is written down per phone, across restarts. Dismissing or opening an alert takes its items out of later counts. Each item's key is one occurrence: a new commit on a PR is new, the same commit going grey and green isn't. A session that stops waiting is forgotten after two minutes, so its next question is news and a collector's hiccup isn't.
- **A machine that's asleep says nothing**, and its agents aren't running either.
- **A stale count stays until it's replaced.** An alert for a session answered at the desk stays on the phone. Clearing it would take a push with nothing to show, which Chrome rations and answers with its own notification. A tap on it says what's true now.

## 6. Data sources

All of these were verified on Chris's machine on 2026-10-28.

| Source | How | Refresh | Notes |
|---|---|---|---|
| Project registry | Scan the roots (`~/dev/*`) for git repos. A project is identified by its `origin` remote's `owner/repo` (`chrischaps/soba`), or by its folder name if it has no remote. `git worktree list --porcelain` groups worktrees under their main repo. The config adds names (`Modular` → **Soba**), hides some repos, and declares links (see *Several machines* below) | On start, when a root or a repo's `.git/worktrees` changes, and every 60 s | 18 repos; 29 Capitol and 3 Soba worktrees today (the count changes hourly). On #4's run: 20 repos (18 shown), 37–38 worktrees |
| Git | `git log --since`, `rev-list --count`, `status --porcelain`, `branch -r --contains` | Watch `.git/HEAD` and `refs`; recount every 10 min | Commit cadence per week feeds sparklines |
| GitHub issues, CI and PRs | `gh api graphql`, one batched query per repo (issues + labels + recent runs + pull requests) | 60 s for active repos, 5 min for quiet ones, each read asked first with two ETag'd REST probes that cost nothing on a 304 (#268) | Uses `gh` keyring auth. **Cost, measured 2026-10-29** on Dashboard, TheCapitol and Soba: 2 points per query before PRs, **3 with them** (`rateLimit { cost }`); 50 open + 30 merged PRs would cost 4. 18 repos polled every minute at most is ≤ 3,240 of the 5,000 hourly points, and quiet repos poll far less. See *Pull requests* below |
| Claims | `git ls-remote origin 'refs/heads/claim/*'`; the claim's age comes from `gh api repos/:r/commits/claim/issue-N` | 30 s for repos with claims | A claim can vanish at any moment. Treat 422 as "released" |
| Sessions | `claude agents --json` → `{pid, cwd, kind, sessionId, name, status}`; memory from the process table | 5 s | Map to a project by `cwd`, and to an issue by `#N` in `name` |
| Transcripts | `~/.claude/projects/<slug>/*.jsonl` | Lazy, on drill-down | Only metadata and the last message, never whole transcripts in the UI |
| Vault, if the config names one | `<vault>/*.md`; frontmatter, title, date from the filename, `[[wiki links]]`, `#N` and `(#N)` mentions | fs watch | About 170 notes are cloud-only (OneDrive `O` attribute) and reading them fails. On #18's run: 852 notes, 0 cloud-only; one PowerShell call reads every file's attributes in about 140 ms without opening any |
| Skills | `~/.claude/skills/*/SKILL.md`, `<repo>/.claude/skills/*/SKILL.md`, enabled plugins from `~/.claude/plugins/installed_plugins.json` | On start and on fs change | The `dashboard:` frontmatter block (§8) turns a skill into a button |
| Disk | Worker walks the configured roots and caches sizes for 1 h | On demand from Sweep | See §9 |

### A command that never returns (#331)

A collector waits for its last read before the next, so one `gh`, `git` or `claude` that hangs would stop its source for good. `run()` gives every command a limit by its kind (`limits.ts`): 60 s for one that only reads, 10 minutes for one that may change something (a fetch, a push, a commit, `claude --bg`, a script file), an hour for Sweep's inventory and four for its executor. A skill run has none. A program the table doesn't know gets 60 s; a git subcommand it doesn't know gets 10 minutes.

- **At the limit** the command and everything it started are ended, by the same process tree a skill run's end uses (#305), so claude's background service is left alone. A command that opens a window (`wt.exe`, `start`) isn't ended, only no longer waited for.
- **The source says so**, even when its other repos read well: `git ls-remote timed out after 60 s`, with the repo when it was one of several. What was on screen stays, and the next poll asks again. A scan with folders git never answered for removes no project or worktree.
- **When everything hangs**, a pass stops once a whole batch has, rather than wait out a limit for each repo.
- git runs with `GIT_TERMINAL_PROMPT=0`, so a missing credential fails at once.
- signald serves before the collectors' first pass, so the UI opens on the last known state whatever they run into. The launch queue still waits for that pass (#132).

### Pull requests (#77)

- **Which:** the 30 most recently updated open PRs, and the 20 most recently updated merged ones, cut to those merged since local midnight. A PR closed without merging, or merged before today, leaves the list. One that falls off a full page of 30 open isn't dropped.
- **Per PR:** number, title, url, head branch and head SHA, base, draft, `mergeable` and `mergeStateStatus`, the head commit's `statusCheckRollup` state, additions/deletions/changed files, comment count, `updatedAt`, `mergedAt`, and the issues it closes. `reviewDecision` isn't fetched: every PR is opened by the same GitHub user who reviews it, so it is always empty.
- **Its issue:** the first issue in the same repo that `closingIssuesReferences` names, else the `issue-<n>` in its branch name (`issue-582`, `claude/issue-77-6d7c41`).
- **Its session:** worked out when asked, not stored (`pullSession` in `@signal/shared`): a session in the PR's project with the issue's `#N` in its name, else one running in a worktree on the PR's branch.
- **Its presentation:** the first presentation link in its body (a page saved to OneDrive, or an older claude.ai Artifact), read by `findPresentations` (`packages/shared/src/presentations.ts`, Issue focus's parser), which skips a link on a line about another issue.
- **Stream:** `pr.opened` (a PR first seen, opened today), `pr.checks` (its checks settled: pending before, or a new head commit), `pr.merged`. Other changes are `pr.updated`, which the Stream leaves out, and `pr.removed`.
- **Checked against `gh pr list`** on 2026-10-29 at 08:58 CDT (`pnpm --filter @signal/signald github chrischaps/dashboard chrischaps/thecapitol`): Dashboard open #76 and merged today #75, TheCapitol open #593–595 and merged today #588, #589, #591, #592. Both matched.

### Presentations (#318)

Where the config names a `presentations` folder, every task ends with a page that shows its change. It is saved to `<presentations>/<project>/<date> - <title>.html` (Chris's is `~/OneDrive/Documents/Presentations`) and its path is put in the PR body or the issue's closing comment. Until 2026-11-20 these pages were claude.ai Artifacts. On that day the account reached its limit of 1,000 artifacts, and a fixed limit can't hold one page per ticket for the long run. OneDrive keeps every page and syncs it to each machine.

- **Found** by `findPresentations` (`packages/shared/src/presentations.ts`), in issue comments, PR bodies, PR comments and Vault notes. A path is recognised however it is written (`~/…`, `C:\Users\<u>\…`, `/c/Users/<u>/…`, `file:///…`) and becomes one URL, `/api/presentations/<project>/<file>`, so the same file is listed once. Its label is the link text, otherwise the file's own title, never the sentence around it. Older claude.ai links are still found as they always were.
- **Served** by signald from the registry config's `presentations` folder (none by default; it must be called `Presentations`, which is how a path to one is recognised). Each opens in its own tab from a plain link, which can't carry the token, so this GET needs none, the same as the UI's own files. Host, Origin and a phone's device are still checked. See Security for the sandbox. A file missing on this machine gets a page saying OneDrive may not have synced it yet.

### Several machines

Signal runs on the laptop and on the desktop. They find slightly different repos, sometimes cloned under different folder names. The configuration is therefore split into two layers:

| File | Where | Holds |
|---|---|---|
| `signal.config.json` (shared, optional) | `~/.signal/`. `--config <path>` or `SIGNAL_CONFIG` overrides the location, say with a synced file that several machines read | Facts about projects: names, Vault title prefixes, hidden repos, shared-code links |
| `config.local.json` (per machine) | `~/.signal/` (`$SIGNAL_HOME`), written on first run with the usual folders that hold repos | Facts about this machine: `roots`, the `vault` and `presentations` folders, its tailnet names (`remoteHosts`, #247) and the machines to switch to (`peers`, #248) |

- Either file may set any field. The local file wins field by field. `projects` merges per project and per field, so one machine can rename a project without restating the rest.
- Both files are validated, and every error is reported with its JSON path. An invalid file is skipped as a whole, and its fields fall back to the other layer or the built-in default. At startup the daemon logs which file each field came from. [CONFIG.md](CONFIG.md) lists every setting.
- **The shared file used to be in this repo's root,** where every clone would have taken on one person's projects. On its next start, a Signal that has run before copies it into its home, once (`adoptSharedConfig`). A fresh clone never does.
- **The first run** (`FirstRun`, `apps/web/src/actions/setup/`) shows a form in place of an empty Field: the folders to scan, guessed from where people usually keep repos, the two optional folders, and whether `git`, `gh` and `claude` answer. `POST /api/setup` checks each folder exists and writes only those fields to `config.local.json`. **Set up Signal** in the command bar opens the same form later. A paired phone can read it but not change it.
- **What finished work leaves behind follows those folders** (`Trail`): launch prompts, the last line of a ticket's Done when, the launch form's toggle and the setup form's own words all name the Vault note, the presentation, both or neither.
- Projects, hidden repos and links are keyed by the project id (`chrischaps/soba`). A folder name or display name is accepted too, so the file stays easy to write. Because the id comes from the remote, the same repo has the same id on both machines whatever its folder is called. Two clones on one machine are one project, holding both clones' worktrees.

### How Vault notes link to issues and projects

- **Direct link:** the note's title has `(#N)`, or its body mentions `#N`, and the note belongs to the project's repo. A note belongs to a project when its title prefix matches the project's aliases (e.g. "The Capitol -", "Capitol ", "Soba "). This is a strong link.
- **Keyword link:** an FTS match between distinctive terms in the issue title and the note body ("faucet" for #557). This is weak, and it is always labelled as a keyword link in the UI.
- **Cloud-only notes** are listed by title, so filename matching still works, and marked ░. The indexer reads them only if the user turns on "hydrate Vault", because reading one forces OneDrive to download it.

## 7. Data model (SQLite)

```
project(id, name, path, remote, aliases[], hidden, links[])    -- id: owner/repo of origin, else the folder
worktree(path, project_id, branch, issue_n?, dirty_count, unmerged_count, on_default, size_bytes?, mtime)
issue(project_id, n, title, state, labels[], updated_at, claimed_by?, claim_age?)
session(session_id, pid, project_id?, cwd, kind, name, status, issue_n?, rss_bytes, started_at, seen_at)
note(path, title, date, project_id?, cloud_only, mtime)          + note_fts(title, body)
note_link(note_path, kind: direct|keyword|wiki, target: issue|note|project, ref)
skill(id, name, scope: global|repo|plugin, project_id?, path, description, dashboard_json?)
run(id, kind: agent|skill|action, args_json, status, started_at, ended_at, session_id?, result_json?)
pull_request(project_id, n, title, url, state: open|merged, is_draft, head_ref, head_sha, base_ref,
             mergeable, merge_state, checks?, additions, deletions, changed_files, comments,
             closes[], issue_n?, presentation?, created_at, updated_at, merged_at?)
event(id, at, kind, project_id?, ref, summary)                   -- feeds the Stream
```

## 8. Actions and skills

### Launching agents

`claude --bg` starts a background session that `claude agents`, `attach`, `logs`, `stop` and `rm` can all manage. That makes it the natural launcher:

```
claude --bg -n "#557 Grass caps the faucet" --model opus \
       [--worktree issue-557] --permission-mode <mode> "/next-issue 557 <brief>"
```

- Launch form: issue(s), skill, brief, model, where, one session per issue, and "write a Vault note and presentation" (added to the brief; as much of it as the config has folders for).
- **Where**, as the spike (#21, [`docs/spikes/claude-bg.md`](spikes/claude-bg.md)) found it:
  - **Worktree:** `--worktree <name>` creates `<repo>/.claude/worktrees/<name>` on branch `worktree-<name>`. Works.
  - **This checkout:** no `--worktree`, cwd = the project. Works. `rm` never touches a checkout the session didn't create.
  - **Laptop (SSH):** `ssh laptop claude --bg …` with the same arguments. *Not yet*: needs sshd, `claude` signed in, and each checkout trusted on the laptop.
  - **Cloud:** `claude --cloud "<prompt>"` needs a TTY (a Windows Terminal tab), prints no JSON, and isn't listed by `claude agents`. Follow-ups via `claude -p … --cloud <id> --output-format json` return `{ok, session_id, url}`. *Works with caveats.* It can push branches only once the Claude GitHub App is on the repo.
- Signal reads the new session's id from stdout (`backgrounded · <8-hex id> · <name>`). `--session-id` is ignored with `--bg`. The session is listed in `claude agents --json` within about 0.7 s.
- **Attach** opens a terminal running `claude attach <id>` (`terminal.ts`): Windows Terminal, Terminal on macOS, or the first common one Linux has. Closing the tab leaves the session running. **Stop** and **Remove** call `claude stop` and `claude rm`: `rm` deletes a clean worktree and its branch, and exits 1 ("kept") when the worktree has uncommitted changes or unpushed commits.
- **Open in desktop:** `--bg` sessions don't appear in the desktop app's sidebar. `claude stop <id>`, then open `claude://resume?session=<uuid>` hands the same conversation, with its name, to the app.
- The `#N` in the session name links the session to the issue in the UI. That is the same convention Chris's sessions already follow.

### The agent budget (#132)

`"agentBudget": 5` in `config.local.json` caps how many agent sessions may be live on this machine at once. Launches past it wait as `queued` runs and start by themselves when a slot frees. Unset or `null` means no limit, exactly as before. It is read per launch, so an edit takes without a restart. A value that isn't a whole number of 1 or more is reported with its path (`agentBudget must be …`), and the file is skipped whole, as any invalid config file is.

- **What holds a slot.** A session `claude agents` lists as `working` or `waiting` (on a permission, on Chris), whoever started it. `idle`, `done` and `failed` free it. So does a launch Signal has spawned (or is spawning) whose session isn't listed yet: `link()` can take 10 s to find a new session, and without this two launches in that gap could both take the last slot. A launch that never links stops counting after two minutes, so a lost link can't hold a slot for ever.
- **What waits.** Every launch that spawns on this machine (a worktree or the checkout), from the launch form and from PR focus's review fixer (`launchPlanned`) alike. Cloud and laptop sessions run elsewhere, so they neither count nor wait. A new launch never jumps the queue: while anything is queued, new launches queue behind it.
- **The queue is the `run` table.** A queued run is `status: queued` with `result.queued = { at, name, cwd, worktree }`, and its `args` are the full `--bg` argv, so it can start with no request in memory. A launch answer's outcome says `queued: { position }` ("queued, 2nd"). Nothing has been spawned for it, and it has no session.
- **Draining.** The launch route drains the queue in its order (oldest first, unless it was reordered) until the budget is full again, whenever a session changes or ends, or a local launch finishes (a refusal gives its slot back). Each run leaves the queue before its first await, so two drains can't start it twice. On starting, `startedAt` moves to the real start and `result.queuedAt` keeps when it joined. After a restart the queue is still in the table, and it drains once every collector has made its first pass (`RouteDeps.ready`). That way it counts what is live now, not what was live when signald went down.
- **What Signal can't do.** It counts sessions Chris starts in a terminal or the desktop app, but it can't hold them back. A budget of 3 with three such sessions open queues every Signal launch until one of them goes idle. Skill runs (`claude -p`, #26) aren't sessions and don't count.
- **Seeing it (#133).** What holds a slot and the queue's order live in `@signal/shared` (`slotsUsed`, `queueOf`, `slotsOf`), so the views count exactly what signald does. With a budget set, the Field's Working pane says `3 / 5 slots` and lists queued launches under the working sessions, next first, each with its place and how long it has waited. The launch form says `3 of 5 slots used` beside Launch (and which of these launches will queue), then shows each queued outcome as `queued, 2nd of 3` until it starts. The Board shows a project's queued launches as dashed cards at the foot of Working; PR focus says a review fixer is `waiting for a slot`. With no budget, nothing anywhere says "slots".
- **Changing it.** The Working pane's `budget n` chip edits the number in place: `POST /api/launch/budget` writes only `agentBudget` to `config.local.json` (read, change, validate with the startup validator, write through a temporary file and a rename), then drains, so a bigger budget starts what fits at once. A local file that doesn't parse or validate is left alone and the error said.
- **Cancelling.** A queued launch's × (Working pane, launch form) is `POST /api/launch/queue/:id/cancel`: the run ends `stopped` with `result.cancelled`, nothing spawned. Once a drain has taken a run it is starting, and the cancel is refused (409); stop its session instead.
- **Reordering.** `POST /api/launch/queue/:id/move` with `{ position }` (1 for next) moves a queued launch, with no relaunch, so it keeps its settings (#150). The queue's `at` keys are dealt out again in the new order, so they stay strictly increasing and never tie, and only the runs between the old place and the new are rewritten; a moved run keeps when it joined in `queued.joined`. The order lives in the `run` table, so it survives a restart. Like a cancel, it is synchronous, and refused (409) once a drain has taken the run.
- **Rearranging on screen (#151).** Each queued row on the Board and in the launch form has `⤒` (run next), `↑` and `↓` beside its cancel. Each acts on the run's id, never the row's index, and focus follows the run to its new place. A move is drawn at once in every view (`useQueueMoves`, applied by `withMoves` inside `useSlots`) and settles from the event stream. A refusal puts the row back and is kept for a few seconds, so the launch form still says `It already started, so it can't move` after the row has left the queue. The Field's Working pane shows the new order with no code of its own.

### Runs a restart leaves live (#327)

A run ends because something in signald was waiting on it, or because an event said its session ended. A restart loses the first and can miss the second, so signald makes both up. One machine had 21 agent runs from October still `running` in late December.

- **Agent runs** are matched to `claude agents --json --all` (`actions/reconcile.ts`), once the collectors have made their first pass (`RouteDeps.ready`) and each minute after. It asks only when a run on this machine is `running` with a session the collector doesn't list, or was cut off while starting. A session listed with a process is left alone (and linked, if its run had no session id). One that finished or isn't listed ends its run `done`, with `result.missedEnd = { at, session: 'finished' | 'gone' }`. `endedAt` is when signald noticed, since the real end isn't known.
- **A launch cut off while starting** is `queued` with no place in the queue. It is linked to the session it started: the first with its `-n` name to start after it, in no other worktree and held by no other run. (A finished `--worktree` session is listed under the checkout, so its folder can rule it out but not in.) With no such session it ends `failed`, which pauses what's behind it in an epic and offers Relaunch. Only runs found starting at startup count; signald's own launches are left to the code awaiting them.
- **Slow to end.** Nothing ends within `LINK_GRACE_MS` (two minutes) of its start or resume, and a run ends only when the collector and this read both miss its session. A read that fails, or isn't a list, ends nothing and is made again a minute later. Paused, blocked and queued runs, and cloud and laptop ones, are never touched.
- **Skill runs** end `failed` at startup with their process trees (#113, #305).
- **Action runs** (`actions/interrupted.ts`) end `failed` at startup, before anything new can start. A merge, a claim or a session verb says it may have gone through. A filing keeps how far it got, so its panel offers File the rest. A sweep's executor is its own process and may outlive signald: if it wrote its report, the run ends `done` with it, Vault note included; if not, the error says the executor may have carried on.

### Pausing a session (#153)

A pause frees a working session's slot for the queue and brings the same session back later. It is built on what #152 measured (`docs/spikes/claude-pause.md`): `claude stop <id>`, then `claude --bg --resume <uuid> "<prompt>"`, wakes the same id, name, worktree and conversation, in the background.

- **The run is the memory.** Once stopped, `claude agents` can't tell a paused session from a finished one, so the run is marked first: `status: paused` with `result.pause = { sessionId, worktree, name, at }`, then `claude stop`. A refused stop puts the run back to `running`. A paused run is live (`isRunLive`, `Store.liveRuns`), so a restart keeps it. It holds no slot (`slotsUsed` skips it, and skips its session row, which can still read `working` for a poll after the stop). `finishEndedRuns` finishes only `running` runs, so the stop's `session.ended` leaves it paused. A session started in a terminal gets a run of its own when paused (`result.adopted`), so the queue can bring it back.
- **Only between turns.** `POST /api/sessions/:id/pause` pauses an `idle` or `waiting` session at once. A `working` one is marked `result.pausing`, and the launch route's next tick (`Launcher.settle`, on every sessions event) pauses it when the collector sees it idle or waiting. `{ now: true }` stops it mid-work: the spike found that kills the running command, and a shell started in the background keeps running with no session. The Sessions row's `Pause…` asks which, and a pending pause reads `pausing · call off`.
- **Resuming.** `POST /api/launch/paused/:id/resume` with `{ when }`: `next` or `last` puts the run in the queue, at the front or the back, with `queued.resume` set. The drain then resumes it, in its stored worktree, rather than launching `args` afresh. `now` resumes it at once, even past a full budget, since it's Chris's call. A resume first stops the session if a promptless wake left it running. It checks that the id `backgrounded · <id>` names is the paused one. A copy is stopped at once, and the run goes back to `paused` with `pause.error`. A just-resumed run ignores a `session.ended` for 30 s (`RESUME_GRACE_MS`), the stop catching up with the collector, and `settle` ends it after that if the session never came back. Cancelling a queued resume returns it to `paused`; cancelling a paused run forgets it (`stopped`), and the session stays stopped.
- **Seeing it.** A paused session is drawn from its run, in ice with a double edge (`‖`), distinct from queued (dashed amber) and from an epic run held behind a failure (alarm). It appears on the Field's Working pane under the queue, with `resume next`, `resume last`, `now` and a forget (×). On the Board it is a card at the foot of Working, and its claim reads `‖ paused here, claim kept`. In the launch form it is `‖ paused`. A queued resume reads `↻ resumes` in the queue.
- **What it doesn't do.** A paused session's worktree and `claim/issue-<n>` stay held, and a claim paused longer than 24 hours needs renewing. Sweep retires only work on closed issues, so a paused session on an open issue is kept. Background shells survive the stop (spike §3), so a pause can't promise the machine is quiet.

### Running an epic (#165)

`POST /api/launch/epic` with `{ projectId, epic, model, mode, brief, present }` runs an epic's sub-issues in order of what they depend on (`epicGraph`, #164), each in its own new worktree. Signal never merges. Only a merge Chris made releases anything.

- **Ready and blocked.** A sub-issue with no open blocker launches, or queues behind the budget, as any launch does. The rest are runs with `status: blocked` and `result = { epic, blockedBy: [n…], elsewhere?, name, cwd, worktree }`. Their `args` are the full `--bg` argv, as a queued run's are. A blocked run is live (`isRunLive`) but holds no slot (`slotsUsed` skips it), and it isn't in the queue. Open sub-issues that already have a live run are left to it (`alreadyRunning`). A cycle, an epic whose sub-issues haven't been read, or an epic already running is refused (409).
- **Released by a merge.** When a `pr.merged` closes a blocker (`pr.closes`), the launch route re-reads that epic's blocked runs against the graph, counting those issues closed before their own update lands. A run with no open blocker left moves to `queued`, behind whatever is already queued, and the same tick's drain starts it within the budget. The runs are re-read on every `issue.updated` too, and once after a restart when the collectors are ready (`RouteDeps.ready`), so a missed merge event can't leave a run blocked for ever. A sub-issue that closed before its run started ends `stopped` with `result.skipped`. A blocker in another repo counts as open until it's seen closed. Every run of the epic keeps `result.epic` through the queue and its start.
- **Cut from the merge (#163).** `claude --worktree` branches from the checkout's `origin/<default>` as it last fetched, and nothing local fetches on its own. So before any run of an epic starts in a worktree, signald runs `git fetch` in the project's checkout; runs that start together share one fetch, since two in one checkout fight over its lock. Without it, close-out found B and C cut from the commit before A's merge, the one they were released for, and the close-out cut from before theirs.
- **The close-out.** One more blocked run waits on every open sub-issue in the run. When the last one closes, it joins the queue and starts `/close-epic <n>`, which checks the epic's own Done-when before it closes. The skill lives in Signal's own repo, so a project without a close-epic skill of its own (or one installed for every project, `closeOutSkill`) gets the same ask in words (`closeOutBrief`): there `/close-epic` is an unknown command, and the session would do nothing. The launch form names it either way: `/close-epic 12`, or `a close-out of #12`.
- **Sub-issues linked mid-run (#291).** The close-out records the run's members (`result.members`: the sub-issues open at launch) and how it was launched (`result.launch`), and waits on members alone. A sub-issue linked to the epic after the launch is shown in the epic's Issue focus as *not in this run*, with a count, and the close-out doesn't wait on it. One press, Add N new sub-issues to this run (`POST /api/launch/epic/extend`), gives each a run, blocked or started by its Depends on as at launch, with the launch's settings, and makes it a member. It is a press and not automatic because a run's own sessions file follow-ups: flint#260's 20 sub-issues filed 80, and automatic runs would have kept an epic open indefinitely. Each session is also told to file follow-ups as plain issues that name the epic, not as sub-issues of it. Once the close-out has started, the run takes nothing new. A close-out stored before #291 has no members, so they are read from the epic's runs.
- **Failure pauses a branch.** When a sub-issue's run fails or is stopped, the blocked runs behind it, and the close-out, get `result.paused = { by, status, at }` and stay blocked. Siblings not behind it carry on. A paused run still starts by itself if its blockers close after all, for example once Chris has fixed and merged the failed ticket by hand.
- **A merge off the default branch pauses a branch too (#199).** GitHub closes an issue only when its PR merges into the default branch, and links no issue to a PR on any other base (`closes: []`). So the merged sub-issue stays open, and what's behind it would otherwise wait with no sign. Each PR carries its repo's default branch (`defaultRef`, from the same poll). `release()` ties a merged PR off that branch to the epic's open sub-issue: by the run whose `--worktree w` made its branch `worktree-w`, then by what it closes, an `issue-<n>` branch, or a title ending `(#n)`. It then pauses the runs behind that sub-issue with `paused = { by, status: 'merged', pr, base, defaultRef, at }`. It releases nothing, because the dependants would start from a default branch that doesn't have the work yet. Such a merge's `closes` aren't counted closed either. The stall reads `#15 merged into feature/glow-up, not master` and stands while the sub-issue is open, even if its session is still alive. Its **Close #n** (`POST /api/launch/epic/close-merged`, `{ projectId, n }`) is a `gh issue close` with a comment linking the PR, and it works only on an `n` that such a stall names. signald then marks the issue closed in the store, and the next tick releases what it held.
- **Cancelling.** A blocked run's × is the queue's cancel (`/api/launch/queue/:id/cancel`). `POST /api/launch/epic/cancel` with `{ projectId, epic }` ends every blocked and queued run of the epic `stopped`. Sessions that already started carry on; stop them as any session.
- **On screen (#167).** `apps/web/src/routes/field/epicRuns.ts` reads the runs for every view. On the Board, blocked runs are dashed cards at the foot of Working, under the queue: `waiting on #n`, or `paused · #n failed` with an alarm edge. The Working pane lists them apart from the queue, with the queue's ×; the slot line doesn't count them. A pause counts as standing while the failed sub-issue is open and has no live run, so relaunching or closing it answers the pause. Each standing failure is one item in Needs you and the Board's Decide lane (`#4 failed · holds #2, #5 and the close-out`), and it counts in the Field bar and the project's `need you`. The epic's Issue focus shows the run while any of it is live: each sub-issue's step (closed, finished with a PR to merge, running, queued, blocked, paused, failed, stopped), and the close-out last.

### Skills as buttons

Any `SKILL.md` can opt in to being a dashboard button with a frontmatter block:

```yaml
dashboard:
  label: Sweep
  scope: global            # global | project | issue
  icon: broom
  inputs: []               # optional typed inputs, rendered as a form
  result: json             # the skill prints one JSON object matching its schema
  schema: ./result.schema.json
  resultFile: true         # optional: the skill writes the JSON to a file Signal names (#120)
```

Signal runs a skill with `claude -p "/<skill> <args>" --output-format json --json-schema <schema>` (or `--bg` for long ones). It stores the result in `run.result_json` and renders it with a panel registered for that skill. Skills without a `dashboard:` block still appear in the dock and the command bar. They run as plain sessions.

**A large result comes from a file** (#120). Claude reading a result back costs output tokens by the byte: Sweep's 190 KB plan took 10 minutes to say, after an inventory that took under one. A skill with `resultFile: true` gets `result-file=<path>` at the end of its prompt line instead of `--json-schema`, writes its JSON there, and answers in a sentence. The path is one signald chose, `<home>/runs/<random>/result.json`, made before claude starts. When claude exits, signald reads that one path (refusing a link out of the folder, a file over 16 MB, or one that isn't JSON), checks it against the schema as for any other answer, stores it in `run.result` and removes the folder. Nothing the skill says can point it at another file. A denied tool call still fails the run first (#90), and a missing or invalid file fails it with what claude said.

**A skill that uses tools declares them** (#90). Nobody can approve a prompt under `-p`, so a tool call that isn't already allowed is denied, and the model answers anyway: Sweep printed an empty plan that read as "all clear". The grant goes in the skill's own `allowed-tools`, which `claude -p` honours for a slash command (checked on 2.1.312). Keep it to the skill's own scripts, by path, never `Bash(*)`:

```yaml
allowed-tools:
  - Bash(powershell -NoProfile -ExecutionPolicy Bypass -File *\.claude\skills\sweep\scripts\inventory.ps1*)
  - Bash(powershell -NoProfile -ExecutionPolicy Bypass -File */.claude/skills/sweep/scripts/inventory.ps1*)
```

Use `Bash(...)` rules for a script: the PowerShell tool refuses a nested `powershell -File` whatever the rule says. Signal passes no `--allowedTools` and no permission mode of its own. When the envelope still lists `permission_denials`, the run ends `failed` with a `SkillRunDenied` (`{ error, denials, said }`), and the panel lists each denied call, whatever the skill answered.

**Inputs.** Each `inputs` entry is `{ name, label, type, required, default }`, `type` being `string`, `number`, `boolean`, `issue`, `choice` (with `options`), and, for paragraphs and pictures (#104):

```yaml
inputs:
  - { name: request, label: Request, type: text, required: true, maxLength: 8000 } # default 20000, at most 100000
  - { name: shots, label: Screenshots, type: images, max: 4, maxBytes: 5242880 } # defaults 4 and 5 MB
```

- `text` is a textarea that grows. A short one-line value goes on the prompt JSON-quoted, like a string. Anything over 300 characters or with a line break is written, exactly as typed, to `~/.signal/uploads/<sha256>.txt` and passed as `request=@<path>`: the skill Reads it. The prompt line never carries a newline.
- `images` takes paste (Ctrl V a screenshot), drop or a file picker, with thumbnails and a remove button. Each picture goes first to `POST /api/uploads` (multipart, token and origin checked like every POST, the body capped at 5 MB plus framing). signald judges it by its magic bytes and header, never its name, so a `.png` with HTML inside is a 415. It is stored as `~/.signal/uploads/<sha256>.<ext>`, a name signald chose, and the answer is `{ id, path, type, bytes, width, height }`. The run sends only ids. The skill gets `shots=["C:/…/<sha256>.png", …]`, absolute paths, and `--add-dir ~/.signal/uploads` so it may Read there. It still needs `Read` in its `allowed-tools`.
- Uploads and text files that no run has named for 7 days are pruned when signald starts. `.claude/skills/read-back` is the test skill: it quotes the paragraphs back and says what each picture shows.

### Decision memos (#68)

Issue focus on an open `needs-decision` issue offers **Draft a decision memo…**, and so does the command bar ("Draft a decision memo for #557"). Both open the launch form with the issue and the `decision-memo` skill picked (`skills/decision-memo`, found the way request-work is: the project's copy, then the global one). Until the skill is installed the button stays inert, and under it Issue focus offers to install Signal's copy in one click (#156).

### Skills Signal carries (#156)

Request Work, Sweep and the decision memo each run a skill that lives in this repo's `skills/`, and every project but Signal runs the copy in `~/.claude/skills`. On a fresh machine none is there. Each feature says so where it would otherwise find nothing, with one button that installs Signal's copy: the Request Work pane, the Field's Skills pane (Sweep), and Issue focus under **Draft a decision memo…**. The skills dock then lists the new skill, since the collector watches `~/.claude/skills`.

- `GET /api/skills/carried` (token required) answers for each skill on the list: `installable` (Signal has a copy and none is installed), `installed` (`none`, `current`, `behind`, `unknown`) and the files in `behind`.
- `POST /api/skills/carried/:name/install` copies `skills/<name>` without its `eval/`, never over an existing copy (409). `{ "update": true }` replaces a copy that is `behind`, after moving it to `~/.claude/skill-backups/<name>-<time>`. A checkout older than the installed copy also reads `behind`, which is why the update is offered and never made on its own, and why the old copy is kept.
- **A copy that is behind is said before it runs (#316).** On 2026-11-19 a Sweep stopped at the 20-minute limit because the installed copy was 11 days old, and the note showed only beside a finished plan. Three places say it now:
  - **The run overlay** (`SkillRunSlot.tsx`) shows the note and the update on a run that failed, and before one starts. A skill with nothing to fill in runs on the click, so with a copy that is behind it waits for a press: update, or run that copy anyway. The press that updates doesn't start the run.
  - **Cleanup on close** compares the copy with the checkout before each pass and publishes `skill.behind`, one Stream line naming the files. What it last said is in `~/.signal/sweep/skill-behind.txt`, so only a list that changed is said again, across restarts too. The pass still runs.
  - **`inventory.ps1` and `execute.ps1` are strict** (`[CmdletBinding()]`). A flag the copy doesn't know is an error, which signald reads as an old copy, where a plain `param()` dropped it and did the work it was told to skip. Copies from before #316 aren't strict, so the comparison comes first.
- **Only names on a fixed list** (`CARRIED_SKILLS` in `packages/shared/src/carried-skills.ts`: `request-work`, `sweep`, `decision-memo`). `:name` must match one exactly, and both folders are built from the match, so nothing the request says reaches a path. Anything else is a 400, and nothing is copied. `skills/setup-claims` is not on the list: `install.sh` vendors it into each repo, not into `~/.claude/skills`.
- **Where Signal has no copy to give** (a build without `skills/`), the note shows the command to run in a checkout instead, `cp -r skills/<name> ~/.claude/skills/<name>`, with a copy button. There is no `signal://` link: on a machine where Signal isn't running there's nothing to answer one, and the command does the same job.

### A repo's claims kit (#216, #225)

`skills/setup-claims/install.sh` vendors the claims kit into each repo, and a later fix to the kit reaches a repo only when the install runs there again. Nothing said when it hadn't: #176's release-claim workflow sat unused in Flint for a day while its Board filled with stale claims. So the Board's claimed lane says when the repo's copy lacks a piece of the kit, names each one, and shows the one command that brings it in.

- `GET /api/claims-kit?projectId=<owner/repo>` (token required) answers `kit`: `current`, `behind`, `missing-workflow` (only the workflow is missing), `none` (no `scripts/issue.sh`: Soba's `tools/claim.py`, or no claims) or `unknown` (this Signal has no kit to compare with). It also gives `from`, the `gaps` and the `command`.
- **Presence, not bytes.** Each command the kit's `issue.sh` dispatches (`list`, `claim`, …, `reap`, `merged`) must have a case in the repo's, and `scripts/issue-guard.sh` and `.github/workflows/release-claim.yml` must exist. A repo's own edits never read as behind.
- **Read from origin's default branch** (`origin/HEAD` as last fetched) when that has `scripts/issue.sh`: it is what fresh worktrees start from, and GitHub runs the workflow only from there. Flint's main checkout was 145 commits behind the push that vendored its kit, so its working tree had no kit at all. Without the kit on origin, the working tree is read: a repo with no origin, or an install not merged yet.
- **The install is a confirmed action, and its change is a PR (#225).** #216 had Signal never run the install, because it changes another repo's files, and offered only `bash "<Signal>/skills/setup-claims/install.sh" "<repo>"` to copy (with PowerShell and cmd lines since #224). But the shell turned out to be the obstacle, not the review, so the note now leads with **Install…**. Its confirm lists the three steps, and the command folds away beneath it under "or run it yourself". What makes it safe to run is the same thing that made it Chris's in the first place: he still reads and merges the change.
  - `POST /api/claims-kit/install { projectId }` (token required). The body names a registered project and nothing else, and any other key is a 400, so no path ever comes from the request. The repo's path comes from the registry, and `install.sh` from signald's own checkout (`carried.source`). It refuses with 404 a project it doesn't know, and with 409 one with no origin, a kit that isn't `behind`/`missing-workflow` (`none` included: installing a first kit is a choice, not an update), an install already running, or an install PR still open.
  - It runs `git fetch origin`, then `git worktree add -b claims-kit/<UTC time> <SIGNAL_HOME>/claims-kit/<repo>-<time> origin/<default>` (LFS smudge skipped), then `install.sh <worktree>` with **no options**, so each repo's `scripts/issue.conf` (base, land mode, verify) is kept. On Windows that goes through Git Bash's `bash.exe` by full path, never WSL's. Then `git add -A`, a commit whose subject names the gaps ("Bring the claims kit up to Signal's: scripts/issue.sh gains reap, merged; adds .github/workflows/release-claim.yml"), a push of that branch, and `gh pr create` to the default branch. The worktree and its local branch are removed whatever happens. Chris's checkout keeps its files, its branch and its uncommitted work. Signal never pushes to the default branch and never merges.
  - The install is recorded as an `action` run. While a PR from a `claims-kit/` branch is open, the status carries it as `pending`, and the note links it instead of offering a second install.
- **A merge shows after a fetch.** signald doesn't fetch repos on its own, so `GET …&fetch=1` runs `git fetch origin` first, and sets `origin/HEAD` if the checkout never had it. "check again" asks for that, and so does the note when Signal's PR poll sees the install's PR merge. Both move remote-tracking refs only.

- **Where a memo goes: a comment on the issue.** Chris chose this over a Vault note. Every machine and agent sees it there, beside the discussion it settles. The comment's first line is `<!-- signal:decision-memo -->`. `skills/decision-memo/scripts/post.mjs` adds it and checks the four sections (The question, Options, What we already know, Recommendation) before it posts, so the agent never types the marker.
- **What the agent reads.** `scripts/context.mjs <N>` gives the issue and every comment, the issues it names, and the Vault notes that name it, by the same direct rule as #19's threads. The skill writes nothing else: no code, no labels, no claim.
- **Where it shows.** signald already reads an issue's last 50 comments for Issue focus. `IssueDetail.memo` is the newest marked one (`findMemo`), and Issue focus draws it above the body. The Board's Decide cards ask for their issue's detail too, the same cached call, and add "✎ memo drafted" when a memo exists. That card links to `#memo`.
- `--fake` serves Issue focus for the demo project (`demo/workshop`), whose issue #1 is a decision with a memo, so the whole path can be previewed without GitHub.

## 9. Sweep: the first one-off skill

**Sweep** finds stale work and what it costs, shows it, and cleans up only what is provably safe. It is a real skill (`skills/sweep/SKILL.md`), so it also works from any Claude session. Signal adds the visual panel.

### What it inventories (measured 2026-10-28)

| Kind | Found | Cost | Safe to remove when |
|---|---|---|---|
| Idle Claude sessions on closed issues | 10 of 17 sessions | **2.6 GB RAM** of the 4.8 GB all sessions hold | Session idle, its `#N` issue closed, no uncommitted work in its cwd |
| Capitol worktrees, issue closed, clean, 0 unmerged | 23 of 29 | **115.6 GB** (each worktree carries its own cargo `target/`, up to 23.8 GB) | Clean, 0 unmerged commits, `HEAD` on `origin/master`, no live claim or session |
| Capitol worktrees, issue closed, uncommitted changes | 2 (`-216`, `-219`) | 0.4 GB | **Never automatically.** Shown with a diff summary; the user decides |
| Soba worktrees, issue closed | 2 (`-325` has 1 unmerged commit, `-366` is dirty) | 6.6 GB | Held for review because of the work in them |
| Standalone cargo targets `~/dev/target-*` | 15 dirs, 8–13 days old | **98.8 GB** | Always rebuildable; shown as a cache, with the rebuild cost noted |
| Kept | Capitol `-302`, `-410`, `-479`, `-566` (open issues, claims), `Modular-nightly` | 41.9 GB | Never offered |
| Main-repo `target/` dirs, nested ones such as `engine/target` included | TheCapitol 23.6 GB, Modular 29.0 GB, Flint 17.2 GB | 69.9 GB | Nobody in the checkout and no write for 7 days (#350); information only before that |
| Unity `Library` and `node_modules` folders with no write for 60 days (measured 2026-12-24) | 10 and 16 | 19 GB and 4 GB | Never. Offered for review, and taken only when ticked (#353) |
| Claude project data for deleted paths | `claude purge <path> --dry-run` per missing path | small | The project path no longer exists. Never `purge --all`, and never purge a path inside a repo: `claude purge <worktree>` resolves to the **main repo's** project (found while building #27), so Sweep keeps any purge whose plan names another path |

**In total, 38 items and 214 GB can be reclaimed safely, against 244 GB free on C: (1,596 GB used).** Four items worth 7.1 GB need a look. A Sweep would almost double the free space.

### Flow

1. **Inventory** (read-only). The skill emits a `SweepPlan` JSON: items with kind, path, size, evidence (issue state, dirty count, unmerged count, session status) and a verdict of `safe`, `review` or `keep`, plus a reason.
2. **Visualize.** A treemap of reclaimable bytes by kind, a bar of RAM held by idle sessions, and per-item rows with evidence chips. `safe` items are ticked by default, `review` items are unticked and amber, and `keep` items are greyed out with their reason.
3. **Confirm.** The user ticks items and presses Sweep. The daemon re-checks every item against live state (a claim or session may have started since) and drops anything whose evidence changed.
4. **Execute** with the tools that know the rules: `git worktree remove` (never `rm -rf`), `git worktree prune`, `claude stop` / `claude rm` for background sessions, and plain deletion only for caches and temp dirs.
5. **Report.** It shows bytes and RAM reclaimed and what was kept and why. It writes a Vault note, e.g. "Sweep – reclaimed 214 GB, kept 4 worktrees with work in them – 2026-10-28". The panel stays as a *presentation* of the change.

Interactive desktop sessions can't be stopped from outside safely. For those, Sweep lists them with "close in the Claude app" and doesn't act on them itself.

### A kept worktree's build output (#254)

A worktree is decided as a whole, so one unmerged commit used to keep all of its `target/`. On 2026-11-05 C: had 2.1 GB free and the safe list held 0 bytes; deleting only `target/` in 12 idle Flint worktrees, by hand, freed 127.8 GB and risked no commit. So the plan now has a `worktree-target` item for the `target/` of any worktree that isn't `safe`. `Get-WorktreeVerdict` hasn't changed: the worktree keeps its verdict, and the folder gets its own from `Get-TargetVerdict`, which main checkouts share since #350.

| `target/` verdict | When |
|---|---|
| `keep` | It's a link, holds tracked files or files cargo didn't make (#348), or isn't git-ignored. A process or Claude session is in the worktree. The worktree is locked |
| `review` | It was written in the last 7 days (#350) and its issue is open, claimed or can't be read, since a rebuild costs whoever comes back to it. Or in the last 24 h, in a worktree tied to no issue. Or the sessions can't be read |
| `safe` | Otherwise. The worktree stays only for what it holds (uncommitted files, unmerged commits, no issue tie), all of it outside the folder |

Measured on 2026-11-05, with 128 GB free on C:, the inventory found 69 such folders across 125 kept worktrees. 35 were `safe`, for 234.3 GB, against 265.5 GB in everything else that was safe. Those 35 were held by unmerged commits (167.0 GB), uncommitted files (47.5 GB) and no issue tie (19.8 GB).

- **Two questions to git.** `check-ignore -q target` says no for a folder that isn't ignored or that holds a tracked file. `ls-files -- target` tells those apart, so the plan can say which it was.
- **A running process is read from its image too.** `cargo run` starts `target\debug\game.exe` by a relative path, so no command line names the worktree. `Get-ProcessesUsing` now also reads `ExecutablePath`, which makes every kind's check stricter.
- **Bytes are counted once.** The worktree's `sizeBytes` leaves out a `target/` that has its own item (`evidence.targetBytes` says how much), so the drive bar, the totals and the kept groups still add up. A `safe` worktree has no such item: its `target/` goes with it, and its size is whole.
- **Execution reuses phase 2's remover**, in its parallel pool. Each item is re-checked once a slot is free, so sessions, processes, claims and the lock are read as its delete starts, not when it was queued. Its path has to be a `target/` that the inventory's own search finds in a linked worktree git lists for its repo, so a plan forged to name a main checkout, or any other folder, deletes nothing. Its HEAD must not have moved since the plan.
- **The panel and the note show these apart.** They have their own strip group and kind filter (`Worktree target/ dirs`), and a line in the report. The note lists them under *Build output cleared, worktrees kept*, not under *Removed*.

### Every build folder (#349)

Sweep can't offer what it doesn't list. On 2026-12-24 a game repo's worktrees held 55 GB in `engine/target`, which counted as part of the worktree, so an open issue kept all of it. Another 17 GB was in `closeout-1984/SkiMountain` and `closeout-1818/SkiMountain`, clones one folder below `~/dev` that no plan mentioned.

- **A worktree is searched as a main checkout is.** `Get-RepoTargets` finds the root `target/` and any git-ignored one beside a tracked `Cargo.toml` (#255), and now runs on worktrees too. Each is a `worktree-target` item, with its own id, size and verdict, and the worktree's `sizeBytes` leaves them all out.
- **The executor searches again.** An item's path has to be one that search finds, live, in a linked worktree git lists. A link anywhere between the worktree and the folder keeps it.
- **One worktree can have several items**, so cleanup on close hands over every `safe` one. It names no `review` one, since the executor takes that as a yes (#321). Counts of worktrees count worktrees, not items (`worktreesOf`).
- **`Get-MainRepos` looks one folder further**, into plain folders only: a repo's or worktree's insides are its own, and a link would list a repo twice. A clone found there is named by its path from the root. Its worktrees and branches follow the same rules, and a branch on origin that it has checked out is now held.

`nested-targets.test.ps1` proves each of these against a throwaway repo.

### One rule for build output (#350)

A `target/` is build output wherever it is, but three rules used to decide it. A claim or an open issue kept it however old it was, and a main checkout's was shown and never offered. On 2026-12-24 main checkouts held 171 GB that nobody had built in for a week: `KeepItWarm/engine/target`, 16.9 GB, was last written in September. Now a `target/` with no write for 7 days, nobody in its checkout, no live lock and nothing in it that cargo didn't make is `safe`, in a worktree or a main checkout. A younger one on open or claimed work, or in a main checkout, is `review`, so it can be ticked (#321). What was safe sooner still is: a closed issue's, and after a day one in a worktree tied to no issue.

- **A claim says who may work, not that anyone is.** It still keeps the worktree. For the build output, a week of silence is better evidence, and the price of being wrong is one cold build, about 7 minutes for Flint.
- **The week is what makes "nobody in it" safe to act on.** `Get-ProcessesUsing` matches command lines and images, not working folders, so a bare `cargo build` can go unseen. Its writes can't. The executor reads the last write again as each delete starts, and skips a folder written since the plan even when the rule would still pass it: a closed issue's, or one run on a yes.
- **The old look was one level too shallow.** `Get-LastWrite` reads two levels, and a build for a target triple changes only `target/<triple>/debug/deps`, so a check that had just finished read as 30 days old. `Get-BuildLastWrite` goes down every folder but cargo's own big ones, in 75 ms for the 28 in Legion's main checkouts. It opens each folder for its time, because NTFS updates the copy a parent lists up to a second late, and in that second a build that had just begun showed nothing.
- **A main checkout is occupied as a whole, less its worktrees.** Signal puts worktrees in `<repo>/.claude/worktrees`, so a session or a game in one would otherwise count as in the main checkout too.
- **The executor proves the place.** A `repo-target` must be one that the search finds, live, in a main checkout under the plan's root, reached through no link. A plan can't call a worktree's a main checkout's, or the reverse. Cleanup on close takes only `worktree-target` items, so it never touches a main checkout. Making room (#351) does.

The first plan by this rule on Legion had 259 GB safe: 171.0 in 22 main checkouts' folders and 88.3 in 11 worktrees'. `idle-targets.test.ps1`, `kept-targets.test.ps1` and `fresh-targets.test.ps1` prove the rule.

### Making room when the disk runs low (#351)

Builds here can write hundreds of GB in a day, so one clean-up doesn't last: Signal's own runs gave back 490 GB on 2026-12-15, and 1.2 GB was free the day after. `roomKeeper` (`apps/signald/src/sweep/room.ts`) watches the reading the disk collector makes each minute. Under `keepFree.belowGb` (60 by default) it takes an inventory and hands the executor the `safe` build output, with `-UntilFreeGb` set to `keepFree.untilGb` (150). It takes `worktree-target`, `repo-target` and `cargo-cache` items, then `target-trim` ones (#352), and never a worktree, a session, a branch or anything at `review`.

- **Just enough, by measuring.** The executor deletes one folder at a time, the one written longest ago first, and reads the drive after each. The plan's sizes count cargo's hard links twice, about 9% high, and other builds take space meanwhile. Each folder has its whole check right before its own delete, so the ones it never gets to cost nothing.
- **The trigger is well above the 20 GB warning.** An inventory takes about 3 minutes, and a burst of builds can write a lot in that time. The warning stays.
- **Falling short is said once.** When everything safe has gone and the goal isn't met, the Stream has one line with how far it got and what holds the rest, by reason and size. The next look is an hour later. One that finds nothing to take says nothing for a day. Both are read back from the last run, so a restart neither repeats the line nor hurries.
- **One sweep at a time.** Cleanup on close, this and a sweep from the panel (#363) share a lock (`sweepLock`), since all three can want the same `target/`. signald's own look again a minute later when it's taken. The panel's is refused with a 409 that says who has it, and the panel shows that; a dry run takes the lock too. An inventory counts as part of the sweep, so the panel can be held off for a few minutes before anything is deleted.
- **`off` means off.** A project with `cleanOnClose: "off"` keeps its folders, and so does a cargo cache built from any of its checkouts. The config is read again after the inventory, and while a file of it is broken nothing is deleted.
- **An executor without the flag is never run.** One that dropped `-UntilFreeGb` would delete everything safe. Strict parameters (#316) stop that, and signald also looks for the flag in the installed script before it takes an inventory.

A run that freed something leaves a "Sweep to make room" note. `until-free.test.ps1` proves the executor's half against a stand-in drive, and `room.test.ts` signald's.

### Trimming recent builds (#352)

A build from this week waits at `review`, but its `incremental/` is cheap to lose, and agents were already deleting it by hand to get back over Flint's disk floor. It was 105 GB of the cargo output on 2026-12-24. So each `target/` held only for its age has a second item, a `target-trim`, for the `incremental/` folders in it. It is `safe` a day after the last write anywhere in that `target/`, and `keep` before that. It is never `review`: what it risks is a build running now, and a tick can't accept that for someone else.

- **It costs less than a rebuild.** Cargo goes by its fingerprints, so an unchanged workspace compiles nothing after a trim. A crate that changes compiles whole once, with the crates that use it, and dependencies stay built.
- **An item inside another.** The `target/`'s size leaves out the trim's bytes and its evidence names them (`trimBytes`); the trim names its `target/` (`targetId`). In the panel, ticking the `target/` ticks and locks the trim's box, counts the bytes of both, and sends one id (`coveredTrims`, `idsToSweep`). The executor drops a trim named beside its `target/` as well, and reports one result for both.
- **The path is what stays.** A trim's `path` is its `target/`, so its action is `trim-target`, and an executor from before this refuses the kind instead of deleting the folder. The executor finds the `incremental/` folders live, whatever the plan lists.
- **A trim must not look like a build.** Deleting `debug/incremental` changes the time on `debug/`, and the `target/` would have waited another seven days. The executor puts the time back. A build that starts in that moment still shows, by its writes in `deps/`.
- **Cargo 1.100 moved what the last write is read from.** It has no `deps/` or `.fingerprint/`; each crate has `build/<crate>/<hash>/`, and compiling it again changes nothing above that. A `cargo check` that had just ended read as 10 days old, for a whole `target/` as well as a trim. `Get-BuildLastWrite` now looks in each of those folders, about 0.1 s for a big one.
- **Last in line when making room.** `-UntilFreeGb` comes to trims only after every folder that can go whole, even one built more recently: a finished issue's build is wanted less than a live one's.

`trim.test.ps1` proves these, with a real `cargo build` where cargo is installed, and `fresh-targets.test.ps1` that a `target/` being built is never trimmed.

### Only cargo's folders, and only the one named (#326)

A `target-*` name proves nothing: a git repo called `target-practice` was listed as a cache and deleted with its unpushed commit. So a folder is a cache only with cargo's own marker (`.rustc_info.json`, or a `CACHEDIR.TAG` that says cargo made it; all 33 cargo targets on Legion had both on 2026-12-23), and never with a `.git` in it. `Get-NotCargoCacheReason` in `lib.ps1` decides, for the inventory and again for the executor.

- **No shell deletes anything.** `cmd /c rd` split a path at its `&` and expanded a `%NAME%` in it, and deleted the sibling that was left. The remover is now .NET's `Directory.Delete` on the literal `\\?\` path. A `delete-dir` action therefore has an empty `command`, so the panel shows no line that would do the same when pasted.
- **`robocopy /MIR /XJ` followed junctions.** It was the fallback when `rd` couldn't finish, as with one file in use, and it emptied whatever a junction in the folder pointed at: `/XJ` covers the source, not the folder being cleared. The fallback is gone; later passes make read-only files writable and try again.
- **Cargo's marker goes last.** A cache with a file in use loses what it can and keeps its marker, or the next sweep wouldn't know it.

`cache-folders.test.ps1` proves each of these, and vitest runs it on Windows.

### What cargo didn't make (#348)

Being git-ignored and called `target/` proved a folder's name, not what was in it. `~/dev/Modular/target` held 16 GB of Soba's films and stems on 2026-12-24. Sweep never took a main checkout's then, but a closed worktree with the same folder would have lost them through cleanup on close. So `Get-ForeignFiles` in `lib.ps1` looks through every `target/` and cache, and one file it can't explain keeps the folder, and holds its worktree at review. Each `target/` in a worktree is looked through on its own (#349), so a film in `engine/target` doesn't keep the `target/` beside it.

- **It knows cargo's layout, not a person's files.** A list of film and sound types would miss the next kind of work. A name the layout doesn't explain is held, so a mistake costs disk and shows in the reason.
- **A name counts only where cargo is.** `release`, `build`, `tmp` and `doc` are ordinary words. They pass only in a folder that cargo marked or that holds one of its profiles.
- **It never opens `deps`, `incremental`, `build` or `.fingerprint`**, where nearly every file is. All 52 cargo folders on Legion took 0.7 s together. Four were held, all rightly: Soba's films, The Capitol's reports and two copied programs, and a FlintKart web build.
- **It asks again as each delete starts**, for a worktree, a worktree's `target/` and a cache. Caches used to be queued all at once, so the last could wait minutes after its check; each now waits for a free slot first.

### Build output on a yes (#321)

A `review` verdict on build output is a rebuild's cost, not a risk of loss. Everything that could lose something or break a build is `keep`: a link, tracked or un-ignored files, files cargo didn't make, a process or session, a live lock. What's left at review was written this week (#350), or its sessions couldn't be read. So a `worktree-target`, `repo-target` or `cargo-cache` at review can be ticked in the panel. It starts unticked, its box says why it's held, and the confirm step counts it ("2 of them held at review: the next build there starts cold"). signald accepts it by id (`sweepRunsByYes`), and `execute.ps1` runs it when it's named in `-Ids` or `-IdsFile`, never under `-AllSafe`. The live re-check then refuses only `keep`, since `review` is what the user said yes to, and a `target/` whose sessions it can't read (#325). A plan forged to mark one `safe` gets no such pass: only a plan that says `review` does, so the forged-plan cases still skip. A review worktree or session holds work and still can't be ticked.

### Cold project caches (#353)

Not all the rebuildable space is cargo's. On 2026-12-24 ten idle Unity projects held 19 GB of `Library`, and sixteen `node_modules` folders nobody had written to in 60 days held 4 GB more. A `project-cache` item offers each one. It is never `safe`: a reimport needs an editor version and packages that may be gone, and an install loses an edit made inside. So it uses the tick path above and nothing else: unticked in the panel, never under `-AllSafe`, and left out of cleanup on close, which passes `-SkipProjectCaches`. A plan forged to call one safe is skipped, since the executor's own verdict is `review` at best.

- **The folder proves what it is.** A `Library` needs `Assets` and `ProjectSettings` beside it and Unity's asset database inside; a `node_modules` needs a `package.json`, a lockfile and git ignoring it. A file git tracks in either rules it out. The executor reads all of it again, and refuses a path outside the root or through a link.
- **An open editor is a held lock file.** Unity leaves `Temp/UnityLockfile` behind when it crashes, so Sweep tries to open it, and only one it can't open keeps the `Library`.
- **The last look opens each folder (#360).** `Get-LastWrite` took a folder's time from its parent's listing, and a file made two folders down still read as 90 days old a second later. The executor also reads the last write once more after the processes and sessions, and skips a folder written since the plan, as it does a `target/` (#350).
- **The confirm step says the cost**: "2 of them a cold Library or node_modules: the project needs a reimport or an install before it runs again".

### Merged branches (#337)

Git can't see a squash merge, so a finished branch reads as unmerged. On 2026-12-24, 139 of this repo's 159 branches on GitHub and 45 of 50 local ones were exactly the head of a merged pull request, and removing #333's worktree stopped to ask Chris about "2 commits" that were both on main. The proof was there since #300, for worktrees only: GitHub says a merged pull request had this very commit as its head. Now a `branch` item goes by it too, for each clone's branches and for origin's. The verdict table is in `skills/sweep/SKILL.md`, and `Get-BranchVerdict` in `lib.ps1` is the rule.

- **"In the default branch's history" isn't enough alone.** A branch just cut from main has main's tip, which another pull request merged, so deleting it would take someone's fresh start. That half of the rule also needs a merged pull request made from a branch of that name.
- **The delete is a compare-and-swap.** `git update-ref -d <ref> <sha>` here, `git push --force-with-lease=<ref>:<sha>` on origin. A commit made or pushed between the check and the delete keeps the branch. `update-ref` doesn't look at checkouts as `git branch -D` does, and it follows a symbolic ref to the branch behind it. So the executor reads every worktree's branch itself, those in the middle of a rebase or bisect included, and passes `--no-deref`.
- **Origin is shared.** Its branches are listed only in repos the signed-in account owns, once however many clones there are (Flint has two here), and one checked out in any of them is kept. Worktrees on other machines can't be seen: a branch deleted under one leaves its local branch alone, and only a merged head ever goes.
- **Never by default.** They free no space, there can be hundreds, and origin's reach every machine. The panel gives them a card of their own, a line per repo, unticked. `-AllSafe` leaves them out; `-AllBranches` or an id takes them.
- **Cleanup on close takes the closed issue's own branch**, once its worktree is gone. `cmd_merged` in `scripts/issue.sh` deletes only a head named `issue-<n>`, so the launcher's `worktree-signal-<n>-<tag>` branches used to stay forever.
- **`check-worktree.ps1` answers for one worktree**: merged, or what isn't. The prompt that asks about "lost" commits belongs to Claude Code, so an agent brings this with it. Whether a pass may count as Chris's yes is his decision.

### Executing a plan (#29)

- **By its hash, from the daemon's copy.** `POST /api/sweep/execute { runId, planHash, ids, dryRun? }`. signald takes the plan from the finished `sweep` run in its store, never from the request. It recomputes `Get-PlanHash` (sha256 of each item's `id|verdict|reason`, `apps/signald/src/sweep/hash.ts`) and refuses the plan when its items don't hash to the hash it carries, or to the hash the panel showed. This matters because the plan comes back retyped by the model (#28's finding): a changed verdict with the old hash kept is refused whole. Every id must be a safe, non-manual worktree, `target/`, cache or session item. `execute.ps1` checks the hash a second time, and it now requires `-PlanHash`.
- **Live state decides.** Whatever the plan says, the executor re-derives each verdict from live state just before acting. The guarantee holds even for a plan that hashes correctly and is still wrong. `skills/sweep/scripts/execute.test.ps1` shows it against a throwaway repo (vitest runs it on Windows and in CI): an inventory, then a plan forged to call everything safe with a matching hash. The dirty worktree, the unmerged commit, the live claim and the busy session are all skipped. The clean worktree and the old cache, the controls, go. It is the first of six parts, one to a subject, each with a repo of its own (#357): as one script, with one repo of 60 worktrees, it took 244 s on Legion, close to its limit. Side by side the six take 48 s. `sweep/executor.test.ts` starts them side by side, and `test-kit.ps1` says which part proves what.
- **Git-ignored files are work (#324).** `git status` doesn't list them, and `git worktree remove` deletes them anyway. A worktree with any that isn't known build output is `review`, by name, in the plan and in the executor's re-check. What counts as build output, and why, is in `skills/sweep/SKILL.md`.
- **A read that fails is not an empty answer (#325).** When `claude agents --json` fails, Sweep doesn't know what is open, so whatever a session could be using waits at `review`, and the executor skips it. Each session is also checked again on a row read right before its `claude stop`, since it may have gone back to work during the deletions. `sessions.test.ps1` shows both.
- **Sessions are stopped, not removed.** `claude stop` frees the RAM and keeps the conversation resumable, as the retirer does (#86). `claude rm` would also delete the session's worktree, which is a worktree decision, and those go through `git worktree remove`.
- **The retirer runs for every project (#310).** A background session idle 30 minutes on a closed issue, with a clean worktree, is stopped without a Sweep. A project's `retireAfterMinutes` sets its own number, or `"off"`. On 2026-11-16, 16 such sessions on msi each still held ~0.4 of a core, because only Signal's own repo had opted in. A session's issue is the `#N` in its name when that is an issue, else its worktree's. Signal's launch names (`signal-804-6951`) are read as #804; the trailing-number rule used to read the random suffix as the issue.
- **The report is a note.** The run's result is `SweepExecuted`: the report, what was kept grouped by reason (`sweepKept`), and the note. The note, "Sweep - reclaimed 58.1 GB, kept 44 with work in them - 2026-10-29", goes into the configured Vault folder, and the Vault collector announces it as `note.added` in the Stream. A dry run writes no note.

## 10. Live updates and performance

- Cold start paints from SQLite in under 500 ms, and collectors patch the screen as they finish.
- Each collector publishes typed events, such as `issue.updated`, `claim.taken`, `session.status` and `note.added`. The store applies them and the UI animates only what changed.
- GitHub budget: about 18 repos × 1 GraphQL query a minute, which is well inside 5,000 points an hour. Every repo is probed every minute; the probes are free (#268, #274).
- **Ask first (#268).** Before a repo's GraphQL read, the poller sends two conditional REST requests with the ETag each last returned: `repos/{id}/issues?state=all&sort=updated&direction=desc&per_page=1`, which moves on any issue or PR edit, comment, label, close or merge, and `repos/{id}/actions/runs?per_page=5`, which moves when a run starts or changes status. A `304 Not Modified` costs nothing, GraphQL or REST, so when both say 304 the read is skipped and the repo keeps its schedule. `gh` exits 1 on a 304 (`gh: HTTP 304`); that counts as unchanged. A 304 isn't trusted for the first read after a start, for a repo with an open PR whose mergeability is `unknown` (GitHub works it out without bumping either list), for a refresh (#228), or once a repo has gone an hour without a full read: the safety read catches what moves neither list, such as a `blockedBy` edit or a check from an app other than Actions. A probe's new ETag is kept only once the full read it led to has succeeded, so a failed read is asked again. The ETags live in memory only. With checks free, the quiet wait is 5 minutes instead of 15, and pacing (#179) counts each repo's cost times the share of its checks that read in full lately; under pressure it still stretches a wait to 15 minutes, never past (#265). A secondary limit's `Retry-After` on a probe pauses the poller as on a query; any other failed probe just means a full read. Probe answers are core readings for the meter (#181). `pnpm --filter @signal/signald probes` measures it against the real GitHub.
- **Every repo, every minute (#274).** Since a 304 is free, a quiet repo no longer doubles its wait: every repo is probed every minute, or at GitHub's `X-Poll-Interval` when it asks for longer, so a change in a repo quiet for hours reaches the Field as soon as one in an active repo. GraphQL is still spent only when a list moved, a PR is unsettled, or the hourly safety read is due, so an untouched repo costs nothing between safety reads. A probe that fails (network, 5xx), or a list that moved for something the Field doesn't show, puts the repo back on the doubling schedule up to 5 minutes, so a list that keeps moving can't become a GraphQL read every minute. A secondary rate limit on the probes pauses the poller for at least GitHub's `Retry-After` and at least a minute, doubled for each refusal in a row up to 15; the Field's GitHub health says *GitHub's secondary rate limit refused Signal's probes*. `pnpm --filter @signal/signald quiet-lag <sandbox repo>` times a real change in a quiet repo.
- **Sharing the GitHub hour (#179).** The 5,000 points are the account's, not Signal's: every agent session and every machine draws on them, and on 2026-10-30 Signal alone took about 2,100 an hour. So the poller leaves a reserve, 1,500 points by default (`"githubReserve"` in `config.local.json`, read at startup). Below it, every repo waits for `X-RateLimit-Reset`, and the Field's GitHub health says *Signal paused until 15:31 to leave GitHub quota for agents*, how many points are left and when it reads again. GitHub's own limit still says *GitHub asked Signal to wait*. Before the reserve, it paces itself. What the rest of the account is spending comes off first: the drop in `remaining` since the hour's first reading, less Signal's own measured cost, once three minutes show a trend. If Signal's schedule (each repo's last `rateLimit { cost }` over its interval) wants more than what is left of the points above the reserve before the reset, every interval is stretched by that ratio. A paced wait never runs past the quiet wait, whatever the repo's interval, nor past the reset when that is sooner (#265): the stretch multiplies a repo's own interval, so a quiet repo at four minutes once waited the whole hour. The data thins out instead of stopping, and every repo is still read at least every 15 minutes. GitHub charges each GraphQL request to one of two counters, each with its own reset a few seconds to a couple of minutes from the other's, so the poller keeps one budget per counter, told apart by its reset (#265). Each counter's trend counts only the readings that came back on it, and the pace is the one the most pressed counter calls for. Mixed into one budget, the gap between the counters (about 1,100 points on 2026-11-05) read as the agents spending hundreds of points a minute, three minutes into every hour, and held pacing at its maximum. Within a counter the budget is the lowest `remaining` seen before its reset. Simulated against the real poller, in an hour where agents want 55 points a minute: before, Signal polled every minute until 15:53 and the agents ran dry at 15:56, 227 points short. After, Signal polled every 15 minutes from 15:03 and the agents got every point.
- **Reading what this machine just changed (#269).** Most of what Chris waits on is done by agents on this machine, and Signal already sees each change land. When a project's remote-tracking refs move (a push, from any of its checkouts) or one of its sessions stops working, `githubNudger` (`collectors/github/nudge.ts`) asks the GitHub collector for one read out of turn. Each trigger owes a read now and one at least 15 s later, since `gh pr create` lands after the push; triggers that arrive while a read is owed fold into it, and one repo is read out of turn at most every 20 s (stretched by pacing), so ten pushes in a minute cost three reads in that minute. Under a pause or below the reserve, the collector refuses and nothing is queued: the scheduled poll after it sees the change. A read that finds nothing new leaves the repo's schedule as it was.
- The disk walk runs in a worker thread and only when asked (opening Sweep, the Worktrees tab, or the hourly cache).

## 11. Milestones

| | Milestone | Done when |
|---|---|---|
| **M0** | Foundations | The repo, daemon, config, project registry and SSE work; a Glass pane component renders real repo data at localhost |
| **M1** | The Field | Landing shows every project as a pane sized by work and set back by recency, with traces, the stream, *needs you*, the list view and reduced motion |
| **M2** | Project drill-down | Board, Issues, Sessions, Worktrees and CI tabs, plus Issue focus |
| **M3** | Vault | Indexer, direct and keyword links, a note preview, open-in-Obsidian, cloud-only handling, search |
| **M4** | Actions | `claude --bg` launcher, attach/stop/rm, the skills dock, the Ctrl K command bar, run tracking |
| **M5** | Sweep | Skill + schema, panel with visualizations, safe execute, Vault report |
| **M6** | Polish | Transitions, keyboard map, phone layout, an empty-state for each collector, a Tauri wrapper (stretch) |

## 12. Risks and open questions

- **Do `--bg` sessions show up in the Claude desktop app's sidebar?** No (#21). Signal adds "Open in desktop" (`claude stop`, then the `claude://resume?session=<uuid>` deep link). Cloud sessions have no status API, so Signal sees only what they push to GitHub. See [`docs/spikes/claude-bg.md`](spikes/claude-bg.md).
- **Can a running `--bg` session be paused?** Yes, by stop and resume (#152): `claude stop`, then `claude --bg --resume <uuid> "<prompt>"` brings back the same id, name, worktree and conversation. Pause only between turns (`idle`, or `waiting` on a permission prompt, which the resume asks again). A stop mid-command kills the command, and background shells outlive it. See [`docs/spikes/claude-pause.md`](spikes/claude-pause.md).
- **The Windows process table.** Mapping `pid` → RSS works today (`Get-Process`). Node needs a small helper (`pidusage` or a WMI query).
- **OneDrive hydration.** Reading cloud-only notes downloads them. The default is off.
- **Several machines.** Claims are global and sessions are local. The Board marks claims "held elsewhere" when no local session matches.
- **Session ↔ issue mapping depends on naming.** It only works because sessions are named `#N …`. The launcher enforces that convention, and others show as "unlinked".
- **Name.** "Signal" is a working name, taken from the mock-ups. The repo is `Dashboard`.

## 13. Request Work: from a request to tickets

**Request Work** (#101) turns a described feature or bug, with a screenshot or two, into tickets an agent can pick up cold. The `request-work` skill (#105) reads the request against the project and proposes; Chris reviews in the proposal panel (#108); filing (#106) creates the issues. All three speak one shape (#103).

### The proposal

The skill's answer is a `RequestProposal`: `skills/request-work/result.schema.json`, with types and checks in `packages/shared/src/request-work.ts` and a worked example in `skills/request-work/examples/`.

| Field | What it holds |
|---|---|
| `request` | The text as submitted, its image ids and the project (`owner/name`), unchanged |
| `summary`, `kind` | One line on how the agent read it; `feature`, `bug`, `chore` or `mixed` |
| `bodyOfWork` | `"none"`; `{ existing }`, an epic (`#101`) or a milestone label to join; or `{ new: { title, why } }`, an epic filed first with every ticket its sub-issue |
| `tickets[]` | `key` (`a`, `b`, …), `title`, `kind`, `why`, `scope[]`, `doneWhen[]`, `impact` and `complexity` (each `{ level, reason }`), area `labels[]`, `dependsOn[]` (keys or `#n`), `risks[]` (`{ risk, likelihood, mitigation }`), `images[]`, `duplicateOf` (`#n` or null) |

The schema says the shape. `checkProposal` says the rest, which a schema can't: every `dependsOn` key names a ticket, nothing depends on itself, there is no cycle (it names one, `a → c → a`), images come from the request, and no ticket lists a label its fields own. `filingOrder` files each ticket after the ones it waits on, so each body can name its dependencies by their new numbers. The schema reaches claude through #26's `forClaude`; a test keeps it to keywords the daemon's `checkSchema` reads, and on 2.1.312 `claude -p --json-schema` took it and Haiku answered a valid proposal.

### The body template

`ticketBody` renders a ticket in the shape #101's sub-issues are written in, and `epicBody` a new epic, with its tickets as a lettered table:

1. **The why**, then the ticket's images once filing has uploaded them.
2. **Scope**, as bullets.
3. **Done when**, as checkboxes, always ending "The change is presented (a page saved to OneDrive that shows it) and a Vault note is written", or as much of it as the config has folders for, unless the last line already says so.
4. **Depends on**: `#n`s or `Nothing.`, and nothing else.
5. **Related**: `Part of #epic.`, `Blocks …` and `May duplicate #n.`, left out when there are none. Under its own heading, so no `#n` in it reads as a dependency (#289).
6. **Risks**, a Risk / Likelihood / Mitigation table, left out when there are none.
7. **Sizing**: **Impact: level.** reason **Complexity: level.** reason
8. **The request**, quoted whole under a rule.

**Reading it back (#164).** Running an epic (#163) reads these lines back. For each open epic the GitHub collector asks once more, for its sub-issues with their bodies and blocked-by relations, and keeps them on the epic as `subIssueLinks`. `epicGraph` (`packages/shared/src/epics.ts`) takes the union of both sources, marking each edge `github`, `body` or `both`, and gives each sub-issue a state: `ready`, `waiting` (with what it waits on) or `done`. A blocker outside the epic is shown as external and counts as open until it's known closed. A cycle is rejected (`ok: false`), naming it: `#12 → #13 → #14 → #12`. Older bodies, and ones written by hand, still name other relations inside `### Depends on`, so its text is cut before the first `Part of`, `Blocks`, `May duplicate`, `Relates to`, `Related to` or `See also` (#289): a `Relates to #317` read as a dependency once made a cycle that froze an epic. An empty `dependsOn` can mean two things, so each link also keeps `saysDeps` (#183): whether its body answered at all, naming issues or saying `Nothing.` In the launch form, a sub-issue with no edge into it reads `ready · depends on nothing` when its body said so, and wears the amber `no dependencies found` only when no relation and no body said anything.

### Labels

`ticketLabels` gives a ticket its area labels, `enhancement` or `bug` by kind, `impact:<level>`, `complexity:<level>`, `requested`, and the milestone label it joins. Joining an epic is a sub-issue link, not a label. Filing creates whichever of these a repo lacks: `REQUEST_LABELS` and the kind labels from their definitions, and an area or milestone label new to the repo with a colour taken from its name (`newLabel` in `file.mjs`).

| Label | Means |
|---|---|
| `impact:high` | Changes how Chris works every day, or unblocks much else |
| `impact:medium` | A real improvement, felt some of the time |
| `impact:low` | Nice to have; few people or moments feel it |
| `complexity:high` | Several parts or unknowns; days, likely more than one PR |
| `complexity:medium` | One clear design, some new ground; about a day |
| `complexity:low` | Well understood and local; hours |
| `epic` | A body of work tracked by sub-issues |
| `requested` | Filed by Request Work from a request |

Three levels each, on purpose: a level is a judgement with a one-line reason, not an estimate. If three proves too coarse, widen the labels; they are the only stored form.

### The skill

`skills/request-work/SKILL.md` (#105) is the agent. Its inputs are `request` (`text`) and `images` (`images`), from #104, and its answer is the proposal. It runs on Sonnet unless the run picks a model. The skill folder runs on its own, outside the workspace, so it carries what it needs: `scripts/proposal.ts` and `scripts/schema.ts` are exact copies of `request-work.ts` and the daemon's `checkSchema`, and a test keeps them identical. Node runs them as TypeScript directly (type stripping, Node 22.18 or later).

1. **Read.** `scripts/context.mjs` gathers, in one read-only call, the repo's `owner/name`, which of CLAUDE.md, README and DESIGN/TICKETS exist, the labels and milestone labels, open epics, every open issue and those closed in the last 30 days, and excerpts of the newest Vault notes whose titles name the project. Then the agent reads the docs, Greps for the code the request touches (at most 12 files), and opens nearby issues with `gh issue view`.
2. **Decide.** One ticket or several (split where pieces land or are reviewed apart, or one blocks another; never for ceremony); a new epic for a several-ticket feature unless an open epic is already about it; dependencies by key or by an `#n` it has seen; risks a reviewer would raise; impact and complexity, each with a reason that cites something read; duplicates; for a bug, expected, seen, and where in the code it probably lives. SKILL.md carries worked examples from #67, #90 and #101.
3. **Check.** It writes its draft to `~/.signal/requests/` and runs `scripts/check.mjs`: the schema, `checkProposal`, and every `#n` and path it names against the repo. A `#n` in `dependsOn`, `duplicateOf` or `bodyOfWork` that names no issue or PR is **dropped**; one in prose, or a path two folders deep into nothing, is a problem to fix. A proposal never carries a number the agent made up.
4. **Answer.** In a Signal run (a schema given), only the JSON. In a conversation, a table and "File these N issues?"; on a yes, `scripts/file.mjs` files.

Its `allowed-tools` grants exactly that: Read, Grep, Glob, `node` on its own two read scripts, `gh issue view|list` and `gh label list` (each as a `Bash(…)` rule and a `PowerShell(…)` twin: on Windows the model sometimes picks the PowerShell tool, and a `PowerShell(node …)` rule does grant a script), and Write/Edit under `~/.signal/requests/`. `claude -p` refuses a heredoc ("brace with quote character") and a pipe of JSON, so the draft goes through a file. `file.mjs` is deliberately not granted: in a conversation its permission prompt is the second yes, and a Signal run can't file.

**Filing** (`scripts/file.mjs <proposal.json> [--dry-run]`) is described under Filing (#106) below.

**The eval** (`node skills/request-work/eval/run.mjs`) runs five saved requests against this repo the way signald runs a skill (same prompt line, `--json-schema`, images as sha-named uploads, no extra grants): a one-line bug (one ticket), a vague idea (at most three), a screenshot-only bug (a bug carrying the image), a cross-cutting feature (an epic with a dependency) and a duplicate of #30. A denied tool call fails the case. `eval/capitol.json` holds Request Work's own acceptance (#101) against The Capitol: a bug from the client's own 1280×720 render, and "multiplayer trade between towns" as an epic (`--cases eval/capitol.json --cwd <TheCapitol>`).

### Filing (#106)

`skills/request-work/scripts/file.mjs` files an approved proposal. Signal calls it from `POST /api/requests/file` (`{ proposal, hash }`, token required); a plain session runs `node file.mjs <proposal.json> [--hash <h>] [--dry-run]`, with the record beside it (`<proposal>.filed.json`); without `--hash` it pins the file as it is when run, which is the copy the user just said yes to. It has no dependencies beyond Node, and takes the template from the skill's `proposal.ts`. On the command line, `--images <dir>` is where the screenshots are, and `findImage` finds an id there with or without its extension, as signald's `Uploads.find` does. `--dry-run` also says where each image is, and exits 1 when anything would stop the filing.

- **Only what Chris saw.** The hash is `sha256:` over `proposalBasis`, the proposal's JSON with sorted keys. A proposal that hashes to anything else was edited after it was shown, and is refused before GitHub is touched.
- **The order.** Labels first: any the tickets use and the repo lacks are created, Request Work's own, `enhancement` and `bug`, and area or milestone labels too, so a proposal never stops for want of a label. Then the images, as one commit on the orphan branch `signal/request-assets` made through git data, embedded as `blob/<sha>/…?raw=true` with a blob-page link under each (spike #102). Then the new epic, then each ticket after what it depends on, so `Depends on #n` and `Part of #n` use real numbers. Then each body once more, when every number is known (`Blocks #n`, the epic's table).
- **GitHub's relations.** Sub-issues of the epic (`POST …/sub_issues`, the child's `id`) and blocked-by links (`POST …/dependencies/blocked_by`). Where a repo answers 404 for one of them, filing records a warning and carries on, because the text lines already say the same thing.
- **Never twice.** The record (`requests` in SQLite for signald, a JSON file for the command line) is saved after every step: labels made, the image commit, each issue's number and id, each link. A retry continues from it. Each body ends in a hidden `<!-- signal-request <hash> <key> -->`, so an issue GitHub made in the moment before signald died is found on the retry rather than filed again. A different version of a request that stopped part way is refused, with the numbers it filed.
- **At once.** Each issue is published as `issue.updated` as it's filed, so the Board, Issues and the Stream show it before the GitHub collector polls. The run's result is a `RequestFiling`, which is updated as filing goes.

### The pane

**Request work…** (#107) sits in the project shell's tab bar, just before the skills dock; `R` in the shell and the command bar ("request work in The Capitol", "report a bug in …") open it too. It is a Glass overlay with one large field, #104's images strip (paste, drop or pick), and an optional kind: *Let the agent decide* (the default, sends no `kind`), *Feature* or *Bug* (sends the skill's `kind` input). Ctrl Enter sends.

- **The draft is the source of truth.** Text, kind and image ids (with a 240 px thumbnail each, since signald never serves uploads back) live per project in `localStorage` under `signal.requestWork.drafts`. A draft also remembers the run it started: reopening shows that run, live or finished, never a second one (#98). A run that comes back `done` clears the text; a failed one keeps every word and offers "edit and try again".
- **Every way into a request-work run opens this pane**: `openSkillRun` hands it over, so the tray and any "last result" land here, and the dock and the generic verbs leave the skill out.
- **What stands in the way is said, not hidden.** `GET /api/request-work/status` asks `gh auth status` (cached a minute when signed in) and whether Signal can install the skill; `POST /api/skills/carried/request-work/install` copies this repo's `skills/request-work` (without `eval/`) to `~/.claude/skills`, and never over an existing copy (see Skills Signal carries, below). Writing is never blocked, only sending.
- **A copy left behind is said too** (#101). Every project but Signal runs the global copy, which an install never touched again, so it stayed at whatever Signal carried that day. The status compares it file by file with Signal's (`installed`: `none`, `current`, `behind`, with the files in `behind`), and a project running a behind copy shows a quiet note with **update from Signal's copy**: `{ "update": true }` moves the old one to `~/.claude/skill-backups/request-work-<time>` and copies afresh. Sending still works meanwhile.
- A finished run shows its proposal in the proposal panel (#108), below: reviewed, edited and filed there, or asked again, and the pane follows the new run.
### The panel (#108)

The agent proposes and Chris decides. `ProposalPanel` (`apps/web/src/actions/runs/proposal/`) is the panel `SKILL_PANELS` registers for `request-work`, as Sweep's is for its plan, so every request-work answer opens in it: from the skill-run overlay, the tray, the run history, and the Request Work pane (#107).

- **Read.** The agent's `summary`, the kind, and the body of work ("joins m7-review", "new epic: …", "standalone"), over the request quoted. Then one card per ticket: title, why, impact and complexity as two chips whose hover is the reason, area labels, what it waits on, risks as a count with the highest likelihood, and scope, done-when and the risk table folded away.
- **Duplicates first.** A ticket with `duplicateOf` leads the list, under the existing issue's number, title and state, and starts unchecked.
- **The order of work.** A small left-to-right graph: existing issues the tickets wait on are hollow pills at the left (they open Issue focus), then each ticket one column past the furthest thing it waits on. Unchecked tickets stay in place, faint, and their edges go dashed. Hovering a node lights its card and back. No graph for one ticket that waits on nothing.
- **Edit.** Check or uncheck; edit a title, the why, scope and done-when in place; change a size; remove a dependency (×); merge a ticket into another (the higher sizes, both sets of scope, done-when, labels and risks; whatever waited on the merged one waits on the other). A checked ticket that waited on an unchecked one is filed without that wait, and the panel says so. Edits are kept per run in local storage, so closing the overlay loses nothing; "undo my edits" goes back to the agent's.
- **File.** What's sent is the checked tickets (`toFile`), with the hash of exactly that, computed in the browser with `crypto.subtle` over `proposalBasis`; each edit changes it, and the footer shows its first eight hex digits. "File N issues" or "File epic + N" posts to `POST /api/requests/file`; the filing run is found again by the hash in its args, its progress counts up, and each card's title becomes a link to the issue it became. A failed filing offers "File the rest", which resumes. Once filed, the panel is read-only.
- **Ask again.** A note ("this is one ticket, not three") reruns the skill on the same request and pictures, with the proposal as it stands as `previous` and the note as `note`, two `hidden` inputs (`SkillInput.hidden`: a panel sends them, the generic form never shows them). SKILL.md's "Asked again" says the note wins and Chris's edits stand. The new run opens in the same overlay.
