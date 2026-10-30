// Spike #157: try every statusLine shape against statusline-wire.mjs in a throwaway HOME, running
// each command the way Claude Code does on Git Bash (bash -c, the status line JSON on stdin).
//   node docs/spikes/statusline-try.mjs scripts/usage-hook.sh
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { unwire, wire } from './statusline-wire.mjs';

// execa with an argument array, as DESIGN §5 has it. `bash -c` is what's under test: Claude Code
// runs the status line command in a shell, so the trial does too.
const signald = resolve(import.meta.dirname, '../../apps/signald');
const { execaSync } = await import(pathToFileURL(`${signald}/node_modules/execa/index.js`).href);
const bash = (command, opts) =>
  execaSync('bash', ['-c', command], { reject: false, stripFinalNewline: false, ...opts });

const hookSource = process.argv[2];
const input = JSON.stringify({
  model: { display_name: 'Opus' },
  workspace: { current_dir: '/home/u/dev/Dashboard' },
  rate_limits: { five_hour: { used_percentage: 42, resets_at: 1793340000 }, seven_day: { used_percentage: 17, resets_at: 1793800000 } },
});

const run = (home, command) => {
  const r = bash(command, { input, env: { HOME: home } });
  return { out: r.stdout, err: r.stderr.trim(), code: r.exitCode };
};

const SCRIPT = `#!/usr/bin/env bash
input=$(cat)
printf '%s · %s' "$(echo "$input" | jq -r .model.display_name)" "$(basename "$(echo "$input" | jq -r .workspace.current_dir)")"
`;
const INLINE = `input=$(cat); echo "[$(echo "$input" | jq -r '.model.display_name')] 📁 $(basename "$(echo "$input" | jq -r '.workspace.current_dir')")"`;
const OWN_SCRIPT_WITH_HOOK = `#!/usr/bin/env bash
input=$(cat)
printf '%s' "$input" | bash "$HOOK"
printf 'mine: %s' "$(echo "$input" | jq -r .model.display_name)"
`;

const shapes = [
  { name: 'no settings file', settings: null },
  { name: 'settings, no statusLine', settings: { model: 'opus', permissions: { allow: ['Bash(git:*)'] } } },
  { name: 'bare script command', settings: { model: 'opus', statusLine: { type: 'command', command: 'bash ~/.claude/statusline-command.sh' } } },
  { name: 'inline shell: pipes, quotes, $(…), emoji', settings: { statusLine: { type: 'command', command: INLINE, padding: 0 } } },
  { name: "user's script already calls the hook", settings: { statusLine: { type: 'command', command: 'bash ~/.claude/own.sh' } } },
  { name: 'wired by hand (README wrapper)', settings: { statusLine: { type: 'command', command: 'bash ~/dev/Dashboard/scripts/usage-hook.sh bash ~/.claude/statusline-command.sh' } } },
  { name: 'unknown shape', settings: { statusLine: { type: 'text', text: 'hi' } } },
];

const rows = [];
for (const s of shapes) {
  const home = mkdtempSync(join(tmpdir(), 'spike157-'));
  const claude = join(home, '.claude');
  const signal = join(home, '.signal');
  mkdirSync(claude, { recursive: true });
  writeFileSync(join(claude, 'statusline-command.sh'), SCRIPT);
  writeFileSync(join(claude, 'own.sh'), OWN_SCRIPT_WITH_HOOK.replace('$HOOK', join(signal, 'usage-hook.sh').replaceAll('\\', '/')));
  const settingsPath = join(claude, 'settings.json');
  if (s.settings) writeFileSync(settingsPath, JSON.stringify(s.settings, null, 2) + '\n');
  const original = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : null;
  const before = s.settings?.statusLine?.command ? run(home, s.settings.statusLine.command) : { out: '', code: 0 };

  const first = wire({ settingsPath, signalHome: signal, hookSource });
  const afterText = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : null;
  const after = afterText ? JSON.parse(afterText).statusLine : undefined;
  const ran = after?.command ? run(home, after.command) : null;
  const usageFiles = existsSync(join(signal, 'usage')) ? readdirSync(join(signal, 'usage')) : [];
  const second = wire({ settingsPath, signalHome: signal, hookSource });
  const unchanged = (existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : null) === afterText;
  const undo = unwire({ signalHome: signal });
  const restored = (existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : null);
  const sameAsOriginal =
    original == null ? JSON.stringify(JSON.parse(restored ?? '{}')) === '{}' : JSON.stringify(JSON.parse(restored)) === JSON.stringify(JSON.parse(original));

  rows.push({
    shape: s.name,
    first: first.action,
    command: after?.command ?? '(none)',
    printsBefore: before.out,
    printsAfter: ran?.out ?? '',
    samePrint: ran ? ran.out === before.out : null,
    stderr: ran?.err || '',
    reading: usageFiles.length > 0,
    second: second.action,
    secondChangedNothing: unchanged,
    undo: undo.action,
    undoRestored: sameAsOriginal,
    why: first.why ?? '',
  });
}

// The README's wrapper form, applied to the inline shape by plain prefixing: what goes wrong.
{
  const home = mkdtempSync(join(tmpdir(), 'spike157-naive-'));
  const hook = join(home, 'usage-hook.sh');
  writeFileSync(hook, readFileSync(hookSource));
  const naive = `bash '${hook.replaceAll('\\', '/')}' ${INLINE}`;
  const r = run(home, naive);
  const reading = existsSync(join(home, '.signal', 'usage')) && readdirSync(join(home, '.signal', 'usage')).length > 0;
  rows.push({ shape: 'NAIVE prefix wrap of the inline shell', command: naive, printsBefore: run(home, INLINE).out, printsAfter: r.out, stderr: r.err, reading });
}

// After unwire with a hand edit in between: undo refuses rather than clobbering.
{
  const home = mkdtempSync(join(tmpdir(), 'spike157-edit-'));
  const settingsPath = join(home, '.claude', 'settings.json');
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(settingsPath, JSON.stringify({ statusLine: { type: 'command', command: 'echo hi' } }, null, 2));
  wire({ settingsPath, signalHome: join(home, '.signal'), hookSource });
  const s = JSON.parse(readFileSync(settingsPath, 'utf8'));
  s.statusLine.command += ' # edited';
  writeFileSync(settingsPath, JSON.stringify(s, null, 2));
  rows.push({ shape: 'undo after the user edited the wired line', undo: unwire({ signalHome: join(home, '.signal') }) });
}

// Claude Code blanks the line when the command exits non-zero. Does the wrapper keep that?
{
  const hook = hookSource.replaceAll('\\', '/');
  const exits = {};
  for (const [name, cmd] of [
    ['original', 'echo partial; exit 1'],
    ['wrapped', `bash '${hook}' bash -c 'echo partial; exit 1'`],
  ]) {
    const r = bash(cmd, { input: '{}' });
    exits[name] = { prints: r.stdout, exit: r.exitCode };
  }
  rows.push({ shape: 'inner command exits 1', ...exits });
}

console.log(JSON.stringify(rows, null, 2));
