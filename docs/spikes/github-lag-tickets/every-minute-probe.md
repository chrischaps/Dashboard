Spike #267 measured Signal's lag behind GitHub from MSI's event log (`docs/spikes/github-lag.md`). In an active repo a change is seen in about 40 s at the median and 1–2 minutes at p90, because an active repo is read every minute. A change in a quiet repo (the first change of a burst, the one Chris is most likely waiting on) waits 1.5–14 minutes, because a quiet repo's wait doubles to 15 minutes to save GraphQL points. #268 makes "did anything change?" free with ETag'd REST probes and lowers the quiet wait to 5 minutes. Once a probe is free there's no reason to wait at all: probing every repo every minute makes a quiet repo exactly as fresh as an active one, which is the spike's 90 s target for changes made elsewhere.

### Scope
- In `apps/signald/src/collectors/github.ts`, once #268's probes are in: probe every repo every 60 s, active or quiet. GitHub's `X-Poll-Interval: 60` (the spike saw it on `repos/{r}/events`) is the floor; honour a larger one if GitHub ever sends it.
- Spend GraphQL as #268 does: only on a 200, on unknown mergeability, and on the hourly safety poll. The quiet doubling then governs only the safety poll, not the probe.
- About 34 repos × 2 probes is ~70 requests a minute, nearly all free 304s. Keep them behind the poller's concurrency, back off on `Retry-After` and a secondary rate limit, and say so in source health if probes are being refused.
- A probe that fails (network, 5xx) falls back to the schedule #268 leaves, never to silence.

### Done when
- [ ] A change in a repo quiet for over an hour is on the Field within 90 s (a test with a fake `gh`, and one real run: comment on a quiet repo's issue and time it)
- [ ] An untouched repo still costs no GraphQL between safety polls
- [ ] A secondary rate limit backs the probes off and shows in source health (a test)
- [ ] `node docs/spikes/github-lag.mjs` over a working day after it lands shows quiet-repo p90 within 90 s
- [ ] The change is presented (an Artifact page that shows it) and a Vault note is written

### Depends on
#268. Part of #266.

### Risks
| Risk | Likelihood | Mitigation |
|---|---|---|
| ~70 requests a minute trips GitHub's secondary rate limit, though 304s are free against the primary | low | Concurrency, `Retry-After`, and the fallback to #268's schedule; measure the 403s in the first day |
| Two Signals (MSI and Legion) double the probes | medium | Still free; the secondary limit is per user, so keep the backoff shared-safe and log it |

### Sizing
**Impact: medium.** Only 7% of the spike's changes were in a quiet repo, but they're the ones that wait 1.5–14 minutes today. **Complexity: low.** A schedule change on top of #268, and tests.
