# Ticket plan

These are drafted from [DESIGN.md](DESIGN.md). They were filed on 2026-10-28 as [issues #1–#32](https://github.com/chrischaps/Dashboard/issues), and ticket N below is issue #N. Each issue has a GitHub milestone (M0–M6), a milestone label (`m0-foundations` … `m6-polish`) and area labels (`infra`, `daemon`, `ui`, `design`, `vault`, `actions`, `sweep`, `spike`). Each lists its dependencies, and each ends with a presentation of the change, per `~/.claude/CLAUDE.md`. The issues are the source of truth from now on; this file is the original plan.

## M0 · Foundations
1. **Scaffold the monorepo.** `apps/web` (React + Vite + TS), `apps/signald` (Node 22 + Hono), `packages/shared` (types and the event schema); pnpm workspaces, lint, test, CI. *Done when `pnpm dev` serves a page at 127.0.0.1:4317 that the daemon proxies.*
2. **Daemon security baseline.** Bind to localhost only, check Host and Origin, keep a per-install token in `~/.signal/token`, and pass it to the UI through the launch URL. *Done when a request from another origin or without the token gets 403, with tests.*
3. **Store and event bus.** SQLite schema (§7), migrations, typed events, and `/events` SSE sending a snapshot then patches. *Done when a fake collector's events reach the UI store.*
4. **Project registry.** Scan `~/dev`, group worktrees with `git worktree list --porcelain`, and apply `signal.config.json` aliases, hiding and links. *Done when all 18 repos and their worktrees (32 today) list correctly, with Modular shown as Soba.*
5. **Glass design tokens and Pane component.** Tokens (§3), corner brackets, size/depth/tilt props, hover, focus, reduced motion. *Done when a Storybook-style page shows panes at every size and depth.*

## M1 · The Field
6. **Git collector.** Last commit, weekly cadence for 8 weeks, branch, dirty count; watches `.git`. *Done when sparklines match `git rev-list` counts.*
7. **GitHub collector.** One batched GraphQL query per repo for issues and labels and the last 3 CI runs, with ETag and back-off for quiet repos. *Done when open counts match `gh issue list` and a rate-limit test passes.*
8. **Claims collector.** `ls-remote refs/heads/claim/*` plus the claim's age; handles claims that vanish. *Done when it shows claims taken and released within 30 s.*
9. **Sessions collector.** `claude agents --json`, RSS per pid, links sessions to projects by cwd and to issues by `#N` in the name. *Done when the sessions list matches the CLI and memory is shown.*
10. **The Field layout.** Panes sized by work (square root) and set back by recency, free-form placement that stays stable between visits, dotted link lines, the legend, the list view (`L`), and a stacked layout under 760 px. *Done when it matches `D-Glass` with live data.*
11. **Agent traces and the Stream.** Lime traces for working sessions, cyan ticks for claims, and a stream pane fed by events. *Done when starting or stopping a session in another window shows up within 5 s.*
12. **Needs you.** A count of `needs-decision` issues across repos, with the top one and a Decide button that opens Issue focus.

## M2 · Project drill-down
13. **Pull-forward transition and the project shell.** The pane scales to fill the screen and the tabs appear (Board, Issues, Sessions, Vault, Worktrees, CI); Esc goes back.
14. **Board tab.** Lanes Working · Claimed · Landed today · Decide, built from sessions, claims, closed issues and labels.
15. **Issues tab.** Filterable table by label and state, multi-select, keyboard (j/k/x), and the selection feeding Launch.
16. **Sessions, Worktrees and CI tabs.** Session state with RSS and issue state; each worktree with branch, dirty, unmerged, issue state and size; recent CI runs.
17. **Issue focus.** The issue's body and labels, its Vault threads, and its actions (send an agent, draft a decision memo, open in GitHub).

## M3 · Vault
18. **Vault indexer.** Parse titles, dates, wiki links and `#N` mentions; FTS5; detect cloud-only files and skip them; optional hydration. *Done when all 776 notes are indexed or listed, and the ~170 cloud-only ones are counted rather than erroring.*
19. **Backlinks, direct and keyword.** Link notes to issues and projects as in §6, labelled in the UI. *Done when #557 shows one direct note and two keyword notes.*
20. **Vault tab and note preview.** A per-project timeline, a markdown preview pane, and "open in Obsidian" (`obsidian://` URL).

## M4 · Actions
21. **Launcher spike.** Do `claude --bg` sessions appear in the desktop app's sidebar? Try `--worktree`, `--cloud` and `-n` naming on Windows, and write up the findings.
22. **Launch form.** Issues, skill, brief, model, where, one session per issue, and the Vault note toggle; runs `claude --bg` with argument arrays; tracks the run.
23. **Attach, stop, remove.** Windows Terminal `claude attach`, and `claude stop` / `rm`, all with confirmation.
24. **Skills registry and dock.** Read global, repo and plugin `SKILL.md` files; parse the `dashboard:` frontmatter; show per-project and global docks.
25. **Command bar (Ctrl K).** Fuzzy search over projects, issues, notes and skills, plus verbs such as "send an agent to #557" and "run sweep".
26. **Structured skill results.** Run `claude -p --output-format json --json-schema`, store the result and render it through a registered panel.

## M5 · Sweep
27. **Sweep skill.** `skills/sweep/SKILL.md` and `result.schema.json`; a read-only inventory of sessions, worktrees, cargo targets, temp dirs and `claude purge <missing path> --dry-run`, each with evidence and a verdict. Size folders with parallel robocopy `/L /BYTES` rather than `du`: `du` took more than 20 minutes on these worktrees and robocopy took about a minute.
28. **Sweep panel.** A treemap of reclaimable bytes by kind, RAM held by idle sessions, rows with evidence chips, and the defaults for safe, review and keep (matches `D-Sweep`).
29. **Safe execution.** A plan hash, re-checking against live state, `git worktree remove`/`prune`, `claude stop`/`rm`, deleting caches, and a report with a Vault note. *Done when a worktree with uncommitted changes can never be removed, with tests.*

## M6 · Polish
30. **Keyboard map and help overlay.**
31. **Empty, error and stale states** for every collector, each showing how old its data is.
32. **Tauri wrapper (stretch).** A dedicated window, a tray icon and a launch-at-login option.
