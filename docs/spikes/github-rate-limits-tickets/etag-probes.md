Spike #186 found that nearly all of Signal's GitHub spend goes on polls that come back unchanged. Each repo poll (`REPO_QUERY`) costs 4 GraphQL points whatever the repo holds: `chrischaps/bridge`, empty, costs the same as Dashboard, because GitHub prices the page sizes asked for, not the rows returned. The 17:00 UTC hour on 2026-10-30, replayed with the poller's rules over 33 repos, was 425 polls and 1,880 points, and only 48 of those polls found a change. A conditional REST request that comes back `304 Not Modified` costs nothing: measured through `gh`, core `used` didn't move across two 304s and moved by one on each 200. So Signal can ask cheaply whether anything moved, and spend GraphQL only when it did. The report is `docs/spikes/github-rate-limits.md`, and `docs/spikes/github-calls-probe.mts` repeats the measurements.

### Scope
- Before each repo's GraphQL poll, send two conditional REST probes with the ETag each one last returned: `repos/{id}/issues?state=all&sort=updated&direction=desc&per_page=1`, which moves on any issue or PR edit, comment, label, close or merge, and `repos/{id}/actions/runs?per_page=5`, which moves when a run starts or changes status. If both say 304, skip the poll and keep the repo's schedule.
- Poll anyway when a 304 can't be trusted. That means the first poll after a start, a repo with a PR whose mergeability is `unknown` (GitHub works that out without bumping anything), and a safety poll once an hour per repo.
- Make `parseGhOutput` read a 304. With no body, `gh api -i` prints the headers with no blank line after them, and today the parser returns `status: null`. `gh` also exits 1 on a 304 (`gh: HTTP 304`), so the probe must count that as "unchanged", not as a failure.
- With probes free, a quiet repo can wait at most 5 minutes instead of 15. Signal gets fresher as well as cheaper.
- Keep the ETags in memory only; a restart probes plainly once.
- The meter (#181) and the reserve and pacing (#179) keep working on the GraphQL that remains. Probes that came back 200 show up under REST.

### Done when
- [ ] A repo that hasn't changed costs no GraphQL points between safety polls (a test with recorded 304s, and a run against real `gh` showing `rateLimit.cost` summed to 0 for an untouched repo over 10 minutes).
- [ ] A comment, a label, a close, a merged PR and a finished CI run each reach the Field within one poll interval, as they do today (tests with a fake `gh` that returns 200 with a new ETag).
- [ ] A PR left with `mergeable: UNKNOWN` after a merge is polled again until it settles.
- [ ] Signal's GraphQL spend over a working hour drops by at least 70% against today's ~1,900 (the replay puts it near 370). Measure it as the sum of its queries' `rateLimit.cost`, which #181 tracks, not with `gh api rate_limit`: that reads only one of GitHub's two counters, and the spike found it shows about a fifth of the real spend.
- [ ] The change is presented (an Artifact page that shows it) and a Vault note is written

### Depends on
Nothing. #181's meter makes the drop easy to see, but this doesn't need it.

### Risks
| Risk | Likelihood | Mitigation |
|---|---|---|
| A change that bumps neither probe is missed: blockedBy edits, sub-issue counts, a check from a non-Actions app. | medium | The hourly safety poll catches it. The spike's watch logged every change against the probes; widen them if one slips through. |
| Secondary rate limits count 304s, so about 70 probes a minute across 33 repos trips one. | low | Probes go one repo at a time behind the existing concurrency of 4. Back off on `Retry-After`, as the poller already does. |
| The runs list is newest first, so an older run that finishes beyond the fifth isn't seen. | low | `per_page=5`, plus the existing rule that a pending CI run or PR check keeps the repo active. |

### Sizing
**Impact: high.** It cuts Signal's spend by about 80% and frees about 1,500 points of the shared hour for agents, nearly a third of it. A busy morning stops running dry, and Signal reads quiet repos 3× more often. **Complexity: medium.** One collector change with a new probe step, a parser fix and tests. The poller's schedule, pacing and diff stay as they are.
