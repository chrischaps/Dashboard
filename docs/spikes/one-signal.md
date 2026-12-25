# Spike #251: one Signal for the laptop, the desktop and the phone?

2026-11-05 · MSI (the desktop), Windows 11, Git Bash, `gh` signed in as chrischaps · run from the
worktree `signal-251-b611` of chrischaps/Dashboard, against MSI's Signal on 4317 (built from
`58b15ce`, with #268's probes) while Legion's Signal (the laptop) was awake and polling too.
Three scripts repeat it:

```
node docs/spikes/one-signal-snapshot.mjs                         # what a snapshot holds, local or shared
cp ~/.signal/signal.db* /tmp/sig/                                 # a copy: Signal keeps writing
node docs/spikes/one-signal-events.mjs /tmp/sig/signal.db         # the event log, local or shared
node docs/spikes/one-signal-spend.mjs --minutes 60 --out spend.jsonl   # GitHub, a reading a minute
node docs/spikes/one-signal-spend.mjs --report spend.jsonl
```

## Answer: stay separate, and let the phone be the place where the two meet

**Keep one Signal per machine (shape d).** The switcher from #248 is already the cheapest
working form of "one Signal": the phone holds both pairings and asks each machine directly.
If switching chafes once Chris has lived with it, the next step is the phone merging the two
(shape e, below), not a server that merges them.

Three measurements decide it:

1. **What moves is local.** A snapshot is 58% shared by bytes (the Vault index and GitHub's
   issues and PRs are big), but **181 of its 200 Stream rows and 79% of the 10,194 events in
   six days of MSI's log come from this machine alone**: sessions, skill runs, worktrees, usage.
   A hub can't see any of that without a program on each machine reporting it, so every shape
   that merges is "a hub plus agents", and the agents carry most of the traffic.
2. **No machine is always awake.** MSI's Signal, the desktop and the likelier hub, was dark for
   **114 of the last 146 hours (78%)**. Leaving out the 90-hour long weekend, it was still dark
   24 of 56 hours (43%), most nights and one morning. A hub on MSI would leave the phone with *nothing* for most of a week,
   where today Legion's Signal still answers. Only a new always-on box fixes that, and even
   it can show only the shared part while the machines sleep.
3. **The saving is one Signal's GitHub spend, and it is small now.** For an hour of two Signals
   (22:22–23:28 UTC), MSI's Signal spent **111 points, about 100 an hour, 2% of the account's
   5,000.** The whole account spent about 2,440 an hour across GitHub's two counters. A second,
   current Signal adds one more of those ~100–220 (#268 measured 222 on a busy hour). The other
   ~2,200 an hour were Legion's Signal and the agent sessions, which no hub would touch.

So a hub would save little, cost a new protocol, a machine column through the store and most
of the UI, and a new kind of power on the tailnet, and on most days it would be asleep.

## The shapes

| Shape | What runs where | When the hub sleeps | Saves | Trust | Cost |
| --- | --- | --- | --- | --- | --- |
| **(a) Hub + thin agent** | MSI runs Signal; Legion runs an agent that reports sessions, worktrees, disk, runs and takes launch, pause, stop and Sweep | **The phone sees nothing from either machine**, though Legion is awake. MSI was dark 78% of the week | one Signal's GitHub spend; one Vault index | the hub holds a credential that starts agents and deletes worktrees on Legion: what #248 avoided by design | high: an agent protocol for 9 local slices and ~23 local actions, a `machine` key in 7 tables, the UI's local views (sessions in 17 files, runs in 22, worktrees in 9) learning a machine |
| **(b) Both full, one aggregates** | each Signal as today; one also subscribes to the other's `/events` and shows both | the other is still a whole Signal, so the switcher still works | **nothing** on GitHub unless the aggregator stops polling, and then it depends on the other being awake | the aggregator holds the other's token (read and act), again what #248 avoided | medium-high: the same store and UI work as (a) for the mirrored half, plus dedupe of the shared half |
| **(c) An always-on box as hub** | a Pi, NAS or VM polls GitHub and claims, keeps the Vault index; each laptop and desktop runs an agent | never sleeps. While both machines do, it shows the shared 58% by bytes but none of the motion | both Signals' GitHub spend down to one, always fresh | a third machine with Chris's `gh` token and the power to start agents on two others; the Vault has to sync there (OneDrive on Linux) | highest: (a)'s work, plus a box to buy, run, update and back up |
| **(d) Stay separate** (today, with #248's switcher) | one Signal per machine, the phone switches with one tap | each machine's Signal sleeps with it; the other still answers | none | unchanged: each machine trusts only its own paired devices | none |
| **(e) The phone merges** (new) | as (d); the phone reads both `/peer`s, which it already does, and shows one "needs you" list across both | the sleeping one reads `asleep`, as on the switcher today | none on GitHub | unchanged: the credentials stay on the device that holds them | low: `/peer` carries the few items that need Chris, and one phone view |

### Asleep, in each shape

- **(a)** The hub is the single point. When MSI sleeps the phone has no Signal at all, even with
  Legion open on the desk. When Legion sleeps the hub shows Legion's last known sessions, which
  is what the switcher's `asleep` chip says now.
- **(b)** Nothing gets worse than today, and the merged view is only as fresh as the machine
  doing the merging.
- **(c)** The one shape where something is always awake. But 79% of the events are the
  machines' own, so with both asleep it shows issues, PRs and CI moving and no sessions,
  which is also what github.com shows.
- **(d), (e)** Each machine's view sleeps with the machine. The switcher already says which
  is asleep in about 3 s (#248).

### What it would save

| | today, two Signals | one Signal |
| --- | --- | --- |
| GitHub GraphQL | MSI's ~100 an hour measured, plus Legion's (unread; ~100–220 if it runs current code, ~1,600 if it predates #268) | one of those: 2–4% of the hour saved, if Legion is current |
| Claims (`git ls-remote` every 25 s) | two, free of any API budget | one |
| The Vault | two indexes of one OneDrive folder, read from local disk, free | one |
| Lag | each machine paces on its own view of the shared hour: on 5 Nov Flint#245 reached Legion's Board in 17.5 min and MSI's in 34 s (#267) | one view. #265 and #268 have since closed most of that gap |

Issues, PRs and claims are already one copy: GitHub's. What's duplicated is the reading of
them, and #268 made that reading nearly free.

### Trust

A paired phone can already do everything on a machine except manage its devices, over
4318 and the tailnet (#247). Each machine trusts only the devices paired to it, and #248 kept
it that way: "one Signal never holds the other's token". Shapes (a), (b) and (c) all break
that rule. Some machine would hold a credential for another machine's launch, pause, Sweep
and worktree deletion, so taking that one machine would mean taking both.

The laptop-over-SSH launch (#22, `sshArgs` in `apps/signald/src/actions/launch.ts`) is the
existing form of that power. It is narrower: one verb (`claude --bg`) through Chris's own SSH
key, with nothing listening on Legion but sshd, which OpenSSH guards. It is also not in use:
`ssh legion` timed out on port 22 during this spike. A hub's agent would be a new listener
that takes commands, written by us. If that power is ever wanted, the SSH route is the one to
grow, not a hub protocol.

### The cost of the store

Events are per daemon, and much of the store assumes one machine:

- **Keys that collide.** `worktree.path`, `git_state.project_id`, `project.path`,
  `usage_latest` (one row, `id = 1`), and the snapshot's `disk`, `build` and `sources` are one
  per machine by design. Both machines keep their clones under `~/dev`, so the same worktree
  path can exist on both. Each needs a machine in its key.
- **One cursor.** `Snapshot.cursor` and the SSE `id:` are one daemon's event ids. A merged
  stream needs a cursor per source, and the web's reducer (`packages/shared/src/reduce.ts`)
  replays one sequence.
- **The UI.** Of 75 components, the ones reading local slices: `sessions` in 17 files,
  `runs` 22, `skills` 12, `worktrees` 9: 42 files in all that name a local slice (a grep
  count, so a few may be false hits). Each would need a machine filter or label. The shared
  slices (`issues` 17, `pulls` 7, `ci` 5, `notes` 12) would not.
- **Actions.** 33 handlers change something. About 23 act on this machine (launch, pause,
  stop, Sweep, worktrees, status line, skill runs, claims-kit installs, uploads), 8 are per
  machine (devices, alerts) and 2 are GitHub's (merge, release a claim). A hub would forward
  the 23 to an agent.

## Measurements

### What a snapshot holds

MSI's snapshot at 22:20 UTC, from `/events` (`one-signal-snapshot.mjs`):

| slice | where | n | KB | why |
| --- | --- | --- | --- | --- |
| `notes` | shared | 1853 | 641.8 | the Vault, synced by OneDrive |
| `runs` | local | 100 | 522.3 | skill runs this daemon started |
| `issues` | shared | 568 | 207.3 | GitHub |
| `pulls` | shared | 77 | 48.9 | GitHub |
| `worktrees` | local | 176 | 48.8 | folders on this disk |
| `stream` | mixed | 200 | 45.4 | 181 rows local, 19 shared |
| `skills` | local | 25 | 15.7 | skills installed on this machine |
| `sessions` | local | 36 | 14.7 | Claude processes on this machine |
| `ci` | shared | 12 | 11.5 | GitHub Actions |
| `git` | local | 22 | 5.9 | this clone's branch, dirty files, ahead/behind |
| `projects` | mixed | 24 | 5.8 | the repo is shared; its `path`, and which repos exist, are local |
| `sources` | local | 7 | 1.0 | this daemon's collectors' health |
| `usage` | local | 2 | 1.0 | this machine's status-line readings |
| `build` | local | 9 | 0.3 | the commit this daemon runs |
| `github` | shared | 6 | 0.2 | the account's hour (`signalUsed` inside it is local) |
| `disk` | local | 6 | 0.2 | this machine's drive |

**1,571 KB: shared 910 KB (58%), local 610 KB (39%), mixed 51 KB (3%).** Of the 200 Stream
rows, 181 are local (147 of them `session.status`). An issue carries no machine-local field
(`claimedBy` names the machine, but it's read from origin). A session and a worktree are
entirely local.

The two biggest slices are opposite cases. `notes` (642 KB) is shared, but each machine reads
it from its own OneDrive copy for free. `runs` (522 KB) is local: the skill runs this daemon
started, with their outputs.

### What the log holds

MSI's `event` table, 30 Oct 20:20 to 5 Nov 22:21 UTC (`one-signal-events.mjs`):

| kind | where | events | MB |
| --- | --- | --- | --- |
| `session.status` | local | 5602 | 2.31 |
| `run.updated` | local | 788 | 2.58 |
| `worktree.upserted` | local | 621 | 0.17 |
| `issue.updated` | shared | 549 | 0.39 |
| `usage.reading` | local | 496 | 0.11 |
| `pr.updated` | shared | 430 | 0.31 |
| `session.ended` | local | 252 | 0.02 |
| `git.updated` | local | 203 | 0.06 |
| `ci.runs` | shared | 193 | 0.20 |
| `pr.removed` | shared | 175 | 0.01 |
| `pr.merged` | shared | 145 | 0.10 |
| `pr.opened` | shared | 137 | 0.09 |
| `claim.released` | shared | 122 | 0.01 |
| `pr.checks` | shared | 106 | 0.07 |
| `claim.taken` | shared | 102 | 0.01 |
| `note.added` | shared | 73 | 0.02 |
| `github.quota` | shared | 66 | 0.02 |
| `notes.synced` | shared | 34 | 0.62 |
| `build.checked`, `project.upserted`, `worktree.removed`, `source.health`, `skills.synced`, `disk.checked` | local | 100 | 0.03 |

**Local: 8,062 events (79%), 5.3 MB (74%). Shared: 2,132 events (21%), 1.9 MB (26%).**

| day (UTC) | local | shared |
| --- | --- | --- |
| 30 Oct (from 20:20) | 595 | 116 |
| 31 Oct | 3,779 | 1,231 |
| 1 Nov (to 03:40) | 4 | 154 |
| 4 Nov (from 21:35) | 301 | 145 |
| 5 Nov | 3,383 | 486 |

The one day the shared side led, 1 Nov, is the night no agent ran on MSI. On working days the
local side is three to seven times the shared.

### MSI's own hours

Gaps of more than 45 minutes with no event, from the same log: Signal off or MSI asleep.

| from (UTC) | to | hours |
| --- | --- | --- |
| 31 Oct 06:12 | 31 Oct 14:37 | 8.4 |
| 1 Nov 01:38 | 4 Nov 21:35 | 92.0 |
| 4 Nov 22:49 | 4 Nov 23:51 | 1.0 |
| 5 Nov 03:48 | 5 Nov 16:40 | 12.9 |

114 of 146 hours dark. The desktop is not an always-on machine.

### GitHub, an hour of two Signals

2026-11-05 22:22:45 to 23:28:39 UTC, 65 readings a minute apart (`one-signal-spend.mjs`).
Both Signals were awake; on MSI three agent sessions were working (#270, #271 and this one)
and two were waiting.

| | points | per hour |
| --- | --- | --- |
| MSI's Signal, its own `rateLimit.cost` | 111 | 101 |
| low counter (`gh api rate_limit`) | 666 | 606 |
| high counter (response headers) | 2,018 | 1,838 |
| **the account, both counters** | **2,684** | **2,444** |
| this script, 2 a minute | 128 | 117 |
| everything else: Legion's Signal, every agent, Chris | 2,445 | 2,226 |

Each of GitHub's two counters has its own reset (#186), 22:27:31 and 22:29:48 here, so each
series is summed as increments, a drop starting a new window. MSI's Signal was quiet for 16
minutes of it (65 points from 22:58 to 23:14), which is #268's probes at work: 304s cost
nothing.

**What a hub would save is the smaller Signal's share, and today's measured Signal is 2% of
the hour.** The 2,226 an hour that isn't MSI's Signal is Legion's Signal and the agents. No
hub reduces what agents spend.

## Not answered here

- **Legion's own share.** Its Signal answers `/peer` unpaired with only `{"label":"legion",
  "paired":false}`, and SSH was off, so its `signalUsed` couldn't be read. It sits inside
  "everything else" above, beside MSI's agent sessions (#270 and #271 were working). Reading
  Legion's quota meter, or running `one-signal-spend.mjs` there for the same hour, splits it.
  [H]
- **Whether Legion runs current code.** The #248 note says it ran pre-#248 code that day.
  A Signal from before #268 spends roughly 1,600 points an hour, seven times a current one.
  If it's behind, **updating Legion is the whole of the GitHub saving a hub would give**, for
  free. [H]
- **Living with the switcher.** The issue asks for the decision to be made with experience of
  two Signals on the phone. The real-phone check of #248's one tap is still open in its note.
  This memo is from the numbers. Chris's experience should overrule it. [H]

## Follow-ups

No build tickets: the answer is to stay separate. One ticket is drafted for Chris to file if
the switcher chafes in use, [`one-signal-tickets/phone-merges.md`](one-signal-tickets/phone-merges.md),
shape (e). It is not filed.
