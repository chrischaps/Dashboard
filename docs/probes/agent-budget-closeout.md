# Agent budget close-out (#131)

The epic's tickets each proved their own piece: the budget and the queue (#132, #133), a
reorder (#150, #151), and a pause (#152, #153). This is the pass that tried them together, on
2026-10-30, with real `claude --bg` sessions on MSI, against a signald built from main plus PR
#174 (`8b03012`, the last two tickets). The same run, replayed against fakes, is
`apps/signald/src/actions/budget-epic.test.ts`. Run it again with `agent-budget-probe.mts`.

## Done when

The epic had no list of its own, so this one is built from its two requests ("an agent budget
per machine… additional work requests get queued", and "rearrange the task queue, and pause
active tasks to allow other tasks to run first"):

- [x] **With `agentBudget: N`, launch past N and the extra ones wait.** Budget 7 with 5 slots
      already held machine-wide: of five launches, two started and three queued, 1st to 3rd of 3.
- [x] **Reorder the queue, and the run moved starts next.** The 3rd was moved to the front; the
      next freed slot started it, not the oldest. From Signal: a click on "Run agent next, now 2nd
      of 2" on the Board moved that card to 1st.
- [x] **Pause a running session: a queued run takes its slot, and the paused one comes back
      later.** "Pause now" freed a slot and the front of the queue started in it. A plain pause of
      a busy session waited (`pausing`) until its command ended, then paused itself, and that slot
      resumed the paused session (resumed "next", ahead of two waiting): the same session id, in
      its own worktree, with its conversation.
- [x] **Restart signald, and the queue and the paused runs are still there.** Killed mid-run
      and started on the same database: the paused run, the pending pause and the queue's order
      all came back.

Slots used never went past the budget, except where "resume now" is meant to (8 of 7).

## How

A throwaway signald from this worktree, its own home and port, so the live one on 4317 was
never touched:

```bash
# from apps/signald
SIGNAL_HOME=$TMP/signal-home node --import tsx src/main.ts --port 4387
SIGNAL_HOME=$TMP/signal-home node --import tsx ../../docs/probes/agent-budget-probe.mts \
  state + budget 7 + launch + launch + launch + launch + launch + state
```

Each probe session is a haiku in its own worktree, told to run `ping -n 240 127.0.0.1` in the
foreground and reply DONE: four minutes of `working` that changes nothing. The budget counts
every working session on the machine, not only Signal's, so it was set to the slots in use
plus two at the start.

## The run (UTC, from the probe log)

```
14:41:53 budget=null used=5                       ← other agents on the machine
14:41:53 POST budget 7
14:41:55 launch → 89746e3e running
14:42:11 launch → d0e9b0d5 running
14:42:11 launch → f548d55f queued 1 · 7e4fe630 queued 2 · a169be15 queued 3
14:42:26 move a169be15 → 1                         queue: a169, f548, 7e4f
14:43:04 pause 81f4f187 (89746e3e, busy)  → pausing
14:43:05 pause 6d5a7e55 (d0e9b0d5) now    → paused; the collector still lists it working, and
         the slot is free all the same (used 7: a169be15 took it)
14:43:32 a169be15 running · d0e9b0d5 paused, its session gone from `claude agents`, run not done
14:43:4x signald killed, started again on the same db
14:44:11 queue f548, 7e4f · d0e9b0d5 paused · 89746e3e pausing          ← all of it came back
14:44:21 resume d0e9b0d5 next                      queue: d0e9 (resume), f548, 7e4f
14:46:51 89746e3e's ping ends → idle → paused; its slot resumes d0e9b0d5 as 6d5a7e55
14:47:53 a169be15 idle → f548d55f starts           used 7 of 7 throughout
14:48:50 resume 89746e3e now                       used 8 of 7, as "now" means
```

The resumed session's first words: "The previous ping was interrupted before I got a result,
so I'm running it again." A pause "now" cuts the foreground command, and the agent finds out
and redoes it, as the spike (`docs/spikes/claude-pause.md`) said it would.

## What it saw along the way

- `claude agents` reports a stopped session's cwd as the main checkout. The paused run had
  kept `signal-agent-7004`, its own worktree, and that's where a resume goes.
- A brief-only launch is named `agent`, so two queued probes look the same on the Board and the
  Working pane. Real launches carry `#N` and a title; it matters only for briefs.
- The Working pane and the Board agreed on every count ("7 / 3 slots · 2 queued · 1 paused by
  you").

## What it didn't try

- **Pause clicked in Signal.** The Sessions tab is a live stream with no stable row to aim at,
  and a wrong click pauses someone's real agent. The button posts to the same route the probe
  did; #153's tests cover the component.
- The laptop and cloud targets (they never queue), a second machine, and an epic run (#165)
  whose sub-issue is paused.
