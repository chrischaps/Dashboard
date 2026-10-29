# Spike #21: launching with `claude --bg` on Windows, the laptop and the cloud

2026-10-28 · Claude Code **2.1.312** · Windows 11 · desktop app 4.29.0 · run from the worktree
`m4-21-bg-spike-b15ce7` of chrischaps/Dashboard.

Everything below was run for real. Output is trimmed but not edited. Every session was a trivial
"reply with the single word OK and stop" on `--model haiku`. Cleanup is listed at the end.

## Verdicts

| Target | Verdict | How |
| --- | --- | --- |
| **This machine** (worktree or this checkout) | **Works** | `claude --bg …`; id on stdout in ~0.5 s, listed in `claude agents --json` within ~0.7 s |
| **Open in desktop** (second path) | **Works** | `claude stop <id>`, then open `claude://resume?session=<uuid>` |
| **Cloud** | **Works with caveats** | Launch needs a TTY and prints no JSON. Follow-ups via `claude -p … --cloud <id> --output-format json` return `{ok, session_id, url}`. No status after that |
| **Laptop over SSH** | **Not yet** | No SSH to the laptop (no host, no sshd). Setup steps in [Laptop](#laptop-over-ssh) |

**Recommendation: `--bg` plus an "Open in desktop" action.** `--bg` sessions do **not** appear in
the Claude desktop app's sidebar (checked two ways, see below). The CLI has its own hand-off, and
Signal can do it without a TTY. Signal launches everything with `--bg` and offers **Open in desktop**
on a session row. That button stops the background job and opens the same conversation (same
uuid, same name) in the app. Attach in Windows Terminal stays as the light option.

---

## 1. Launch (#22)

### Argument array

```ts
// execa / spawn with an array, never a shell string. cwd = the project's checkout.
const args = [
  '--bg',
  '-n', `#${n} ${title}`,                 // the #N convention (DESIGN §8)
  '--model', model,                       // alias: 'haiku' | 'sonnet' | 'opus' | 'fable', or a full id
  '--permission-mode', mode,              // acceptEdits | auto | bypassPermissions | manual | dontAsk | plan
  ...(worktree ? ['--worktree', worktreeName] : []),
  prompt,                                 // last, as one element
];
```

- **Exit code:** 0 means launched. 1 means refused, with the reason on **stderr** (see trust below).
- **stdout** (3 runs, identical shape; `·` is U+00B7):

  ```
  backgrounded · 84ee74f4 · #21 spike probe A
    claude agents             list sessions
    claude attach 84ee74f4    open in this terminal
    claude logs 84ee74f4      show recent output
    claude stop 84ee74f4      stop this session
  ```

  Read the id with `/^backgrounded \u00b7 ([0-9a-f]{8}) \u00b7 (.*)$/m`. The 8-hex id is the first
  segment of the session uuid (`84ee74f4` → `84ee74f4-4d22-4f0c-803d-9cd8678a3af0`). Get the full
  uuid from `claude agents --json`.
- **stderr** on a cold start (no background service running) is `Starting background service…`.
  It isn't an error, so don't treat any stderr as failure. Use the exit code.
- **`--session-id` is ignored with `--bg`:** `warning: --bg manages the session id; ignoring
  --session-id`. Signal can't choose the id up front, so it has to parse stdout.
- **Untrusted folder:** exit 1, stderr ``Workspace not trusted. Run `claude` in <dir> once and
  accept the trust prompt, then retry.``. Nothing starts. #22 should show that message as is,
  with an "open a terminal there" hint. Signal must not try to bypass trust.
- **Works with no TTY.** Every launch here was from a non-TTY child process.

### Timing (`node docs/spikes/bg-probe.mjs`)

| Run | Launch returns | Listed in `agents --json` | `state: done` |
| --- | --- | --- | --- |
| cold (service starting) | 915–3908 ms | 1094–4129 ms | ~5–10 s |
| warm | 461–557 ms | 658 ms | 5065 ms |
| warm, `--worktree` | 488 ms | 670 ms | 4851 ms |

Poll `claude agents --json --all` every 250 ms for up to ~10 s after launch. The row was always
there within ~220 ms of `--bg` returning. A cold start (the background service exits once no
session is left) took up to 3.9 s.

### `--worktree <name>`

- Creates `<main checkout>/.claude/worktrees/<name>` (under the **main** repo even when launched from
  another worktree), on a new branch **`worktree-<name>`** from the launching checkout's `HEAD`.
- The worktree is **locked**: `locked claude session spike-probe-b (pid 39220)`. The lock outlives
  `stop` (stale pid). `rm` clears it.
- `agents --json` `cwd` is the worktree while the session runs. **After `stop` it went back to the
  launch directory**, so #22 should store the worktree path at launch rather than trust `cwd` later.

### `--model`, `--permission-mode`, `-n`

- `-n "#21 spike probe A"` becomes `name` in `agents --json`, `custom-title` in the transcript, and
  the title in the desktop app after Open in desktop. `#` and spaces are fine in an argument array.
- `--model haiku` with `--permission-mode dontAsk`: the transcript shows `claude-haiku-5-5`.
- **Caveat:** `--model haiku --permission-mode plan` ran on **`claude-sonnet-5-5`** (transcript
  `params.model`), even though the banner said Haiku. Plan mode picks its own model. Show the model
  from the transcript, not from the form.
- `--permission-mode manual` plus a Bash request gives `state: "blocked"` and `waitingFor: "permission
  prompt"`. That's ready-made input for Needs you.

## 2. `claude agents --json` shape (#22, #23, #9)

`claude agents --json` lists live sessions. `--all` adds finished background ones. Both list
**interactive** sessions too, including every desktop-app session (the app runs the CLI). Fields
seen:

```jsonc
// background, running
{ "pid": 41664, "id": "80d6edc4", "cwd": "C:\\…\\m4-21-bg-spike-b15ce7", "kind": "background",
  "startedAt": 1793236655781, "sessionId": "80d6edc4-2d85-487f-84f0-0f7a72db08fb",
  "name": "#21 spike probe E", "status": "waiting", "waitingFor": "permission prompt", "state": "blocked" }
// background, stopped (no pid, no status)
{ "id": "8a5779fa", "cwd": "C:\\…", "kind": "background", "startedAt": 1793236409606,
  "sessionId": "8a5779fa-…", "name": "#21 spike probe B", "state": "done" }
// interactive (terminal or desktop app): no id, no state
{ "pid": 38684, "cwd": "C:\\Users\\chris\\dev\\Dashboard", "kind": "interactive",
  "startedAt": 1793226977633, "sessionId": "924f6ad7-…", "name": "M0 foundations tickets orchestration",
  "status": "idle" }
```

| `state` (background) | `status` (when a pid) | Seen when |
| --- | --- | --- |
| `working` | `busy` | mid-turn |
| `blocked` | `waiting` + `waitingFor` | permission prompt |
| `done` | `idle` | turn finished (the process **stays alive**, ~285 MB) |
| `stopped` | n/a | `stop` during a blocked turn |

- `startedAt` is epoch ms. It changes when a session is woken (attach after stop).
- `pid` is the inner `claude.exe --resume <transcript>`. Its parent is `claude.exe --bg-pty-host
  \\.\pipe\cc-daemon-<hash>-pty-<id>`, under the background service. **The desktop app is also
  `claude.exe`** (under `AppData\Local\AnthropicClaude`). If you match processes, match on the path
  `~\.local\bin\claude.exe`, not the name.
- A `done` session keeps its process. It only ends on `stop` or `rm`.

## 3. Logs and transcripts

- `claude logs <id>` prints the terminal's **screen redraws** (about 105 KB of ANSI for a one-word
  reply, the banner repeated per frame). It's fine for a "peek" pane after stripping
  `/\x1b\[[0-9;?]*[a-zA-Z]/g`, but no good as a log.
- The real record is the transcript:
  `~/.claude/projects/<cwd with : \ / . → ->/<sessionId>.jsonl`, e.g.
  `C--Users-chris-dev-Dashboard--claude-worktrees-spike-probe-b/8a5779fa-….jsonl`. The `assistant`
  entries hold the reply (`[{"type":"text","text":"OK"}]`) and `message.model`. #11 traces already
  read this format. **`rm` keeps the transcript.**

## 4. Attach, stop, rm (#23)

### Attach

- **Windows Terminal:** `spawn('wt.exe', ['-w', 'new', 'new-tab', '--title', title, 'claude', 'attach', id])`
  works. The tab runs `claude attach <id>` (its parent is `WindowsTerminal.exe`).
  - Killing that attach process (closing the tab) **leaves the session running**: same pid,
    `state` unchanged.
  - Don't build the `wt` call through PowerShell `Start-Process -ArgumentList`. It split
    `--title 'spike attach B'` into words and the tab ran garbage. Node's argument array was correct.
  - `wt -w new` can land in an existing Terminal process, so never kill `WindowsTerminal.exe` to close
    "your" tab.
- **Attach wakes a stopped session:** `Waking session 8a5779fa…`, with a new pid and new `startedAt`.
  With no TTY it then exits at once, **leaving the session running again**. Signal must only ever
  run attach inside a terminal, never as a background child.

### Stop

```
$ claude stop 8a5779fa            # 0.46 s, exit 0
stopped 8a5779fa
  worktree retained at C:\Users\chris\dev\Dashboard\.claude\worktrees\spike-probe-b
  run 'claude rm 8a5779fa' to remove worktree and job state
```

The conversation is kept, `pid` and `status` disappear from the row, and the worktree stays (locked).

### Rm: when the worktree goes

| Case | Result | Exit |
| --- | --- | --- |
| Running session, clean `--worktree` | `removed <id>` + `worktree: "<path>"`. Stops it, deletes the worktree **and the `worktree-<name>` branch** | 0 |
| Uncommitted changes | `kept <id> — its worktree is still at "<path>"` / `The worktree has uncommitted changes. Deleting it would lose them.` Stops the session and keeps the row | **1** |
| Unpushed commit | `kept …` / `1 unpushed commit on "worktree-spike-probe-c": bc480e0 … It exists on no remote` / `…or discard: claude rm <id> --discard-unpushed bc480e0…@8e036fa6…` | **1** |
| `--discard-unpushed <sha>@<worktree-id>` (value from the message above) | `removed <id>`, worktree and branch gone | 0 |
| Session started in an existing checkout (no `--worktree`) | `removed <id>`. **The checkout is untouched** (this worktree survived) | 0 |
| Finished or stopped session | works the same (`rm` "works on already-exited sessions") | 0 |

For #23: treat exit 1 as "kept, needs you" and show stdout. The `--discard-unpushed` value is a
one-time token **tied to that commit and that worktree**, so pass it back only after the user sees
the plan (DESIGN §5 plan hash). Uncommitted changes have no CLI escape. The CLI says to use
`claude agents` (ctrl+x twice).

`claude rm --help` also offers `--force-remove-worktree <worktree-id>` for when git can't delete
the folder (Windows file locks). The branch is kept in that case.

## 5. Desktop app

**Do `--bg` sessions show in the sidebar? No.** Checked two ways:

1. The app's own session list (`list_sessions`, 40 newest) had no `#21 spike probe` rows while
   probes A–E were live.
2. Chris looked. He first saw "#21 …" and then realised it was this session, "M4 #21: spike claude
   --bg…". There was no row for the probe.

**Open in desktop works** and is the second path:

```
$ claude --desktop --resume 80d6edc4-…        # while the --bg job is running:
That session is running in the background (80d6edc4). Run `claude attach 80d6edc4` to open it,
or `claude stop 80d6edc4` first to resume it here.

$ claude stop 80d6edc4 && claude --desktop --resume 80d6edc4-…   # in a TTY
[DEBUG] Opening deep link: claude://resume?session=80d6edc4-2d85-487f-84f0-0f7a72db08fb
```

`--desktop` refuses without a TTY (`can't run non-interactively`), but it only opens a deep link,
so Signal can open the link itself. Tested from a non-TTY child with probe F:

```
claude stop f8920c54
cmd /c start "" "claude://resume?session=f8920c54-6311-49a2-9378-f2efcc441345"   # exit 0
```

The app then listed `local_f8920c54-6311-49a2-9378-f2efcc441345`, title `#21 spike probe F`, cwd
and branch of the launch checkout. So it's the same uuid, `local_` + uuid, and the name carried over.

For #23 (Open in desktop):

1. Check the uuid against `/^[0-9a-f-]{36}$/` (the URL goes through `cmd start`).
2. `claude stop <id>`.
3. `spawn('cmd', ['/c', 'start', '""', `claude://resume?session=${uuid}`])`.
4. From then on the app owns it. The background row stays (`stopped`/`done`), so hide Attach for
   it, or attaching would wake a second writer on the same transcript.

## 6. Cloud

```
$ claude -p "…" --cloud --output-format json
Error: --cloud cannot be combined with --print. Starting a new cloud session with --cloud is interactive only…
$ claude --cloud "…"            # stdout not a TTY
Error: --cloud requires an interactive terminal.
$ claude --bg --cloud "…"
--bg and --cloud are different backends. Use `claude --cloud '<task>'` directly to start a cloud session.
```

**Launch** (in a Windows Terminal tab, cwd = this repo) printed, then exited about 3 s later:

```
Created cloud session: Spike cloud probe
View: https://claude.ai/code/session_015NEen1Ru6bW8qjxGsPFGJx?from=cli&m=0
Resume with: claude --teleport session_015NEen1Ru6bW8qjxGsPFGJx
```

With `--debug-file <path>` the same id is in the log:
`[DEBUG] Successfully created remote session: session_015NEen1Ru6bW8qjxGsPFGJx`. The log also
showed:

- `Selected environment: env_011CUdpwUW3NNBJFW37BC6ma (Default, anthropic_cloud)`
- `checkGithubAppInstalled: Got 404 … app likely not installed on chrischaps/Dashboard`, then
  `Bundling (reason: github_preflight_failed)`. The local repo was **uploaded as a bundle**, so the
  cloud session can't push branches to GitHub until the Claude GitHub App is installed on the repo.
- The CLI chose the title itself ("Spike cloud probe" from the prompt). There's no `-n`.

**Follow-up messages** work as the issue hoped, with no TTY, in about 1.1 s:

```
$ claude -p "Reply with the single word OK." --cloud session_015NEen1Ru6bW8qjxGsPFGJx --output-format json
{"ok":true,"session_id":"session_015NEen1Ru6bW8qjxGsPFGJx","url":"https://claude.ai/code/session_015NEen1Ru6bW8qjxGsPFGJx?from=cli&m=0"}
$ claude -p "ping" --cloud session_015NEen1Ru6bW8qjxGsPFGJx
Sent to cloud session.
Session ID: session_015NEen1Ru6bW8qjxGsPFGJx
View: https://claude.ai/code/session_015NEen1Ru6bW8qjxGsPFGJx?from=cli&m=0
```

They're fire-and-forget: the reply isn't returned. Chris opened the page and saw "OK" twice and
"pong" for "ping", so the session ran.

**What Signal can and can't see after launch:**

| Can | Can't |
| --- | --- |
| The id and URL it captured at launch (store them on the run) | Any row in `claude agents --json` (cloud sessions never appear) |
| Send it messages (`-p --cloud <id>`) | Status (working / waiting / done), replies, cost |
| Branches, claims and PRs it pushes to GitHub, through the existing collectors, **once the GitHub App is installed** | Anything at all while it's in bundle mode (no pushes) |
| Archive it: **no**, there's no CLI verb. It's archived in claude.ai/code by hand | |

**Launch recipe for #22 (caveat: no machine-readable launch):** run
`wt.exe -w new new-tab --title <t> -d <checkout> claude --cloud <prompt> --debug-file <tmp>`, wait
for `Successfully created remote session: (session_\w+)` in the debug file (about 3 s here), and
store the id and URL. The debug-log line isn't a documented contract, so keep the parser in one
place. Running `claude --cloud` under a ConPTY (node-pty) and parsing `View: (https://\S+)` should
also work, but I didn't test it.

## 7. Claims from another machine (#8)

A remote agent takes an issue the same way a local one does: it pushes `claim/issue-<n>` to origin,
and `ls-remote` doesn't care where the push came from.
`node docs/spikes/claim-elsewhere.mjs` builds a throwaway origin, a watched clone, and an "away"
clone standing for the laptop or the cloud. It runs the real daemon on **port 4347** with a temp
`SIGNAL_HOME` and pushes a claim from the away clone with `agent: LAPTOP-1793236000-ab12`:

```json
{ "seenAfterMs": 3167,
  "issue": { "projectId": "watcher", "n": 7, "claimedBy": "LAPTOP-1793236000-ab12" },
  "liveLocalSessionsForIssue": 0, "boardSays": "held elsewhere", "port": 4347 }
```

So the Board's `elsewhere` (no live local session with that `#N`, `board/lanes.ts`) works for any
remote holder **as long as it can push**. The laptop can, with its own git credentials. A cloud
session can only after the GitHub App is installed (see §6).

## Laptop over SSH

There's no test target: `~/.ssh` has only github.com in `known_hosts`, there's no `~/.ssh/config`,
the desktop app has no saved SSH connections, and Chris confirmed SSH to the laptop isn't set up.
**Verdict: not yet.** This is what it would take, and what to check once it exists:

1. **sshd on the laptop.** On Windows: `Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0`,
   `Start-Service sshd`, `Set-Service sshd -StartupType Automatic`. On macOS: Remote Login. Then key
   auth from this machine and a `Host laptop` entry in `~/.ssh/config`.
2. **`claude` installed and signed in on the laptop**, once, interactively (`claude` → `/login`).
   The background service there uses the laptop's own auth.
3. **Workspace trust** for each checkout on the laptop. `--bg` refuses untrusted folders (exit 1,
   message above), and there's no non-interactive way to accept. Run `claude` once in each checkout
   on the laptop.
4. **tmux:** not needed for `--bg`. The background service owns the session, and `--tmux` is only a
   `--worktree` UI option. **To check:** whether the service survives the SSH connection closing.
   On Windows OpenSSH, children of a session can be killed at disconnect. If they are, start it
   with `ssh laptop "claude --bg …"` and confirm with a second `ssh laptop claude agents --json`.
5. Commands to try then, with the same argument arrays as §1 (ssh joins the remote arguments with
   spaces, so quote the prompt and name for the remote shell):
   ```
   ssh laptop claude --bg -n "'#557 …'" --model haiku --permission-mode dontAsk "'Reply OK and stop.'"
   ssh laptop claude agents --json --all
   ssh laptop claude stop <id>
   ssh laptop claude rm <id>
   ```
   Attach would be `wt … ssh -t laptop claude attach <id>`.

## Cleanup (what I started and removed)

- **Background sessions** `84ee74f4` (A), `8a5779fa` (B), `9e8676bd` (C), `93b00053` (D),
  `80d6edc4` (E), `f8920c54` (F), plus bg-probe runs `e05c7f56`, `3484c508`, `ae3343c3`, `2ab26b4b`: all
  `claude rm`'d. `claude agents --json --all` lists none of them.
- **Worktrees and branches** `spike-probe-b`, `spike-probe-c` (with its never-pushed probe commit,
  discarded with `--discard-unpushed`), `bg-probe-mvsva572` and the rerun's: removed by `rm`. `git worktree list`
  and `git branch` show none.
- **Desktop sessions** `local_80d6edc4-…` and `local_f8920c54-…` (from Open in desktop): archived
  after this PR was pushed (their folder is this worktree).
- **Cloud session** `session_015NEen1Ru6bW8qjxGsPFGJx` (2 messages): **left for Chris to archive**
  at claude.ai/code, since there's no CLI or API verb for it.
- **Throwaway origins and daemons** from `claim-elsewhere.mjs`: temp folder deleted and daemon killed
  by the script. Nothing ran on 4317.
- **Windows Terminal tabs** I opened: "spike", "spike attach B", "spike desktop E", "spike desktop
  E (2)", "spike desktop E (3)", "spike cloud". These are tabs in Chris's terminal, left for him
  to close. The process that ran in each has ended.

## Helpers

- `docs/spikes/bg-probe.mjs [--worktree] [--runs N]` runs one trivial `--bg` session through its
  whole life (launch, listed, done, stop, rm), timed, and prints JSON. Rerun it after a Claude
  Code update: none of these output formats is a documented contract.
- `docs/spikes/claim-elsewhere.mjs` is the claims check above (port 4347, temp `SIGNAL_HOME`).
