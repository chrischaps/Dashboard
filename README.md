# Dashboard (working name: Signal)

A local, live dashboard of the whole workshop. It shows every project as a pane sized by its open work, the agents at work on each one, and what's waiting on you. You can drill into a project to plan and launch Claude sessions, run one-off skills such as **Sweep**, and see Claude's Vault cross-referenced against your issues.

- Design: [docs/DESIGN.md](docs/DESIGN.md)
- Ticket plan: [docs/TICKETS.md](docs/TICKETS.md)
- Mock-ups: [Dashboard Directions canvas](https://claude.ai/artifact/SzNjs9gbhmQAhr2DWwRcuY), page "Round 2 · techno", row D (Glass)

## Getting started

Needs Node 22+ and pnpm 9 (`npm i -g pnpm@9`, or `corepack enable` where corepack exists).

```bash
pnpm install
pnpm dev     # signald on http://127.0.0.1:4317, proxying the Vite dev server on :5173
pnpm start   # builds the UI, then signald serves it from apps/web/dist
```

`pnpm lint`, `pnpm format:check`, `pnpm typecheck` and `pnpm test` are what CI runs.

### Claude usage on the Field

The usage meter (#88) reads the `rate_limits` block Claude Code passes to its status line. On each machine, add one line to your status line script, after it reads its input:

```bash
printf '%s' "$input" | bash ~/dev/Dashboard/scripts/usage-hook.sh
```

Or, with no status line script of your own, wrap one: `"command": "bash ~/dev/Dashboard/scripts/usage-hook.sh bash ~/.claude/statusline-command.sh"`. The hook writes `~/.signal/usage/<host>.json`. Set `SIGNAL_USAGE_DIR` to a synced folder, for both the hook and signald, to see the newest reading from any machine.

## Layout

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

The first piece works today without the dashboard:

- **[Sweep](skills/sweep/SKILL.md)** (#27), a Claude Code skill that inventories idle sessions on closed issues, stale worktrees and cargo caches, gives each one a safe / review / keep verdict with its evidence, and removes only the safe ones after re-checking them. Install it by copying `skills/sweep` to `~/.claude/skills/sweep`, then ask any session to "run sweep". Its plan matches [`result.schema.json`](skills/sweep/result.schema.json), which the Sweep panel (#28) will render.
- **[Set up claims](skills/setup-claims/SKILL.md)** puts the claim-before-work rule into a repo: it vendors `scripts/issue.sh` (claim, renew, steal, land; a claim is the branch `claim/issue-<n>`), a SessionStart hook that lists claims, and a PreToolUse hook that refuses `git commit` / `git push` of issue work the session hasn't claimed. Hooks live in the repo's committed `.claude/settings.json`, so every machine follows the rule after a `git pull`. This folder is the canonical copy: change `kit/`, run `bash kit/scripts/issue-test.sh`, then re-run the skill (or `install.sh <repo>`) in each repo. Copy it to `~/.claude/skills/setup-claims` to offer it in every project's dock.
- **[Request work](skills/request-work/SKILL.md)** (#105) reads a request (text, and screenshots) against the project it's run in: its docs, the code the request touches, open and recently closed issues, labels and Vault notes. It proposes one ticket or an epic of several, each with scope, done-when, dependencies, risks, impact and complexity, and marks likely duplicates. Its answer is a `RequestProposal` (DESIGN.md §13). It files nothing until you say yes; then `scripts/file.mjs` files the labels, the epic and the tickets in dependency order and links them. Copy `skills/request-work` to `~/.claude/skills/request-work`, then `/request-work <what you want>` in any project. `node skills/request-work/eval/run.mjs` runs its five-request eval.
- **[Decision memo](skills/decision-memo/SKILL.md)** (#68) drafts a short memo for an issue waiting on a decision: the question, the options and what each costs, what the comments, related issues and Vault notes already say, and a recommendation. It posts the memo as a comment on the issue, and Signal's Issue focus shows it above the issue. Copy `skills/decision-memo` to `~/.claude/skills/decision-memo`. Then use **Draft a decision memo…** in Issue focus, or run `/decision-memo <N>` in the project.
