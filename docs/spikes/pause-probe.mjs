// Spike #152: pause and resume a `claude --bg` session at the two moments the spike calls safe,
// so the pause build (#153) can check the CLI still behaves as docs/spikes/claude-pause.md says.
//
//   idle     launch, wait for `done`, stop, `--bg --resume <uuid> <prompt>`, check that the same id,
//            name and worktree came back and that the conversation remembers a code word.
//   blocked  launch in manual mode on a command that needs approval, wait for `blocked`, stop,
//            resume with "continue", check that it asks again (`blocked` on a permission prompt).
//
// Each session is a throwaway `--worktree` on haiku. It only stops and removes what it started.
//
//   node docs/spikes/pause-probe.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Signal's own subprocess rule (DESIGN §5): execa with argument arrays, never a shell.
const signald = resolve(import.meta.dirname, '../../apps/signald');
const { execa } = await import(pathToFileURL(`${signald}/node_modules/execa/index.js`).href);

const BACKGROUNDED = /^backgrounded · ([0-9a-f]{8})/m;
const RESUME = 'You were paused and resumed. Continue where you left off.';

const claude = (args) => execa('claude', args, { reject: false, windowsHide: true });
const agents = async () => JSON.parse((await execa('claude', ['agents', '--json', '--all'])).stdout);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const row = async (id) => (await agents()).find((a) => a.id === id);

async function until(id, ok, ms = 120_000) {
  const t0 = performance.now();
  for (;;) {
    const r = await row(id);
    if (r && ok(r)) return { row: r, ms: Math.round(performance.now() - t0) };
    if (performance.now() - t0 > ms) return { row: r, ms: null };
    await sleep(500);
  }
}

// The assistant's text replies, from the transcript (claude-bg.md §3).
function replies(sessionId) {
  const projects = resolve(homedir(), '.claude/projects');
  for (const dir of readdirSync(projects)) {
    const file = resolve(projects, dir, `${sessionId}.jsonl`);
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    return text
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .filter((l) => l.type === 'assistant')
      .flatMap((l) => l.message.content.filter((c) => c.type === 'text').map((c) => c.text));
  }
  return [];
}

async function probe(kind) {
  const tag = `${kind}-${Date.now().toString(36)}`;
  const args =
    kind === 'idle'
      ? ['--permission-mode', 'dontAsk', 'Remember the code word HERON. Reply with the single word OK and stop.']
      : ['--permission-mode', 'manual', 'Use the Bash tool to run exactly: git commit --allow-empty -m "pause probe". Then reply with the hash.'];
  const launch = await claude(['--bg', '-n', `#152 pause-probe ${tag}`, '--model', 'haiku', '--worktree', `pause-probe-${tag}`, ...args]);
  const id = launch.stdout.match(BACKGROUNDED)?.[1];
  if (!id) throw new Error(`launch failed (exit ${launch.exitCode}):\n${launch.stdout}${launch.stderr}`);

  const before = await until(id, (r) => r.state === (kind === 'idle' ? 'done' : 'blocked'));
  const stop = await claude(['stop', id]);
  const stopped = await row(id);
  const resume = await claude([
    '--bg',
    '--resume',
    before.row.sessionId,
    kind === 'idle' ? 'What was the code word? Reply with it only.' : RESUME,
  ]);
  const after = await until(id, (r) =>
    kind === 'idle' ? r.state === 'done' && r.status === 'idle' : r.waitingFor === 'permission prompt',
  );
  const out = {
    kind,
    id,
    before: { state: before.row.state, status: before.row.status, waitingFor: before.row.waitingFor, cwd: before.row.cwd },
    stop: { exit: stop.exitCode, out: stop.stdout.trim(), rowState: stopped?.state, rowCwd: stopped?.cwd },
    resume: { exit: resume.exitCode, out: resume.stdout.trim().split('\n').slice(0, 2).join('\n') },
    after: { ms: after.ms, state: after.row?.state, status: after.row?.status, waitingFor: after.row?.waitingFor, name: after.row?.name, cwd: after.row?.cwd },
    sameId: resume.stdout.match(BACKGROUNDED)?.[1] === id,
    sameCwd: after.row?.cwd === before.row.cwd,
    lastReply: replies(before.row.sessionId).at(-1),
  };
  await claude(['stop', id]);
  const rm = await claude(['rm', id]);
  // The blocked probe's commit may have landed if someone approved it; it's a throwaway.
  const token = rm.stdout.match(/--discard-unpushed (\S+)/)?.[1];
  out.rm = token ? (await claude(['rm', id, '--discard-unpushed', token])).stdout.trim() : rm.stdout.trim();
  return out;
}

console.log(JSON.stringify([await probe('idle'), await probe('blocked')], null, 2));
