Spike #186: when the GraphQL hour runs out, agents stop, because the `gh` commands they reach for first all spend it. `gh issue view <n> --comments` makes 3 GraphQL requests, `gh pr view` makes 2, and `gh issue list` and `gh pr list` 1 each per 100 (counted with `GH_DEBUG=api`). REST has its own budget, and it's barely touched: 50 of 5,000 used at 18:33 UTC on 2026-10-30, with five agents and Signal at work. `scripts/issue.sh` already moved to REST (#180). The skills and the habits they teach haven't. The report is `docs/spikes/github-rate-limits.md`.

### Scope
- In the skills this repo carries (`next-issue`, `close-epic`, `request-work`, `decision-memo`), read GitHub with `gh api` over REST. Use `repos/{owner}/{repo}/issues/<n>` plus `/comments` for an issue, `issues?state=open&per_page=100` for lists (filtering PRs out with `select(.pull_request | not)`), and `pulls?state=open` for PRs. Change them at their source, `skills/setup-claims/kit` for the vendored ones, then reinstall.
- `skills/request-work/scripts/context.mjs` and `skills/decision-memo/scripts/context.mjs`: the same reads over REST, with `gh api --cache 60s` where a skill asks for the same list twice in a run.
- A short "Reading GitHub" note in CLAUDE.md under Claiming issues: prefer `gh api` reads, why, and the GraphQL-only exceptions (`gh pr merge`, `gh pr create` when REST isn't enough).
- Writes that are GraphQL by nature (merge, ready, update-branch) stay as they are.

### Done when
- [ ] A `next-issue` pass from start to claim makes no GraphQL request (`GH_DEBUG=api` shows only REST, besides `issue.sh`'s one batched `issue_states`).
- [ ] With GraphQL spent (simulated with a fake `gh`, or for real), `request-work`'s context script still returns the open and recent issues.
- [ ] CLAUDE.md says which reads to use, and the vendored kit carries the same change.
- [ ] The change is presented (an Artifact page that shows it) and a Vault note is written

### Depends on
Nothing.

### Risks
| Risk | Likelihood | Mitigation |
|---|---|---|
| REST lists PRs among issues, so a skill counts a PR as an issue. | medium | Filter on `.pull_request` everywhere a list is read; a test fixture with one PR in the list. |
| Agents keep using `gh issue view` from habit, whatever the skills say. | medium | The CLAUDE.md line, plus the ETag ticket, which takes most of the pressure off the GraphQL hour anyway. |

### Sizing
**Impact: medium.** It saves only about 10–20 points per session, but agents can now keep reading and claiming when the GraphQL hour is gone. **Complexity: low.** Mechanical changes to four skills and one doc note.
