// Measures the cold-start re-paint (DESIGN.md §10: under 500 ms): seed a store the size of a
// busy workshop, then start signald on it again and again, timing process spawn → the first
// `/events` snapshot fully received. Run: pnpm --filter @signal/signald repaint
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import type { SignalEvent } from '@signal/shared';
import { Store } from '../src/store/store.js';

const RUNS = 7;
const PORT = 4399;
const at = new Date().toISOString();

// A throwaway Signal home, with a token we know, so the run never touches ~/.signal.
const home = mkdtempSync(join(tmpdir(), 'signal-repaint-'));
const TOKEN = 'repaint';
writeFileSync(join(home, 'token'), TOKEN);
const db = join(home, 'signal.db');
const store = Store.open({ path: db });
const events: SignalEvent[] = [];
for (let p = 0; p < 18; p++) {
  const id = `project-${p}`;
  events.push({
    kind: 'project.upserted',
    project: {
      id,
      name: `Project ${p}`,
      path: `~/dev/${id}`,
      remote: null,
      aliases: [],
      hidden: false,
      links: [],
    },
  });
  for (let n = 1; n <= 20; n++) {
    events.push({
      kind: 'issue.updated',
      issue: {
        projectId: id,
        n,
        title: `An issue title of ordinary length, number ${n}`,
        state: n % 3 ? 'open' : 'closed',
        labels: ['m1', 'ui'],
        updatedAt: at,
        claimedBy: null,
        claimedAt: null,
      },
    });
  }
  for (let w = 0; w < 3; w++) {
    events.push({
      kind: 'worktree.upserted',
      worktree: {
        path: `~/dev/${id}/.claude/worktrees/w${w}`,
        projectId: id,
        branch: `claude/w${w}`,
        issueN: w + 1,
        dirtyCount: w,
        unmergedCount: 1,
        onDefault: false,
        sizeBytes: 1e9,
        mtime: at,
      },
    });
  }
}
for (let i = 0; i < 170; i++) {
  events.push({
    kind: 'note.added',
    note: {
      path: `Vault/Note ${i}.md`,
      title: `Note ${i}`,
      date: '2026-10-28',
      projectId: null,
      cloudOnly: i % 2 === 0,
      mtime: at,
    },
  });
}
// Fill the event log to its retention limit, as a long-running daemon would.
while (events.length < 10_000) {
  events.push({
    kind: 'session.status',
    session: {
      sessionId: `s${events.length % 30}`,
      pid: 1000 + (events.length % 30),
      projectId: 'project-1',
      cwd: '~/dev/project-1',
      kind: 'local',
      name: `session ${events.length % 30}`,
      status: 'working',
      issueN: 1,
      rssBytes: 3e8,
      startedAt: at,
      seenAt: at,
    },
  });
}
store.publishAll(events);
const shape = store.snapshot();
store.close();
console.log(
  `seeded ${db}: ${events.length} events, ${Object.keys(shape.issues).length} issues, ` +
    `${Object.keys(shape.worktrees).length} worktrees, ${Object.keys(shape.notes).length} notes, ` +
    `${Object.keys(shape.sessions).length} sessions`,
);

async function once(): Promise<{ total: number; bytes: number }> {
  const t0 = performance.now();
  const child = execa(
    process.execPath,
    ['--import', 'tsx', 'src/main.ts', '--db', db, '--port', String(PORT)],
    { stdio: 'ignore', env: { SIGNAL_HOME: home }, reject: false },
  );
  try {
    for (;;) {
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/events?token=${TOKEN}`);
        if (!res.ok) throw new Error(`/events answered ${res.status}, not a snapshot`);
        const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
        let text = '';
        while (!/event: snapshot\n(?:.*\n)*?\n/.test(text)) {
          const { value, done } = await reader.read();
          if (done) throw new Error('stream ended before the snapshot');
          text += value;
        }
        const total = performance.now() - t0;
        await reader.cancel();
        return { total, bytes: text.length };
      } catch (err) {
        if ((err as Error).message.includes('snapshot')) throw err;
        await new Promise((r) => setTimeout(r, 5));
      }
    }
  } finally {
    child.kill();
    await child;
  }
}

const times: number[] = [];
for (let i = 0; i < RUNS; i++) {
  const { total, bytes } = await once();
  times.push(total);
  console.log(`run ${i + 1}: ${total.toFixed(0)} ms (snapshot ${(bytes / 1024).toFixed(0)} KB)`);
}
times.sort((a, b) => a - b);
console.log(
  `median ${times[RUNS >> 1]!.toFixed(0)} ms, best ${times[0]!.toFixed(0)} ms, worst ${times.at(-1)!.toFixed(0)} ms`,
);
