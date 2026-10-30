# Spike #152: can a running `--bg` session be paused and resumed?

2026-10-29 · Claude Code **2.1.314** · Windows 11 · run from the worktree `signal-152-652e` of
chrischaps/Dashboard. A follow-on to [`claude-bg.md`](claude-bg.md) (#21), same method: real
commands against throwaway `--worktree` sessions on `--model haiku`. Output is trimmed, not edited.
Cleanup is listed at the end.

## Verdict

**Stop and resume works.** `claude stop <id>` then `claude --bg --resume <uuid> "<prompt>"` brings
back the **same id, the same name, the same worktree and the whole conversation**, in the
background, with no TTY. The pause ticket (#153) takes **stop and resume**.

**Pause only between turns.** It's safe when the row's `status` is `idle` (state `done`) or
`waiting` on a permission prompt. Pausing a `busy` session works, and Claude Code handles it
carefully, but it kills the running command, and a shell the agent started in the background
**keeps running with no session watching it**. So #153 should treat Pause on a working session as
"pause at the next idle or waiting", not "stop now".

| Paused while… | Survives | Lost | On resume |
| --- | --- | --- | --- |
| **idle** (`done`) | everything | nothing | answers the resume prompt with full context (`HERON`) |
| **waiting on permission** (`blocked`) | conversation, worktree, staged files | **the prompt itself** | with a "continue" prompt, re-checks and **asks again** (`blocked`, `waitingFor: "permission prompt"`) |
| **mid foreground command** (`working`) | conversation, worktree, earlier steps (a staged file stayed staged) | the command: its process is killed, its result never recorded | Claude Code records `[Tool call interrupted … outcome is unknown. Check whether it took effect…]`. The agent checked `git status` and re-ran only the step that hadn't finished. One commit, nothing doubled |
| **mid background command** (`run_in_background`) | the command **keeps running** after stop, orphaned | nothing, if it finishes | on wake, its completion notification is delivered and the agent **carries on by itself, with no prompt** |

## 1. Stop an idle session, then resume it (probe A)

```
$ claude --bg -n "#152 pause probe A" --model haiku --permission-mode dontAsk --worktree pause-probe-a \
    "Remember the code word HERON. Reply with the single word OK and stop."
backgrounded · bd43f786 · #152 pause probe A
# agents --json --all, 26 s later:
{ "pid": 68000, "id": "bd43f786", "cwd": "C:\\…\\worktrees\\pause-probe-a", "kind": "background",
  "sessionId": "bd43f786-9c4d-4fb5-af94-c90969123d14", "name": "#152 pause probe A",
  "status": "idle", "state": "done" }

$ claude stop bd43f786                        # exit 0
stopped bd43f786
  worktree retained at C:\Users\chris\dev\Dashboard\.claude\worktrees\pause-probe-a
  run 'claude rm bd43f786' to remove worktree and job state
# the row now: no pid, no status, "state": "done", "cwd": back to the launch checkout (signal-152-652e)
# the worktree is still there, and so is ~/.claude/projects/…-pause-probe-a/bd43f786-….jsonl

$ claude --bg --resume bd43f786-9c4d-4fb5-af94-c90969123d14 "What was the code word? Reply with it only."
note: woke session bd43f786 with its saved options (-n, --permission-mode, --model).
backgrounded · bd43f786 · #152 pause probe A                     # exit 0
# 16.6 s later: pid 31340, cwd …\pause-probe-a, "status": "idle", "state": "done"
# transcript, same file: … "text":"HERON"
```

- **Same id, same uuid, same transcript file, same name, same worktree.** The note says it put
  back the saved `-n`, `--permission-mode`, `--allowedTools` and `--model`. The resume needs none
  of them again.
- The `note: woke session …` line goes to **stderr**. stdout starts at `backgrounded · <id> · <name>`,
  so `parseBackgrounded` (`actions/launch.ts`) reads it unchanged.
- **A stopped idle session reads `state: "done"`, the same as a finished one.** Nothing in
  `agents --json` tells paused from finished, so Signal has to record the pause itself, **before**
  it stops the session. #153 already says so. `finishEndedRuns` must skip paused runs.
- **Read straight after `stop`, the row's `state` can lag.** In the rerun (§6) the blocked probe
  read `state: "working"` right after `stop` printed `stopped`. In the hand run it read `stopped`.
  Don't use the row's `state` to confirm a pause. `stop`'s exit 0 and the row losing its `pid` do that.
- **`cwd` reverts to the launch directory once stopped** (as #21 found). Store the worktree path
  at pause time. Waking puts the session back in its own worktree whatever the caller's cwd is, but
  a *copy* (§5) starts in the caller's cwd.

### Resume with no prompt

```
$ claude --bg --resume 48b6e83c-ddfd-47fe-9679-f0b14c6b7fa6
note: woke session 48b6e83c with its saved options (-n, --permission-mode, --allowedTools, --model).
backgrounded · 48b6e83c · #152 pause probe B (idle — send a prompt to start)
```

It wakes and waits. It doesn't carry on by itself, except for the background-task case in §3.
**#153's resume should always send a prompt**, e.g. `You were paused and resumed. Continue where
you left off.`. After a promptless wake the row read `state: "working"` with `status: "idle"`
indefinitely, so read `status` for these rows.

## 2. Stop in the middle of a command (probe D)

The prompt had six steps: write `step1.txt`, `git add step1.txt`, `ping -n 75 127.0.0.2` (a ~75 s
foreground command), write `step2.txt`, `git add step2.txt`, `git commit`. Run with `--permission-mode
acceptEdits --allowedTools "Bash(ping:*)" "Bash(git add:*)" "Bash(git commit:*)"`.

```
# 5 s after ping.exe appeared (pid 69324, parent the session's bash):
$ claude stop d67b0fe1                         # 21:25:43, exit 0
stopped d67b0fe1 …
# 2 s later: no ping.exe with 127.0.0.2 left. The foreground command is killed.
# row: "state": "stopped". step1.txt is there and staged, step2.txt isn't.
# transcript ends on the ping tool_use, with no tool_result.

$ claude --bg --resume d67b0fe1-a1d4-499a-b4bf-f576887cf7f7 "You were stopped and resumed. Continue where you left off."
note: woke session d67b0fe1 with its saved options (-n, --permission-mode, --allowedTools, --model).
backgrounded · d67b0fe1 · #152 pause probe D
```

The transcript after the wake:

```
02:25:36 assistant tool_use Bash {"command":"ping -n 75 127.0.0.2", …}
02:26:44 user      tool_result "[Tool call interrupted: the session ended before this call's result was
                   recorded, so its outcome is unknown. Check whether it took effect before relying on
                   it or running it again.]"
02:27:14 user      You were stopped and resumed. Continue where you left off.
02:27:16 assistant The ping call was interrupted before I got a result, so I'll check the repo state
                   before deciding whether to rerun it.
02:27:17 assistant tool_use Bash {"command":"git status --short"}   →  "A  step1.txt"
02:27:20 assistant `step1.txt` is staged, and nothing has been committed. The ping has no side effects,
                   so I'll rerun it to get its result.
  …  write step2.txt, git add, git commit  →  [worktree-pause-probe-d 4ca3cde] pause probe D, 2 files changed
```

So a mid-command pause **does not repeat finished work**. Claude Code tells the agent the outcome
is unknown, and the agent checks before it acts. But the command itself is gone. A build that's
cut off leaves half-built output. A `git push` or `gh pr create` that's cut off may or may not have
reached GitHub, and the agent has to work out which. It handled a trivial case well, which doesn't
make the moment safe in general.

## 3. Stop while a background command runs (probes B and F)

The probes' own harness refuses a foreground `sleep 60` (`Blocked: standalone sleep 60. … use
run_in_background`), so B's agent ran it as a background task and ended its turn waiting for the
notification. F does that on purpose with `ping -n 45 127.0.0.3`.

```
21:32:26  ping.exe pid 39988, parent bash.exe -c "… eval 'ping -n 45 127.0.0.3' …"
$ claude stop 437be14f                         # exit 0
# 3 s later: pid 39988 still running. Its parent is still running too.
21:33:06  ping ended. It wrote %TEMP%\claude\…-pause-probe-f\437be14f-…\tasks\btvnyn24n.output (2440 bytes)
# transcript: nothing new. Row: "state": "stopped".

$ claude --bg --resume 437be14f-a10b-4b86-83c6-469c0b9fb77f           # no prompt
… (idle — send a prompt to start)
02:33:15 user      <task-notification><task-id>btvnyn24n</task-id> …
02:33:37 assistant tool_use Write done.txt
02:33:38 assistant DONE
```

**`claude stop` doesn't stop the session's background shells.** They run on unsupervised, write
their output, and the woken session acts on the result without being asked. B did the same: it
was stopped 3 s into its `sleep 60`, the notification landed 60 s after the sleep started, and
it wrote `step2.txt` and committed on its own. For a pause that means:

- a paused session can still be using the machine (a dev server, a watcher, a long build), which
  defeats freeing its slot. That's a reason to pause only between turns;
- a dev server started with `run_in_background` is **never** reaped by stop. Today's `stop`
  already has this problem.

## 4. Stop while waiting on a permission prompt (probe E)

```
$ claude --bg -n "#152 pause probe E" --model haiku --permission-mode manual --worktree pause-probe-e \
    'Use the Bash tool to run exactly: git commit --allow-empty -m "pause probe E". …'
# row: "status": "waiting", "waitingFor": "permission prompt", "state": "blocked"
# claude logs: "This command requires approval / Do you want to proceed? ❯ 1. Yes …"
$ claude stop 2967fb1d        →  stopped 2967fb1d …       row: "state": "stopped"

$ claude --bg --resume 2967fb1d-6873-4848-8ab3-f45dfff04b97                     # no prompt
… (idle — send a prompt to start)
# claude logs: "Ran 1 shell command ⎿ Interrupted · What should Claude do instead?"
# row: "status": "idle", no waitingFor. The prompt is gone.

$ claude stop 2967fb1d && claude --bg --resume 2967fb1d-… "You were stopped and resumed. Continue where you left off."
02:31:13 assistant The previous commit call was interrupted, so I'll check whether it landed before running it again.
02:31:16 assistant The interrupted commit did not land: HEAD is still `41b0b56` … I'll run it now.
# row 21 s after the resume: "status": "waiting", "waitingFor": "permission prompt", "state": "blocked"
```

**A pause loses the open prompt, and a "continue" brings it back**: the agent checks and asks
again. The prompt was then approved at 02:32:09 by someone other than this spike (the transcript
doesn't say who; Signal's Needs you or `claude agents` are the likely places), and the commit
landed once. Pausing a `blocked` session is safe, and it's the most useful case, since that session
isn't doing anything anyway. But Needs you will show its question again after the resume, and
anyone who had half-read the old one should know it's a new prompt.

## 5. Two ways a resume starts a copy

`--bg --resume` "starts a copy and says so when the session is already running". Both ways of
getting there are traps for #153:

```
# 1. Resume a session that is still running (E, woken with no prompt and still alive):
$ claude --bg --resume 2967fb1d-6873-4848-8ab3-f45dfff04b97 "Continue where you left off."
note: session 2967fb1d is already running in the background, so this started a copy as cdb900c3.
`claude attach 2967fb1d` opens the original.
backgrounded · cdb900c3
# the copy: "name": "#152 pause probe E", "cwd": the CALLER's checkout (signal-152-652e), not
# E's worktree. It was about to make E's commit in the wrong checkout. I stopped it at once,
# and this checkout was clean.

# 2. A wrong uuid that shares the 8-hex prefix (I mistyped D's):
$ claude --bg --resume d67b0fe1-ac91-45c4-ab4b-f81d32e3fd2f "You were stopped and resumed. …"
note: another background session already uses the id d67b0fe1, so this started a copy as 30a02297.
backgrounded · 30a02297
# a brand-new conversation, named after the prompt, in the caller's cwd; "state": "failed" once stopped
```

Both exit 0. **#153 must:** resume only a session whose row has no `pid`; pass the stored full
uuid, never a rebuilt one; run the resume with `cwd` = the stored worktree; and compare the id in
`backgrounded · <id>` with the paused one. On a mismatch, `claude stop <copy>` at once and show the
run as failed to resume. `handOff` (`actions/handoff.ts`) already spots the copy and says so, but
it leaves the copy running.

## 6. Rerun: `node docs/spikes/pause-probe.mjs`

The two safe moments, launch to `rm`, in about 2 minutes. Rerun it after a Claude Code update.

```json
[{ "kind": "idle", "id": "6c5cf1b2",
   "stop":   { "exit": 0, "rowState": "done" },
   "resume": { "exit": 0, "out": "backgrounded · 6c5cf1b2 · #152 pause-probe idle-mvud3fqr" },
   "after":  { "ms": 30107, "state": "done", "status": "idle", "name": "#152 pause-probe idle-mvud3fqr",
               "cwd": "C:\\…\\worktrees\\pause-probe-idle-mvud3fqr" },
   "sameId": true, "sameCwd": true, "lastReply": "HERON",
   "rm": "removed 6c5cf1b2 …" },
 { "kind": "blocked", "id": "9adf7a13",
   "before": { "state": "blocked", "status": "waiting", "waitingFor": "permission prompt" },
   "stop":   { "exit": 0, "rowState": "working" },
   "after":  { "ms": 32875, "state": "blocked", "status": "waiting", "waitingFor": "permission prompt" },
   "sameId": true, "sameCwd": true, "lastReply": "The commit did not land, so I'll run it now.",
   "rm": "removed 9adf7a13 …" }]
```

## For #153: the pause, as measured

1. **Pause** (session verb next to `stop`):
   - `status` is `idle` or `waiting` → mark the run `paused` (store `sessionId`, the worktree path
     and the paused-at time), *then* `claude stop <id>`, then `drain()`.
   - `status` is `busy` → mark it `pausing` and wait. When the sessions collector next sees it
     `idle` or `waiting`, run the step above. Offer "Stop now" separately, with the §2 and §3
     warning.
2. **While paused:** the run holds no slot. `finishEndedRuns` and the sweep skip it, and its
   worktree and `claim/issue-<n>` stay (the claim needs renewing if the pause is longer than 24 h).
3. **Resume** (from the queue when a slot frees, or "resume now"): check the row has no `pid`
   (stop it first if a promptless wake left it running), then run
   `claude --bg --resume <uuid> "You were paused and resumed. Continue where you left off."` with
   `cwd` = the stored worktree. Check the returned id. A copy is stopped and reported (§5).
4. **Don't** promise the paused session isn't using the machine: background shells survive `stop` (§3).

## Cleanup

- Sessions `bd43f786` (A), `98115489` (B, first try: the allowlist refused a compound command, so it
  did nothing), `48b6e83c` (B), `2fb5f0e9` (C, which finished before the stop and was discarded as a
  timing miss), `d67b0fe1` (D), `2967fb1d` (E), `437be14f` (F), the copies `30a02297` and `cdb900c3`,
  and the rerun's `6c5cf1b2` and `9adf7a13`: all `claude rm`'d. The throwaway commits on
  B, C, D and E were dropped with their `--discard-unpushed <sha>@<id>` tokens. F's uncommitted
  `done.txt` was deleted by hand so `rm` could go ahead. `claude agents --json --all`,
  `git worktree list` and `git branch -a` show no `pause-probe` left.
- The orphaned background `ping`s ended on their own (45–60 s).
