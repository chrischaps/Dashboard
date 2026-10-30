# Spike #186: where the GitHub calls come from, and what cuts them

2026-10-30 · Legion, Windows 11, Git Bash, `gh` signed in as chrischaps · run from the worktree
`signal-186-6072` of chrischaps/Dashboard, with the Signal on 4317 (built from `5282809`, before
#179's reserve) running throughout. [`github-calls-probe.mts`](github-calls-probe.mts) repeats
the measurements (run from `apps/signald`, where tsx is), and
[`github-hour-replay.mjs`](github-hour-replay.mjs) replays one hour of Signal's polling:

```
node --import tsx ../../docs/spikes/github-calls-probe.mts cost chrischaps/bridge chrischaps/dashboard
node --import tsx ../../docs/spikes/github-calls-probe.mts etag chrischaps/flint
node --import tsx ../../docs/spikes/github-calls-probe.mts watch chrischaps/flint 20
node --import tsx ../../docs/spikes/github-calls-probe.mts counters 10    # spends 40 points
node ../../docs/spikes/github-hour-replay.mjs
```

Every agent on every machine, and Signal, are the one GitHub user, so all of them draw on one
5,000-point GraphQL hour and one 5,000-request REST (core) hour. Today the GraphQL one runs out
and the REST one barely moves: 50 of 5,000 core used at 18:33, while agents were tripping over
GraphQL earlier in the day (`2026-10-30 Signal Shares One GitHub Hour` in the Vault).

## Answer: ask "did anything change?" over REST for free, and spend GraphQL only when it did

**Signal's poller is the biggest single spender of the GraphQL hour, and almost all of it buys
nothing.** The 17:00 UTC hour, replayed with the poller's rules against the minutes Signal's
event log recorded a change, had **425 polls costing 1,880 points, and 48 of those polls found a
change.** Each poll costs 4 points whatever the repo holds. A conditional REST request that
comes back `304 Not Modified` costs nothing, through `gh` too. So two ETag'd probes in front of
each poll (issues by update, Actions runs) take that hour to **81 polls and 368 points** (−80%).
Quiet repos can then be read every 5 minutes instead of every 15, so Signal gets cheaper and
fresher at once. That is the first follow-up,
[`etag-probes.md`](github-rate-limits-tickets/etag-probes.md).

The second, [`rest-reads.md`](github-rate-limits-tickets/rest-reads.md), moves the agents' own
reads (the skills and the habits they teach) to REST. It saves few points. What it buys is
that agents keep working when the GraphQL hour runs out, which is the failure Chris actually
sees.

This session was refused permission to file issues (both `gh api … /issues` and `gh issue
create`), so the tickets are in the PR. One command files both and links them from #186:

```
bash docs/spikes/github-rate-limits-tickets/file.sh
```

**Also found: GitHub charges each GraphQL request to one of two counters, and `gh api
rate_limit` reads the smaller.** It showed under a quarter of the account's real spend (below).
Signal was about 30 of the account's ~85 points a minute while this was measured.

Batching repos into one query, trimming the query, a shared cache across machines and webhooks
were all tried or priced, and none is worth doing beside those two (table below).

## Every call site

These tables come from reading the code. The REST/GraphQL split for `gh` subcommands is from
`GH_DEBUG=api`, which logs every request a `gh` command makes.

Buckets: **GraphQL** is the 5,000-point hour; **core** is REST's 5,000 requests; **git** is the
git protocol (`ls-remote`, `fetch`, `push`), which no API budget counts; **free** is
`GET /rate_limit` and conditional 304s.

### Signal (signald, always on)

| Call site | What | How often | Bucket | Cost |
| --- | --- | --- | --- | --- |
| `collectors/github.ts` poller, `REPO_QUERY` | open and recently closed issues, open and merged PRs, default branch CI | each repo: every minute while active (anything moved in the last hour, or CI/checks pending, or mergeability unknown), doubling to every 15 min when quiet. Here: 33 repos, ~6 active | GraphQL | **4 points a poll, for every repo** (measured below). ~30 a minute: 1,880 in the 17:00 hour; ~150 on each start |
| same, `epicQuery` | open epics' sub-issues and blockers | each poll of a repo with open epics (Dashboard, Flint) | GraphQL | 1–2 |
| same, `OPEN_PAGE_QUERY` | issues past the first 100 | repos with >100 open issues: none today | GraphQL | 1 a page |
| `collectors/claims.ts` | `git ls-remote` for `claim/issue-*` | every 25 s per repo using claims, every 10 min for the rest | git | 0 |
| same, `readHolder` / `claimComment` | a claim commit's author and time | once per new claim sha (cached) | core | 1–2 |
| `collectors/github/issue.ts` (Issue focus) | one issue's body, comments, links | when Chris opens it; cached on `updatedAt`, ≤10 min | GraphQL | ~1 |
| `collectors/github/pull.ts` (PR focus) | one PR in full, and its diff | when opened; cached ≤2 min, diff by head sha | GraphQL + core | ~1 + 1 |
| `routes/pr-actions.ts` | merge, update-branch, ready, close, comment; reviews | on Chris's click | GraphQL (`gh pr …`), core (reviews) | a few a click |
| `routes/request-work.ts` | `gh auth status` | when the Request pane opens (cached) | core | ≤1 |
| `collectors/github/quota.ts` (#181, PR #189, not merged) | `gh api rate_limit` | every minute | free | 0 |

### Agents and scripts (each session, on any machine)

| Call site | What | How often | Bucket | Cost |
| --- | --- | --- | --- | --- |
| SessionStart hook → `issue.sh reap` + `list` | claims, and the states of their issues | each session start | git + GraphQL | 2 (one batched `issue_states` each) |
| `issue.sh claim` | issue state, label, claim comment | once per claim | git + core | 3–4 |
| `issue.sh land` | find or open the PR (#180) | once per landing | git + core | 2 |
| `issue.sh merged` (release-claim workflow) | `gh pr view` | each PR merge | GraphQL, but the **workflow's own** `GITHUB_TOKEN` | 0 of Chris's |
| agents' own `gh issue view <n> --comments` | read an issue | most sessions, often more than once | GraphQL | **3** (3 requests, `GH_DEBUG=api`) |
| agents' `gh pr view` / `gh issue list` / `gh pr list` | | often | GraphQL | 2 / 1 / 1 per 100 |
| agents' `gh pr create`, `gh issue create/edit/close` | writes | per PR, per filing | GraphQL | a few each |
| `next-issue` skill | `issue list`, `pr list`, `issue view` | each pick-up | GraphQL | ~5 |
| `close-epic` skill | `issue view`, edits, close | each close-out | GraphQL + core | ~5–10 |
| `request-work/scripts/context.mjs` | `issue list` open (to 500) and closed (search) | each request | GraphQL | 2–6 |
| `request-work/scripts/file.mjs` | create issues, sub-issues, labels | each filing | core | a few per ticket |
| `decision-memo/scripts/context.mjs` | `issue view` per linked issue | each memo | GraphQL | 1 per issue |

A busy agent session spends roughly 10–30 GraphQL points. Signal spends that every minute.

## What was measured

**Points per poll follow the query's shape, not the repo.** `rateLimit(dryRun: true)` prices a
query without running it:

| Query | Points |
| --- | --- |
| `REPO_QUERY` for `chrischaps/bridge` (no issues, no PRs, no CI) | 4 |
| `REPO_QUERY` for Dashboard, Flint, Easel, Terrarium (busy) | 4 each |
| `REPO_QUERY` without the CI history (60 commits × 5 suites) | 3 |
| … without 99 of the 100 open issues, or the PR pages | 3 each |
| all five repos aliased into one query | 18 (against 20 as five) |

So 20 of Signal's 33 repos, which have never had an issue, a PR or a run, cost exactly what
Dashboard costs, and batching saves only GitHub's per-query rounding (10%).

**A 304 through `gh` is free.** `etag` mode, on Seoul and Flint (issues list and Actions runs),
Bridge (issues) and Seoul (events): each plain read moved core `used` by 1, and each
`If-None-Match` read came back `304 Not Modified` with `used` unchanged, twice in a row. The
same request asked again plainly returned the same ETag, so ETags are stable between changes.
Two things to know: `gh` exits 1 on a 304 (`gh: HTTP 304`), and, with no body, `gh api -i`
prints the headers with no blank line after them, so `parseGhOutput` reads `status: null`. The
probe pads the output; the probe ticket has to handle both.

**Changes are rare.** Signal's own event log (`~/.signal/signal.db`, kinds `issue.updated`,
`ci.runs`, `pr.*`) has, for today, at most 62 repo-minutes an hour with any change (00:00–18:30
UTC: 30, 41, **62**, 48, 28, 8, 1, 1, 1, 1, 16, 17, 33, 40, 40, 48, 19). Between 08:00 and 18:00
only 10 of 33 repos changed at all: Easel 49 minutes, Flint 48, Dashboard 42, Terrarium 28,
Marginalia 12, TheCapitol 6, Seoul 6, chaps-dev 3, Soba 2, flintkart 1.

**The probes, live.** `watch` mode ran the two probes on Flint and Dashboard once a minute from
18:32 to 18:52 UTC, with five agent sessions working. Both repos were active, so Signal polled
each one every minute.

| Repo | issues probe 200s | runs probe 200s | minutes with either |
| --- | --- | --- | --- |
| Dashboard (this spike's repo, 3 other sessions landing PRs) | 8 | 6 | 8 of 20 |
| Flint | 2 | 0 | 2 of 20 |

Signal spent 40 polls (160+ points) on these two repos in those 20 minutes. Probes would have
spent 10 polls. Of the 80 probes, 64 were free 304s and 16 were 200s, costing 1 core request
each.

**One hour replayed.** For the 17:00 UTC hour, the minutes with a change come from the event
log: Dashboard 14, Flint 13, Terrarium 16, Easel 3, chaps-dev 2. Marginalia had changed at 16:35,
so it was still active, and the other 27 repos were quiet. Run through the poller's rules (every
minute for an hour after a change, otherwise doubling to 15 minutes, a change minute always being
a poll), that hour is **425 polls and 1,880 points**, epics included, of which 48 polls found a
change. With the probes it is 48 polls on the changes plus 33 hourly safety polls: **81 polls,
368 points**. [`github-hour-replay.mjs`](github-hour-replay.mjs) is the replay. It agrees with the
~35 a minute measured from a cold start on the same day (Vault: `Signal Shares One GitHub Hour`).

**The account's spend, and GitHub's two counters.** `counters` mode sends real polls of the
empty Bridge repo (4 points each) and reads `X-RateLimit-Used` off each response:

```
header used, poll by poll: 465, 469, 473, 477, 142, 481, 146, 485, 489, 493
rate_limit used: 138 → 146 (+8)
```

Each request is charged to **one** of two counters. That run put eight on one and two on the
other, and each counter rose by exactly its own polls. `rate_limit` moved by 8: the two polls
that landed on the low counter. Three runs gave 13 high and 9 low in all. Sampled once a
minute from 18:34 to 18:46 UTC, while Signal and four other agent sessions on Legion worked, the
two counters rose at different rates:

| | 18:34:54 | 18:45:06 | per minute |
| --- | --- | --- | --- |
| high counter (response headers) | 242 | 966 | ~71 (~62 without this spike's own test polls) |
| low counter (`gh api rate_limit`) | 53 | 259 | ~20 |

So the account was spending roughly 80–90 points a minute, about 5,000 an hour across both
counters, and `rate_limit` showed under a quarter of it. The #181 note's puzzle ("the low one
can be smaller than Signal's own spend") is this: Signal's polls are split across both
counters, and `rate_limit` sees only one of them.

## The options

Estimated against the 17:00 UTC hour, replayed (33 repos, 425 polls, 1,880 points).

| Option | Saves an hour | Effort | Verdict |
| --- | --- | --- | --- |
| **ETag'd REST probes before each poll** (issues by `updated`, Actions runs); GraphQL only on a 200, on unknown mergeability, and hourly as a safety net | **~1,500 GraphQL** (17:00 replayed: 1,880 → 368; ~130 an idle hour, all safety polls); adds ~100 core for the 200s | medium | **Do it: [`etag-probes.md`](github-rate-limits-tickets/etag-probes.md)** |
| Agents and skills read over REST | ~50–150 GraphQL at peak (10–20 a session); and agents keep working when GraphQL is spent | low | **Do it: [`rest-reads.md`](github-rate-limits-tickets/rest-reads.md)** |
| Poll empty repos hourly instead of every 15 min | ~240 | very low | Subsumed by the probes' hourly safety poll; not worth a separate PR |
| Batch every repo into one GraphQL query | ~10% of the poll spend (rounding only) | medium (one failure fails all; per-repo schedules lost) | No |
| Trim the query: CI from REST runs, smaller pages | ~25% per poll | medium | Not now: with the probes there are few polls left to trim |
| Longer fixed intervals | linear, at the cost of a staler Field | trivial | No: the probes give more for nothing |
| Backoff on `X-RateLimit-Remaining` / `Retry-After` | stops the crash, not the spend | done | Already there: Signal's reserve and pacing (#179), `issue.sh` over REST (#180), the meter (#181) |
| `gh api --cache <ttl>` for scripts | a few per run | trivial | Folded into the REST ticket for scripts that read a list twice |
| One shared fetch across machines | one Signal's spend per extra machine running Signal | high (a server, auth) | No: with probes a Signal costs ~130–370 an hour, so a second one is affordable |
| Webhooks instead of polling | nearly all | high: a public endpoint or `gh webhook forward` (one forwarder per repo, admin hooks on 33 repos), and polling still needed as a fallback | No: the probes get most of it with no infrastructure |

## Not answered here

- Whether Signal runs all day on more than one machine (MSI ran a test signald for #131). Each
  one doubles the poller's spend today. With the probes it matters much less. [H]
- How GitHub picks the counter for each request, and whether a request fails when *its* counter
  is spent or only when both are. This spike's own polls split about evenly (13 to 9), while the
  account's background traffic rose four times faster on the high counter: perhaps another
  machine's traffic, or Signal's, lands mostly there. If a failure follows the request's
  counter, the account fails intermittently once the busy counter is spent. That would fit the
  scattered agent failures on the morning of 2026-10-30.
- #181's meter (PR #189) keeps a window's highest reading. That is close to "how near the busy
  counter is to failing", but it undercounts the account's total, which is the sum. Signal's own
  share, summed from `rateLimit.cost`, is right either way.
