# Signal

A local, live dashboard for everything you're building with Claude Code. Every git repo on your machine becomes a pane, sized by its open work and set back by how long it's been quiet. You see which Claude sessions are working, which are waiting on you, and what moved while you were away. Open a project to read its issues and pull requests, launch agents at them, and merge what they bring back.

It runs on your machine, for you. Signal uses the `git`, `gh` and `claude` you're already signed in to, listens only on `127.0.0.1`, and has no account or server of its own.

## Getting started

You need:

- **Node 22+** and **pnpm 9** (`npm i -g pnpm@9`, or `corepack enable` where corepack exists)
- **git**, with your repos cloned somewhere on this machine
- **[GitHub CLI](https://cli.github.com)**, signed in with `gh auth login`, for issues, pull requests and CI
- **[Claude Code](https://code.claude.com/docs)**, signed in, for sessions and launches

```bash
git clone https://github.com/chrischaps/Dashboard.git signal
cd signal
pnpm install
pnpm start   # builds the UI, then prints the address to open
```

Open the address it prints. It carries the key that lets this browser in, and the page forgets that key when it's reloaded, so bookmark the printed address and not the one the browser shows afterwards. The first screen asks where your repos are, has a guess ready, and says which of the programs above it can find. There's nothing else you must set up.

To look around first, `pnpm dev:fake` runs Signal on a made-up workshop with its own database. It reads none of your repos.

### What it can keep, if you want it

Two folders are optional. With neither set, Signal leaves them out: no empty tabs to fill, and nothing added to what it asks of an agent.

- **Vault**: a folder of markdown notes, such as an [Obsidian](https://obsidian.md) vault. Signal shows the notes that mention an issue beside that issue, and asks the agents it launches to write one when they finish.
- **Presentations**: a folder called `Presentations`, with a folder per project inside. Agents save a page there that shows what they changed, and Signal opens it from the issue or pull request.

Set or clear them whenever you like: press `Ctrl K` and choose **Set up Signal**. Everything else, such as a project's name, hidden repos, and a cap on live agents, is in [docs/CONFIG.md](docs/CONFIG.md).

### What it does by itself

Signal mostly watches. Three things it does without being asked, and each has a switch in [docs/CONFIG.md](docs/CONFIG.md#settings):

- **It stops finished sessions.** A background Claude session that has sat idle for 30 minutes on a closed issue is stopped. Its conversation is kept, and you can resume it.
- **It clears up after closed issues**, on Windows, once you've installed the Sweep skill. A worktree whose issue has closed is removed if Sweep can prove nothing in it would be lost, and then its branch, here and on GitHub, if everything on it was merged.
- **It makes room when the disk runs low**, on Windows, with the same skill. Under 60 GB free, it deletes cargo build output that Sweep calls safe, the folder unused longest first, and stops once 150 GB is free. Your next build there starts cold. Nothing else goes this way.

It merges, launches, files and deletes nothing else until you say so.

### Which systems

It's used every day on Windows 11. On macOS and Linux the tests run on every change, but it hasn't had daily use there yet. What differs:

|                                     | Windows          | macOS    | Linux                              |
| ----------------------------------- | ---------------- | -------- | ---------------------------------- |
| The dashboard, launching, merging   | yes              | yes      | yes                                |
| Attach to a session in a terminal   | Windows Terminal | Terminal | the first common terminal it finds |
| Sweep, and clearing up after issues | yes              | no       | no                                 |
| The desktop shell                   | yes              | no       | no                                 |

## Claude usage on the Field

The usage meter (#88) reads the `rate_limits` block Claude Code passes to its status line, through `scripts/usage-hook.sh`. signald keeps a copy of the hook at `~/.signal/usage-hook.sh`, refreshed on each start. On each machine, click **wire the status line** on the Field's empty meter (#158). It backs up `~/.claude/settings.json` to `~/.signal/backups/`, then sets `statusLine` to call the hook, wrapping any status line you have whole, so it runs and prints as before:

```json
"statusLine": { "type": "command", "command": "bash ~/.signal/usage-hook.sh bash -c '<your command, each ' written as '\\''>'" }
```

A second click changes nothing, and **undo** puts back only `statusLine`. Where Signal won't write the file (it isn't plain JSON, the status line isn't a command, or Windows has no Git Bash), the meter says why and gives the line to paste. A reading lands after the next reply, for Pro and Max accounts. By hand instead, add one line to your own status line script, after it reads its input: `printf '%s' "$input" | bash ~/.signal/usage-hook.sh`. The hook writes `~/.signal/usage/<host>.json`. Set `SIGNAL_USAGE_DIR` to a synced folder, for both the hook and signald, to see the newest reading from any machine.

## The desktop shell

`apps/desktop` (#32) is a Tauri shell for Windows: Signal in its own window, and a tray icon that shows how many agents are working (the dot turns lime) and how many things need you (an amber badge). Hover over the icon for both numbers. Closing the window hides it to the tray. The tray menu has **Launch at login**, which starts Signal hidden in the tray, and **Quit Signal**.

The shell runs from this checkout. It attaches to a signald already answering on 4317, or starts one itself (`node --import tsx src/main.ts`, with no console window, logging to `~/.signal/desktop.log`) and stops that one again on Quit. It looks for the checkout in `$SIGNAL_REPO`, then `~/dev/Dashboard`: set `SIGNAL_REPO` if you cloned it anywhere else. `SIGNAL_PORT` points it at another port. Needs Rust and the Windows SDK (for `signtool`).

```bash
pnpm install
pnpm --filter @signal/desktop shell    # run it in dev
pnpm --filter @signal/desktop bundle   # signed NSIS installer, in <target>/release/bundle/nsis
```

The build signs the exe, the installer and the uninstaller with `apps/desktop/scripts/sign.ps1`. With `SIGNAL_SIGN_THUMBPRINT` set to a code-signing certificate in `CurrentUser\My`, it uses that certificate. Without it, the script makes and uses a self-signed `CN=Signal (self-signed)` certificate: the files are signed and timestamped, but SmartScreen will still warn on other machines. `pnpm --filter @signal/desktop icons` redraws the app icons from the tray mark (`src-tauri/src/glyph.rs`).

## Signal on your phone

A paired phone can open the Signal on a machine over [Tailscale](https://tailscale.com) (#247). Nothing reaches the public internet, and Signal still binds `127.0.0.1` only. Phone access is off until you turn it on, on each machine:

1. Install Tailscale on the machine and the phone, signed in to the same account. Enable MagicDNS and HTTPS certificates for the tailnet.
2. Find the machine's name with `tailscale status --json` (`Self.DNSName`, without the final dot), and add it to that machine's `~/.signal/config.local.json`:

   ```json
   "remoteHosts": ["<machine>.<tailnet>.ts.net"]
   ```

3. Restart Signal. It now also listens on `127.0.0.1:4318`.
4. Run `tailscale serve --bg 4318`. Tailscale keeps this across restarts. **Point it at 4318, never 4317, and never use Funnel.** Signal refuses both.
5. In Signal on that machine, press `Ctrl K` and choose **Pair a phone**. Name the device, then scan the code with the phone's camera. A code works once, for five minutes.

**On the home screen:** with Signal open on the phone, open Chrome's menu and choose **Install**. It opens without browser chrome, named for its machine (`Signal msi`). The bar along the bottom has what's waiting, what's running, and **Go**, the command bar. If the machine can't be reached, Signal says which one and tries again by itself.

**With two machines,** do all of this on each. Each has its own address, and the phone pairs with each one separately. Revoking on one leaves the other paired.

**To move between them,** list the machines in `peers` in each machine's `config.local.json`. The same list works on all of them, since each finds itself in it by name:

```json
"peers": [
  { "label": "laptop", "host": "<laptop>.<tailnet>.ts.net" },
  { "label": "desktop", "host": "<desktop>.<tailnet>.ts.net" }
]
```

Restart Signal. Each page then shows which machine it is, and a link to the other that says how it stands: its numbers when this phone is paired with it, `not paired`, `awake` (it answered, but its Signal is off, or doesn't list this machine) or `asleep`. One tap goes there, with no second sign-in once paired. Only names go in this list. The phone holds its own token for each machine, and no Signal ever holds another's.

**A lost phone:** on each machine, open **Pair a phone** and revoke it, which locks it out from its next request. Removing it from your tailnet in the Tailscale admin console cuts it off from every machine at once.

A paired phone can do what the desktop can, including launching agents and merging, except manage devices. A machine that's asleep can't answer, and its agents aren't running either.

**Alerts (#250).** On the phone, open Signal on a machine, tap **alerts**, then **Turn on alerts**, and allow notifications. **Send a test** proves the path. Do this for each machine: each alert says which machine it's from, and a tap opens that machine's Signal. Only sessions waiting on you alert at first; PRs ready, runs failed and epics stalled are choices on the same page.

An alert goes through your browser's push service (Google's, on Android), sealed so only the phone can read it. It holds a count, and no machine name, project or issue. [DESIGN.md](docs/DESIGN.md#telling-the-phone-250) says exactly what leaves the machine, and why it's this and not a relay.

## Working on Signal

```bash
pnpm dev     # signald on http://127.0.0.1:4317, proxying the Vite dev server on :5173
```

`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm format:check` are what CI runs. [docs/DESIGN.md](docs/DESIGN.md) says how it all works and why, and [docs/TICKETS.md](docs/TICKETS.md) is the plan it was first built from. Both were written by and for the person it was built for, so they name their machines and habits.

### Layout

| Path                   | What it is                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| `apps/signald`         | The daemon (Node + Hono). `src/app.ts` exports `createApp()`, the one place middleware and routes are added. |
| `apps/web`             | The UI (React + Vite + TS). `src/router.tsx` lists every route.                                              |
| `packages/shared`      | Types and constants shared by both: the port, `Health`, and (from #3) the event schema.                      |
| `skills/sweep`         | The Sweep skill (#27), which works today from any Claude session. See below.                                 |
| `skills/setup-claims`  | The claim-before-work rule: the canonical `issue.sh`, its hooks, and the installer every repo vendors from.  |
| `skills/request-work`  | Request Work's agent (#105): a described feature or bug in, proposed tickets out. See below.                 |
| `skills/decision-memo` | Issue focus's decision memos (#68): an issue waiting on a decision in, a memo comment out. See below.        |

## Skills

Signal installs `sweep`, `request-work` and `decision-memo` itself (#156): on a machine without one (Sweep is offered only on Windows), the feature that runs it (the Field's Skills pane, the Request Work pane, Issue focus's memo action) says so, and **install to ~/.claude/skills** copies `skills/<name>` there. Without Signal, copy the folder by hand as each entry below says.

Each also works without the dashboard, from any Claude session:

- **[Sweep](skills/sweep/SKILL.md)** (#27, Windows only), a Claude Code skill that inventories idle sessions on closed issues, stale worktrees and cargo caches, gives each one a safe / review / keep verdict with its evidence, and removes only the safe ones after re-checking them. Install it by copying `skills/sweep` to `~/.claude/skills/sweep`, then ask any session to "run sweep". Its plan matches [`result.schema.json`](skills/sweep/result.schema.json), which the Sweep panel (#28) will render.
- **[Set up claims](skills/setup-claims/SKILL.md)** puts the claim-before-work rule into a repo: it vendors `scripts/issue.sh` (claim, renew, steal, land; a claim is the branch `claim/issue-<n>`), a SessionStart hook that lists claims, and a PreToolUse hook that refuses `git commit` / `git push` of issue work the session hasn't claimed. Hooks live in the repo's committed `.claude/settings.json`, so every machine follows the rule after a `git pull`. This folder is the canonical copy: change `kit/`, run `bash kit/scripts/issue-test.sh`, then re-run the skill (or `install.sh <repo>`) in each repo. Copy it to `~/.claude/skills/setup-claims` to offer it in every project's dock.
- **[Request work](skills/request-work/SKILL.md)** (#105) reads a request (text, and screenshots) against the project it's run in: its docs, the code the request touches, open and recently closed issues, labels and Vault notes. It proposes one ticket or an epic of several, each with scope, done-when, dependencies, risks, impact and complexity, and marks likely duplicates. Its answer is a `RequestProposal` (DESIGN.md §13). It files nothing until you say yes; then `scripts/file.mjs` files the labels, the epic and the tickets in dependency order and links them. Copy `skills/request-work` to `~/.claude/skills/request-work`, then `/request-work <what you want>` in any project. `node skills/request-work/eval/run.mjs` runs its five-request eval.
- **[Decision memo](skills/decision-memo/SKILL.md)** (#68) drafts a short memo for an issue waiting on a decision: the question, the options and what each costs, what the comments, related issues and Vault notes already say, and a recommendation. It posts the memo as a comment on the issue, and Signal's Issue focus shows it above the issue. Copy `skills/decision-memo` to `~/.claude/skills/decision-memo`. Then use **Draft a decision memo…** in Issue focus, or run `/decision-memo <N>` in the project.

## License

[MIT](LICENSE).
