# Spike #157: can Signal wire the status-line usage hook for you?

2026-10-29 · Claude Code **2.1.314** · Windows 11, Git Bash · run from the worktree
`signal-157-017b` of chrischaps/Dashboard. The build is #158.

The Field's usage meter (#88) stays on "no reading yet" until `scripts/usage-hook.sh` is in
Claude Code's status line, by hand, on every machine. This spike tried each settings shape
against a prototype ([`statusline-wire.mjs`](statusline-wire.mjs)) in a throwaway `HOME`, ran
every resulting command the way Claude Code does on Git Bash (`bash -c`, the status line JSON on
stdin), and compared what it printed. [`statusline-try.mjs`](statusline-try.mjs) repeats all of it:

```
node docs/spikes/statusline-try.mjs scripts/usage-hook.sh
```

## Answer: Signal edits the settings, behind one click, with a backup and an undo

**Signal writes `statusLine` in `~/.claude/settings.json`, and nothing else.** It wraps whatever
command is there as one single-quoted string, so the user's own status line runs unchanged and
no script of theirs is ever opened. It backs up the file first, records what it replaced, and
undoes by putting back only that one key. Where it can't do that safely it does nothing and shows
the exact line to paste instead. Showing a command alone was the fallback, not the answer: the
by-hand wrapper is easy to get wrong (try 8 below breaks a common status line outright), and the
program gets it right every time.

- **Wrap, never edit a script.** The README's other way, a line added inside your own status
  line script, needs Signal to edit a file it doesn't own. It stays a manual option in the README
  only.
- **The command names no checkout.** Signal copies the hook to `~/.signal/usage-hook.sh` (its own
  home, `$SIGNAL_HOME`) and the command calls that copy. A worktree's signald, a moved checkout or
  the desktop app all leave the status line working. The desktop app always runs signald from a
  checkout (`apps/desktop/src-tauri/src/daemon.rs`, `repo()`), so the source for the copy is always
  there. signald re-copies it on each start, so the copy keeps up with the repo.
- **Forward slashes, `~` when it can.** The Claude Code docs say Git Bash eats unquoted
  backslashes and that `~` expands on Windows too. The command is `bash ~/.signal/usage-hook.sh …`
  with the default home, or an absolute forward-slash path when `$SIGNAL_HOME` is set.

## The shapes tried

`statusLine` is documented as one shape: `{ "type": "command", "command": "…" }`, with optional
`padding`, `refreshInterval` and `hideVimModeIndicator`. "Default: unset, so no status line."

| # | Shape | First click | Prints the same | Reading lands | Second click | Undo |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | no `settings.json` at all | adds `bash ~/.signal/usage-hook.sh` | yes (blank, as before) | yes | nothing (file unchanged) | removes the file's `statusLine`; restored |
| 2 | settings with no `statusLine` (this machine) | adds | yes (blank) | yes | nothing | key removed; other keys untouched |
| 3 | a script: `bash ~/.claude/statusline-command.sh` | wraps | yes: `Opus · Dashboard` | yes | nothing | restored exactly |
| 4 | inline shell with pipes, `'…'` quotes, `$(…)`, an emoji, plus `padding: 0` | wraps | yes: `[Opus] 📁 Dashboard` | yes | nothing | restored exactly, `padding` kept |
| 5 | the user's own script already pipes into the hook | wraps | yes: `mine: Opus` | yes (written twice, same file) | nothing | restored |
| 6 | wired by hand, the README's wrapper | leaves it alone ("wired by hand") | — | — | nothing | nothing to undo |
| 7 | an unknown shape (`type` isn't `"command"`) | refuses, says why | — | — | refuses | nothing to undo |
| 8 | **the README's wrapper typed by hand** in front of shape 4 | — | **no: `[] 📁 `** | **no** | — | — |
| 9 | undo after the user edited the wired line | — | — | — | — | **refuses**: "the status line changed since Signal wired it" |
| 10 | inner command prints and exits 1 | — | **original exit 1, wrapped exit 0** | — | — | — |

Shape 4's wrapped command, as written to the file:

```
bash '…/.signal/usage-hook.sh' bash -c 'input=$(cat); echo "[$(echo "$input" | jq -r '\''.model.display_name'\'')] 📁 $(basename "$(echo "$input" | jq -r '\''.workspace.current_dir'\'')")"'
```

Signal can read its own wrapper back. It parses the quoted string out to undo, and to know a
second click has nothing to do.

**Try 8 is why the hand-typed wrapper isn't the answer.** Put the hook in front of an inline
command and the outer shell splits it at the `;`. `input=$(cat)` becomes the hook's argument,
so the hook tries to run the JSON as a program (`input={"model":…}: No such file or directory`).
The `$(cat)` takes stdin before the hook sees it, so no reading lands. The rest prints with
nothing in it. Inline `jq` status lines are what the Claude Code docs show first, so this
isn't a rare case. Quoting the whole command fixes it, and quoting is a job for a program.

**Try 6 shows what an absolute path costs.** The README's wrapper names
`~/dev/Dashboard/scripts/usage-hook.sh`. In the trial's home there was no checkout there, and the
command printed nothing (`No such file or directory`), so the user's whole status line went
blank. Calling a copy in `~/.signal` avoids that.

**Try 10 is a bug to fix in #158.** Claude Code blanks the line when the command exits non-zero.
`usage-hook.sh` ends with `exit 0` whatever the inner command did, so a status line that used to
blank on failure now prints its partial output. The hook should exit with the inner command's
status.

## When there's already a status line

- **In `~/.claude/settings.json`:** wrapped whole (shapes 3–5). Its fields other than `command`
  (`padding`, `refreshInterval`, `hideVimModeIndicator`) are kept as they are. What it prints
  doesn't change by a byte in any try.
- **Already calling the hook:** a command Signal wrote, or any command naming `usage-hook.sh`, is
  left alone. A user's script that calls the hook inside (shape 5) can't be seen from the
  settings, so it gets wrapped as well. The file is just written twice, which does no harm.
- **In a project's `.claude/settings.json` or `.claude/settings.local.json`:** the docs say the
  highest level that sets a key wins, so a project's status line replaces the user's in that
  project and the hook doesn't run there. Signal doesn't edit project files. It lists the
  registered projects that set their own status line ("the meter won't read sessions in X") and
  offers the line to paste. On this machine none of the 111 folders in `~/dev` sets one.
- **In managed settings:** they beat everything, and Signal can't write them. It says so.

## How a change is undone

1. **Before writing,** Signal copies the whole file to `~/.signal/backups/settings-<stamp>.json`
   (if there was a file). It records `{ before, after }` (the old and new `statusLine`) in
   `~/.signal/statusline-wired.json`.
2. **Undo puts back only `statusLine`:** the old value, or no key if there wasn't one. It never
   restores the whole backup. Claude Code writes the same file itself (`/model`, `/fast`,
   `/effort`, `/config`), and a full restore would throw away whatever changed since.
3. **Undo refuses if the line changed** since Signal wrote it (try 9). It names the backup and
   shows the old line instead.
4. **The backup is the last resort,** for a hand restore. Signal never deletes it.

The write itself (the prototype does the first three; #158 adds the re-read):

- **Strict JSON.** The docs say a comment or a trailing comma is a Settings Error. Signal parses
  the file, and if it won't parse, refuses rather than guess.
- **Atomic.** It writes a temp file beside the original and renames it over. It re-reads the file
  just before the rename and starts over if it changed, because Claude Code may have written it in
  between.
- **The file's own indent.** Key order is kept, since JS objects keep insertion order.
- **Live.** The docs say a change to `command` reruns the status line at once ("A change to the
  `command` itself skips the debounce"), so no restart is needed. The reading lands after the next
  reply.

## Where it doesn't apply

- **Windows without Git Bash.** Claude Code then runs status lines through PowerShell, where
  `bash` may be missing or be WSL's. Signal checks that Git Bash is there (as Claude Code finds it)
  before it wires anything, and refuses otherwise.
- **No `rate_limits`.** The docs say it "appears only for claude.ai Pro and Max subscribers … and
  only after the first API response in the session." An API-key user can be wired and still never
  see a reading. After wiring, the meter should say "wired · a reading lands after the next reply",
  not ask again.
- **Workspace trust.** A status line stays blank in a folder until its trust dialog is accepted.
  That isn't Signal's to fix.

## Not tried

- **[H]** A real Claude Code session drawing the wrapped line and a reading reaching the Field. The
  trials ran each command through `bash -c` as Claude Code does, not through Claude Code itself.
  #158's first done-when checks it.
- The macOS/Linux shell. The docs say only "runs in a shell." `bash -c` around the old command
  matches bash and sh. A zsh-only inline command is unlikely, and it would show as a changed print
  on the first click, which undo reverses.
