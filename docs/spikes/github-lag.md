# Spike #267: how far Signal lags GitHub, the targets, and webhooks weighed for latency

2026-11-05 · MSI, Windows 11, Git Bash, `gh` signed in as chrischaps · run from the worktree
`signal-267-408b` of chrischaps/Dashboard. Data: a copy of MSI's `~/.signal/signal.db`, 10,082
events from 2026-10-30 15:46 to 2026-11-05 19:51 UTC: three working days (30 Oct, 31 Oct, 5 Nov)
and two short ones (1 Nov, 4 Nov). Signal was off from 1 Nov 03:40 to 4 Nov 21:35, and MSI slept
most nights. Two scripts repeat it:

```
cp ~/.signal/signal.db* /tmp/sig/                                  # a copy: Signal keeps writing
node docs/spikes/github-lag.mjs --db /tmp/sig/signal.db --checks   # the tables below
node docs/spikes/github-lag.mjs --db /tmp/sig/signal.db --since 2026-10-31T12:00 --until 2026-11-01T06:00
node docs/spikes/github-lag-probe.mjs chrischaps/dashboard 267 5   # live: REST and events API
node docs/spikes/github-lag-probe.mjs chrischaps/dashboard 267 5 --hook   # + a webhook's delivery time
```

`--checks` reads each PR head's check runs once (1 core request each, cached) to time `pr.checks`.
The probe posts a comment on the issue, times it, and deletes it.

**Live since #275:** signald keeps these samples as it runs (`apps/signald/src/store/lag.ts`, the
same rules but `pr.checks`), serves an hour and a day of them at `GET /api/github/lag`, and the
Board's GitHub health line says "behind by ~40 s (p90 1.6 min)", amber when a target below is
missed. `pnpm --filter @signal/signald lag-replay --db <copy> --spike <github-lag.mjs --json>
--until <time>` replays a log through the meter and prints it beside this script's hour.

## Answer

**Signal lags GitHub by about 40 seconds at the median and 1–2 minutes at p90, in an active repo,
whoever made the change. The long waits are quiet repos and a tail of 10–35 minutes, and none of
it depends on where the change came from.** The lag is the poll interval and nothing else: an
active repo is read every minute, so a change waits half of that on average plus the read itself
(p50 36–47 s for every GitHub kind). Claims, read with `git ls-remote` every 25 s, show the same
thing at a shorter interval: p50 17 s, p90 27 s, max 43 s. A merge through Signal's own Merge
button, which asks for a read at once (#228), is seen in 3–4 s.

Because an agent on this machine waits exactly as long as an agent on Legion or Chris on
github.com, **one layer can't fix it all.** The changes this machine makes (its agents' PRs,
pushes, claims and comments, 147 of the 1,255 samples here, more on a day of local work) can be
seen within seconds by a local trigger (#269). The rest need a cheaper "did anything change?"
asked more often (#268, then #274), which gets them to about a minute. Webhooks
would take those from about a minute to a few seconds, but **don't build them now**: the gain
is 30–60 s on remote changes, and the cost is a public endpoint on a daemon that can start
agents, or 34 forwarders. Revisit when the lag meter (#275) shows the other layers
missing their targets.

## What was measured

Each sample is one row of the `event` table, `at` (when Signal saw it) minus the time GitHub
gives for the change:

| Kind | GitHub's time | Notes |
| --- | --- | --- |
| `pr.opened` | `createdAt` | |
| `pr.merged` | `mergedAt` | |
| `pr.checks` | the latest `completed_at` of the head commit's check runs (`--checks`) | |
| `ci.started`, `ci.finished` | a run's `createdAt`, or `updatedAt` when it changed status | from `ci.runs`, diffed against the previous event |
| `claim.taken` | the claim commit's time | the claimant's clock; a few samples are 1–5 s negative |
| `issue.filed`, `.claimed`, `.closed`, `.edited` | the issue's `updatedAt`, when it moved | from `issue.updated`; split by what changed. An event where `updatedAt` didn't move (Signal folding in its own claims) isn't a GitHub change and is skipped |

**Active or quiet** is Signal's own rule, rebuilt from the log: active when Signal had seen a
GitHub change in that repo in the hour before this one. **Source** is read off the event: the
machine prefix of a claim's holder (`MSI-…` is this machine, `LEGION-…` elsewhere); for a PR, the
holder of the claim on the issue it closes (a chore PR with no claim is "machine unknown");
merges and the issue closes they cause are Chris; CI is GitHub itself; an issue filed with the
`requested` label came through Request Work.

**Dropped: 187 of 1,442.** 134 changes happened while Signal was off or MSI asleep and were seen
on its first reads after a start (a start is a quota reading of "Signal's 0" in the middle of
GitHub's hour, or the first after more than 70 minutes without one; 22 of them). Without that
filter those read as 50–88-minute "lags", for example Flint's 15:12 merges seen at 16:41 when MSI
woke. The other 53 were over 2 hours (first reads of newly tracked repos) or under −5 s (clock
skew).

### By kind, active and quiet

| | n | p50 | p90 | max |
| --- | --- | --- | --- | --- |
| `pr.opened` · active | 137 | 39 s | 1.9 min | 15.0 min |
| `pr.opened` · quiet | 6 | 2.7 min | 13.6 min | 13.6 min |
| `pr.merged` · active | 130 | 36 s | 1.6 min | 35.4 min |
| `pr.merged` · quiet | 4 | 16 s | 64 s | 64 s |
| `pr.checks` · active | 68 | 42 s | 80 s | 11.2 min |
| `ci.started` · active | 137 | 28 s | 64 s | 35.4 min |
| `ci.finished` · active | 173 | 43 s | 80 s | 14.9 min |
| `ci.finished` · quiet | 1 | 25 s | 25 s | 25 s |
| `claim.taken` · active | 102 | 17 s | 27 s | 43 s |
| `claim.taken` · quiet | 11 | 17 s | 20 s | 29 s |
| `issue.filed` · active | 91 | 13 s | 52 s | 75 s |
| `issue.filed` · quiet | 31 | 1.5 min | 8.2 min | 10.5 min |
| `issue.claimed` · active | 60 | 45 s | 10.6 min | 35.6 min |
| `issue.claimed` · quiet | 8 | 6.4 min | 9.7 min | 9.7 min |
| `issue.closed` · active | 109 | 39 s | 84 s | 30.9 min |
| `issue.closed` · quiet | 2 | 3 s | 69 s | 69 s |
| `issue.edited` · active | 176 | 46 s | 64 s | 35.4 min |
| `issue.edited` · quiet | 9 | 62 s | 11.8 min | 11.8 min |

**Quiet changes are rare in this log, 92 of 1,255 (7%).** Agents keep five repos busy (Flint 44%
of the samples, Dashboard 30%, FlintKart 9%, Terrarium 8%, Easel 6%: 97% between them), so
nearly every change lands in a repo that changed in the last hour. The quiet ones are the first
change of a burst, which is where the wait hurts most: a PR or an issue in a repo nobody touched
for an hour waits 1.5–14 minutes. `issue.filed` reads fast when active (13 s) because Request
Work files in bursts, one ticket a few seconds after another.

**The tail in active repos is pacing, not the schedule.** All seven samples over 20 minutes come
from two stretches, and each one ended seconds after GitHub's hour reset: Terrarium on 31 Oct,
changed from 18:02 and read at 18:37:41, with the quota hour starting again at 18:37:43; and
Dashboard#205, claimed at 03:57 and read at 04:33:27, with the reset at 04:33:30. A paced repo
waits for the reset, which is #265. #265 found the same thing on Legion on 5 Nov: chrischaps/Flint#245, opened at
18:09:27, took 17.5 minutes to reach Legion's Board. **MSI's Signal saw that same PR at 18:10:01,
34 s.** Two Signals, the same PR, a 30-fold difference: each machine paces on its own view of
the shared hour.

### Share seen within

| | n | 10 s | 30 s | 1 min | 5 min |
| --- | --- | --- | --- | --- | --- |
| `pr.opened` | 143 | 8% | 38% | 80% | 92% |
| `pr.merged` | 134 | 17% | 42% | 75% | 94% |
| `pr.checks` | 68 | 6% | 32% | 78% | 94% |
| `ci.started` | 137 | 24% | 53% | 80% | 98% |
| `ci.finished` | 174 | 14% | 35% | 79% | 95% |
| `claim.taken` | 113 | 24% | 96% | 100% | 100% |
| `issue.filed` | 122 | 39% | 65% | 76% | 94% |
| `issue.claimed` | 68 | 15% | 32% | 69% | 79% |
| `issue.closed` | 111 | 23% | 41% | 77% | 95% |
| `issue.edited` | 185 | 7% | 31% | 79% | 94% |

19 of the 134 merges were seen within 8 s: those are Signal's Merge button and its #228 refresh.

### By source

| | n | p50 | p90 | max |
| --- | --- | --- | --- | --- |
| agent here (MSI) · active | 147 | 24 s | 1.9 min | 35.6 min |
| agent here · quiet | 4 | 17 s | 7.8 min | 7.8 min |
| agent elsewhere (Legion) · active | 106 | 25 s | 61 s | 14.4 min |
| agent elsewhere · quiet | 18 | 33 s | 9.7 min | 12.5 min |
| agent, machine unknown (chore PRs) · active | 46 | 40 s | 2.4 min | 14.3 min |
| Chris (merges) · active | 130 | 36 s | 1.6 min | 35.4 min |
| Chris (the issue closes merges cause) · active | 109 | 39 s | 84 s | 30.9 min |
| GitHub (CI) · active | 378 | 37 s | 72 s | 35.4 min |
| Request Work · active | 73 | 10 s | 43 s | 75 s |
| Request Work · quiet | 24 | 85 s | 1.8 min | 10.5 min |
| agent or Chris (other issue edits) · active | 194 | 46 s | 64 s | 35.4 min |

"Agent here" and "agent elsewhere" read alike (24 s and 25 s) because claims are a large part of
both. Taking PR opens alone: here p50 41 s, p90 2.0 min; elsewhere 35 s and 69 s.

### The day's activity, to read the lag beside

| Day (UTC) | samples | repos changed | active share | p50 | p90 |
| --- | --- | --- | --- | --- | --- |
| 30 Oct (from 15:46) | 369 | 7 | 93% | 42 s | 66 s |
| 31 Oct, the busiest | 684 | 10 | 95% | 34 s | 2.4 min |
| 1 Nov (to 03:40) | 86 | 2 | 100% | 22 s | 60 s |
| 4 Nov (from 21:35) | 7 | 3 | 71% | 29 s | 72 s |
| 5 Nov (16:40 on; MSI slept the morning) | 109 | 3 | 90% | 25 s | 4.7 min |

31 Oct alone (12:00 to 06:00 UTC, 582 samples) gives the same picture: `pr.opened` 35 s / 1.9
min, `pr.merged` 34 s / 4.8 min, `claim.taken` 17 s / 27 s.

## The repo events API, and GitHub's own delay

`github-lag-probe.mjs` posted five comments on #267 (deleted after) and, every 2 s, asked the
issue (`repos/{r}/issues/{n}`) and the repo's events (`repos/{r}/events`), each with the ETag
it last returned:

| trial | comment created | issue `updated_at` moved | `IssueCommentEvent` listed |
| --- | --- | --- | --- |
| 1 | 20:00:13 | 3.0 s | 4.4 s |
| 2 | 20:00:38 | 2.9 s | 4.3 s |
| 3 | 20:01:03 | 3.3 s | 4.8 s |
| 4 | 20:01:28 | 3.1 s | 4.6 s |
| 5 | 20:01:52 | 2.7 s | 4.2 s |

Both were there on the **first** check each time (the times are the 2 s wait plus one or two
`gh` calls of about 1 s each). So GitHub's own delay is under 3 s for either, and the events API
doesn't trail here, although GitHub's docs allow it 30 s to 6 h. It also answers
`X-Poll-Interval: 60`: GitHub asks for no more than one read a minute per repo. A 304 is free on
both (#186 measured that on `repos/{r}/events` too).

**So the events API is a fine middle ground, and no better than #268's probes.** One request
covers issues, PRs, comments, pushes and branch creation (claims) at once, but not Actions runs
or check runs, so a runs probe is needed anyway. #268's `issues?sort=updated` probe sees the same
changes through `updated_at` (a PR is an issue there). Either way the gain for latency doesn't
come from which probe: it comes from **how often a free probe can be asked**. At one probe a
minute per repo, every repo, quiet or not, is seen within about a minute: active-repo latency for
the 7% of changes that wait 1.5–14 minutes today. That is #274.

## Webhooks, priced for latency

A webhook would bring a remote change (Legion's agents, Chris on github.com, CI) from about a
minute to a few seconds: GitHub dispatches within seconds of the change (its delay above was under
3 s), plus the hop. **The webhook's own delivery time wasn't measured:** this session was refused
both installing `gh webhook forward` (third-party code) and creating a test hook on the repo (an
account change). `--hook` does it with nothing installed and nothing leaving GitHub: a temporary
repo hook aimed at an unresolvable `.invalid` host, whose delivery log still records when GitHub
tried; it's deleted at the end. Chris can run it in a minute if the number is wanted.

| Route | Setup | Security surface | When it's down | Latency |
| --- | --- | --- | --- | --- |
| **`gh webhook forward`** (the `cli/gh-webhook` extension) | install the extension; admin on each repo (Chris has it); **one long-running forwarder per repo**, 34 of them, each making a repo hook that's deleted when it exits | no inbound port: it's an outbound connection to GitHub's relay. But it's a beta extension running as Chris's `gh` token | events while it's down are lost, not queued, so polling stays; a forwarder runs on one machine, so the other machine's Signal still polls | seconds |
| **A public endpoint through Tailscale Funnel**, beside the tailnet-only remote listener (#247, #253) | Funnel on a port of its own (443, 8443 or 10000) to a new listener that only verifies GitHub's HMAC and calls `github.refresh(projectId)`; a hook on each repo (34 API calls, again per machine), or a GitHub App installed on all of them | **the public internet reaches the machine running a daemon that can start agents and delete worktrees** (`apps/signald/src/security.ts`). The listener must trust nothing in a payload but its repo name, and do nothing but ask for a read | GitHub doesn't retry a failed delivery (redelivery is by hand), so polling stays; a sleeping laptop misses them all | seconds |
| **Only the busy repos** (the second route for Flint and Dashboard, 74% of the changes here; with FlintKart, Terrarium and Easel, 97%) | as above, 2–5 hooks per machine | the same public listener | the same | seconds for 74–97% of changes; the rest as polled |
| **No webhooks:** #265 + #268 + a probe every minute + #269 | none new | none new | polling *is* the fallback | ~seconds for this machine's changes, ≤ ~1 min (p90 ~90 s) for the rest |

**Verdict: don't, for now.** With the layers this epic already has, the remote changes webhooks
would speed up are at about a minute. Taking them to a few seconds means opening the machine to
the internet, or keeping 34 forwarders alive that lose events silently while they're down, and
polling stays as the fallback either way. **Reopen it** when the lag meter shows changes made
elsewhere missing their 90 s target after #268 and the every-minute probe land, or if Chris wants
seconds for his own clicks on github.com. Then the busy-repos route is the one: two hooks, the
Funnel listener built as the risk table in #267 says (HMAC checked, its own listener, it can only
ask for a read). No ticket is filed for it.

## Targets, and which layer meets each

Measured on the lag meter (#275) over a working hour, while Signal runs. Today's
numbers are MSI's, all repos.

| Source | Target | Today | Met by |
| --- | --- | --- | --- |
| **An agent on this machine**: a PR opened, a push, a comment or label | in Review / on the Field **within 30 s, p90** (p50 under 10 s) | PR opened: 41 s p50, 2.0 min p90, 15 min max; 38% within 30 s | **#269**: the push and the session settling ask for a read. Its own done-when is the same 30 s |
| **A merge or close through Signal's buttons** | within 5 s | 3–4 s (19 of 134 merges were within 8 s) | met by #228 |
| **A claim, from any machine** | within 30 s, p90 | 17 s p50, 27 s p90, 43 s max | met by the claims collector (`ls-remote` every 25 s) |
| **An agent elsewhere, Chris on github.com, CI**, in an **active** repo | **within 90 s, p90** | 36–47 s p50, 61 s–2.4 min p90 | met by the active schedule today; **#268** keeps it there while spending far less, which keeps pacing (the tail) away |
| The same, in a **quiet** repo | **within 90 s, p90** (the same as active) | 1.5–6 min p50, up to 14 min | **#268** (free probes) **+ the every-minute probe** (#274). #268 alone, at its 5-minute quiet wait, gives ≤ 5 min |
| **Anything, any repo, while Signal runs** | **never over 15 min** | max 35 min (pacing) | **#265**: a paced wait is capped at the quiet wait |
| Shown on the running Board | the numbers above, live | not shown anywhere | **the lag meter** (#275) |

## After the layers (#266 close-out, 2026-11-06)

Every layer above landed on 5 Nov (#265 20:30, #269 21:39, #268 22:13, #274 23:18, #275 02:26
UTC). The same script and the meter's replay (`lag-replay`, 0.0 s apart on every source) over a
copy of MSI's `signal.db`, from #274's merge to 02:28 UTC on 6 Nov:

| Source | Target | Before (spike, 30 Oct – 5 Nov) | After (23:20 – 02:28, 23 samples) |
| --- | --- | --- | --- |
| An agent here | 30 s p90 | 41 s p50, 2.0 min p90 | 14 s p50, 16 s p90 |
| An agent elsewhere | 90 s p90 | 36–47 s p50, up to 2.4 min p90 | 26 s p50, 42 s max |
| Chris (merges) | 90 s p90 | | 33 s p50, 53 s p90 |
| CI | 90 s p90 | | 8 s p50, 16 s p90 |
| Other issue edits | 90 s p90 | | 19 s p50, 60 s max |
| Anything | never over 15 min | max 35 min | **max 60 s** |

The sample is thin: an evening, MSI's signald restarted 26 times by agents, and no source reached
the meter's 5 samples in any one hour. Quiet repos had two samples, 16 s and 42 s (before: 1.5–14
min).

**The live trial** is the case the epic was filed for: an agent here opens a PR. The close-out
pushed `close-out/epic-266` at 02:32:02 and opened PR #285 at 02:32:07 (GitHub's `createdAt`). The
push asked for a read (#269: `github: reading chrischaps/dashboard now (push)`), and the read 20 s
later found the PR. MSI's running signald had it at 02:32:26 (**19 s**), a second signald built
from main at 02:32:28.5 (**21.5 s**), both inside the 30 s target. The project page's source line
then read "GitHub 10 s · behind by ~21 s (p90 42 s)".

The meter tagged that sample `unknown`, not `here`: the branch had no claim, and the meter reads
"here" off a claim. A chore PR from this machine therefore counts against the 90 s target, not 30.

## Follow-ups (sub-issues of #266)

1. **#274**, [`every-minute-probe.md`](github-lag-tickets/every-minute-probe.md): once a probe is free, probe
   every repo every minute, quiet or not, so a quiet repo is as fresh as an active one. Depends on
   #268.
2. **#275**, [`lag-meter.md`](github-lag-tickets/lag-meter.md): Signal measures its own lag the way this
   script does, for every GitHub event, and shows p50/p90 per source on the Board, so the targets
   above are checked on the running system, which the epic's done-when asks for.

## Not answered here

- **Legion's numbers.** This is MSI's Signal only. #265's Flint#245 shows Legion lagged 30 times
  more on the same PR that afternoon. Run `node docs/spikes/github-lag.mjs --checks` on Legion
  (against a copy of its `signal.db`) to compare. [H]
- **A webhook's delivery time,** as above: `github-lag-probe.mjs … --hook`, by Chris. [H]
- **Who merged:** GitHub names chrischaps for every merge, so a merge through Signal and one on
  github.com can't be told apart except by how fast Signal saw it.
- **The tail's causes in full.** The 30–35-minute samples end at a quota reset; the 10–15-minute
  ones in active repos are probably pacing too, but the log doesn't record each repo's interval.
