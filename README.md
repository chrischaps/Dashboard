# Dashboard (working name: Signal)

A local, live dashboard of the whole workshop. It shows every project as a pane sized by its open work, the agents at work on each one, and what's waiting on you. You can drill into a project to plan and launch Claude sessions, run one-off skills such as **Sweep**, and see Claude's Vault cross-referenced against your issues.

- Design: [docs/DESIGN.md](docs/DESIGN.md)
- Ticket plan: [docs/TICKETS.md](docs/TICKETS.md)
- Mock-ups: [Dashboard Directions canvas](https://claude.ai/artifact/SzNjs9gbhmQAhr2DWwRcuY), page "Round 2 · techno", row D (Glass)

The dashboard itself is still being planned. The first piece works today without it:

- **[Sweep](skills/sweep/SKILL.md)** (#27), a Claude Code skill that inventories idle sessions on closed issues, stale worktrees and cargo caches, gives each one a safe / review / keep verdict with its evidence, and removes only the safe ones after re-checking them. Install it by copying `skills/sweep` to `~/.claude/skills/sweep`, then ask any session to "run sweep". Its plan matches [`result.schema.json`](skills/sweep/result.schema.json), which the Sweep panel (#28) will render.
