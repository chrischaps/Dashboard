Epic #266 is done when the targets spike #267 set are met and shown on the running Board. Today nothing in Signal shows how far it trails GitHub: the spike had to rebuild it after the fact from `signal.db` (`docs/spikes/github-lag.mjs`). Source health says GitHub "reads" as long as its best repo does, so the Board looks current while a PR waiting on Chris is 17 minutes behind (#265). Signal can measure its own lag as it goes: nearly every GitHub event already carries GitHub's time for the change, and the store knows when it saw it.

### Scope
- In the store (`apps/signald/src/store/store.ts`), when a GitHub-sourced event is applied, record its lag: `at` minus GitHub's time, using the same rules as `docs/spikes/github-lag.mjs` (`pr.opened` → `createdAt`, `pr.merged` → `mergedAt`, an issue whose `updatedAt` moved, a run that changed status, a claim commit's time). Skip a change from before Signal's start that its first read finds: that is time Signal was off, and the spike's numbers read 50–88 minutes without that rule.
- Tag each sample with its source as the script does: this machine's agent (a claim held by this host), another machine's, Chris (a merge), CI, Request Work.
- Keep a rolling window (an hour and a day) in memory, and serve p50, p90 and max per source at `GET /api/github/lag` (token-guarded like the rest of `/api`).
- Show it on the Board: GitHub's source health line gets "behind by ~40 s (p90 1.6 min)", and turns to a warning when a target in `docs/spikes/github-lag.md` is missed over the last hour. Hovering it lists each source against its target.

### Done when
- [ ] Every GitHub event kind the spike measured gets a lag sample, and a change from before a start doesn't (tests)
- [ ] `/api/github/lag` gives p50/p90/max per source; the numbers match `node docs/spikes/github-lag.mjs` over the same hour of a real `signal.db` to within a second
- [ ] The Board's GitHub health line shows the lag and warns when a target is missed (a screenshot of the running Board)
- [ ] The change is presented (an Artifact page that shows it) and a Vault note is written

### Depends on
Nothing. Part of #266. It's how #268, #269 and the every-minute probe are checked against their targets.

### Risks
| Risk | Likelihood | Mitigation |
|---|---|---|
| A wrong GitHub time makes a lag look worse than it is (a claim's clock skew, a run's `updatedAt` that isn't its finish) | medium | Clamp small negatives to 0, drop over 2 h, and keep the script's rules in one place with tests from the spike's samples |
| The warning nags during a known pause (#179) | medium | A pause is already said in health; the lag line defers to it |

### Sizing
**Impact: high.** It turns the epic's targets into something the running Board checks every hour, and it would have shown #265 the afternoon it happened. **Complexity: medium.** A sample per event in the store, a rolling window, one route and a health line.
