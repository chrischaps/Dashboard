import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa, type ResultPromise } from 'execa';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { endTree } from './actions/tree.js';
import { Store } from './store/store.js';
import { fakeCommands, pathWith } from './testing/fake-commands.js';

// #331: signald itself, started on a home of its own, whose first reads never return.

let dir: string;
let child: ResultPromise;
let startedMs: number;
let port: number;
let said = '';

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'signal-main-')).replaceAll('\\', '/');
  const home = `${dir}/signal`;
  for (const d of [home, `${dir}/dev/Known/.git`, `${dir}/vault`])
    mkdirSync(d, { recursive: true });
  writeFileSync(`${home}/token`, 'a'.repeat(64));
  writeFileSync(
    `${home}/config.local.json`,
    JSON.stringify({ roots: [`${dir}/dev`], vault: `${dir}/vault` }),
  );
  // What the last signald knew.
  const store = Store.open({ path: `${home}/signal.db` });
  store.publish({
    kind: 'project.upserted',
    project: {
      id: 't/known',
      name: 'Known',
      path: `${dir}/dev/Known`,
      remote: null,
      aliases: ['Known'],
      hidden: false,
      links: [],
    },
  });
  store.close();

  const fakes = fakeCommands(dir);
  for (const name of ['git', 'gh', 'claude'] as const) fakes.hang(name);
  port = await freePort();
  startedMs = Date.now();
  child = execa(process.execPath, ['--import', 'tsx', 'src/main.ts', '--port', String(port)], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: {
      ...process.env,
      PATH: pathWith(fakes.bin),
      SIGNAL_HOME: home,
      HOME: dir,
      USERPROFILE: dir,
    },
    reject: false,
    stdin: 'ignore',
  });
  child.stdout!.on('data', (d) => (said += d));
  child.stderr!.on('data', (d) => (said += d));
});

afterAll(async () => {
  await endTree({ pid: child.pid!, createdMs: startedMs });
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}, 60_000);

describe('signald with every first read hanging', () => {
  it('serves, with the last state it knew', { timeout: 60_000 }, async () => {
    // Well inside the first read's 60 s: nothing has come back yet.
    await vi
      .waitFor(
        async () => {
          const res = await fetch(`http://127.0.0.1:${port}/api/health`);
          expect(res.status).toBe(200);
        },
        { timeout: 40_000, interval: 100 },
      )
      .catch((e: Error) => {
        throw new Error(`${e.message}\nsignald said:\n${said}`);
      });
    const res = await fetch(`http://127.0.0.1:${port}/events?token=${'a'.repeat(64)}`);
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = '';
    while (!text.includes('\n\n')) text += (await reader.read()).value ?? '';
    await reader.cancel();
    expect(text).toContain('"t/known"');
    expect(said).not.toMatch(/sessions: \d+ sessions/);
  });
});
