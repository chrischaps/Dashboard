// Spike #157 prototype, not for merge: wire / unwire Signal's usage hook into a Claude Code
// settings file. The hook is copied to a fixed place in Signal's home, so the command never
// names a checkout. An existing status line is wrapped whole, as one quoted string, so any
// shell in it (pipes, $(...), quotes) runs exactly as before.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const q = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
const slashes = (p) => p.replaceAll('\\', '/');

/** The command Signal writes: the hook alone, or the hook wrapping the old command. */
export function wrapped(hook, inner) {
  const h = q(slashes(hook));
  return inner == null ? `bash ${h}` : `bash ${h} bash -c ${q(inner)}`;
}

/** The old command back out of one Signal wrote, or undefined if Signal didn't write it. */
export function unwrapped(hook, command) {
  const h = q(slashes(hook));
  if (command === `bash ${h}`) return null;
  const head = `bash ${h} bash -c `;
  if (!command.startsWith(head)) return undefined;
  const body = command.slice(head.length);
  // Inverse of q(): '...'\''...' → the original string.
  if (!/^'(?:[^']|'\\'')*'$/.test(body)) return undefined;
  return body.slice(1, -1).replaceAll(`'\\''`, "'");
}

export function plan(settings, hook) {
  const sl = settings.statusLine;
  if (sl == null) return { action: 'add', statusLine: { type: 'command', command: wrapped(hook, null) } };
  if (sl.type !== 'command' || typeof sl.command !== 'string')
    return { action: 'refuse', why: `statusLine has a shape Signal doesn't know: ${JSON.stringify(sl)}` };
  if (unwrapped(hook, sl.command) !== undefined) return { action: 'already' };
  if (sl.command.includes('usage-hook.sh')) return { action: 'already', why: 'wired by hand' };
  return { action: 'wrap', statusLine: { ...sl, command: wrapped(hook, sl.command) } };
}

/** Wire it: back up, write the new statusLine atomically, and record what was there. */
export function wire({ settingsPath, signalHome, hookSource }) {
  const hook = join(signalHome, 'usage-hook.sh');
  mkdirSync(signalHome, { recursive: true });
  copyFileSync(hookSource, hook);
  const text = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : null;
  const settings = text == null ? {} : JSON.parse(text);
  const p = plan(settings, hook);
  if (p.action !== 'add' && p.action !== 'wrap') return p;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backups = join(signalHome, 'backups');
  mkdirSync(backups, { recursive: true });
  const backup = join(backups, `settings-${stamp}.json`);
  if (text != null) writeFileSync(backup, text);
  const indent = text?.match(/^\{\r?\n([ \t]+)"/)?.[1] ?? '  ';
  const next = { ...settings, statusLine: p.statusLine };
  atomic(settingsPath, JSON.stringify(next, null, indent) + '\n');
  writeFileSync(
    join(signalHome, 'statusline-wired.json'),
    JSON.stringify({ settingsPath, before: settings.statusLine ?? null, after: p.statusLine, backup: text == null ? null : backup, at: stamp }, null, 2),
  );
  return { ...p, backup: text == null ? null : backup };
}

/** Undo: put back only the statusLine, and only if it's still the one Signal wrote. */
export function unwire({ signalHome }) {
  const recordPath = join(signalHome, 'statusline-wired.json');
  if (!existsSync(recordPath)) return { action: 'nothing', why: 'Signal never wired it' };
  const record = JSON.parse(readFileSync(recordPath, 'utf8'));
  const text = readFileSync(record.settingsPath, 'utf8');
  const settings = JSON.parse(text);
  if (JSON.stringify(settings.statusLine) !== JSON.stringify(record.after))
    return { action: 'refuse', why: 'the status line changed since Signal wired it' };
  const next = { ...settings };
  if (record.before == null) delete next.statusLine;
  else next.statusLine = record.before;
  const indent = text.match(/^\{\r?\n([ \t]+)"/)?.[1] ?? '  ';
  atomic(record.settingsPath, JSON.stringify(next, null, indent) + '\n');
  renameSync(recordPath, recordPath + '.undone');
  return { action: 'unwired' };
}

function atomic(path, body) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.signal-${process.pid}`;
  writeFileSync(tmp, body);
  renameSync(tmp, path);
}
