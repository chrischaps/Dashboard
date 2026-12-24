import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execa, type ResultPromise } from 'execa';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { endTree } from './actions/tree.js';
import { run } from './run.js';
import { Store } from './store/store.js';
import { fakeCommands, pathWith } from './testing/fake-commands.js';

// The daemon itself, started as `pnpm start` starts it, on the demo's data in a throwaway home.

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));

/** A port nothing is using, so this never meets a running Signal. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** Runs signald with `preload` loaded first, until it exits. */
async function signald(preload: string, args: string[]) {
  const home = mkdtempSync(join(tmpdir(), 'signal-main-'));
  const first = join(home, 'preload.mjs');
  writeFileSync(first, preload);
  return run(
    process.execPath,
    ['--import', 'tsx', '--import', pathToFileURL(first).href, 'src/main.ts', '--fake', ...args],
    {
      cwd: PACKAGE,
      env: { SIGNAL_HOME: home, SIGNAL_CONFIG: join(home, 'none.json') },
      // A test that times out mustn't leave a daemon behind.
      onSpawn: (pid) =>
        onTestFinished(() => {
          try {
            process.kill(pid);
          } catch {
            // It has exited, as it should have.
          }
        }),
    },
  );
}

// 30 s: a whole daemon starts here, slowly when every other test file is running too.
describe('signald', { timeout: 30_000 }, () => {
  it('logs a background task that fails, and goes on answering (#330)', async () => {
    const port = await freePort();
    // Once signald is up, something fails with nobody to catch it; then it's asked for a page.
    const preload = `
      const timer = setInterval(async () => {
        const up = () => fetch('http://127.0.0.1:${port}/').then(() => true, () => false);
        if (!(await up())) return;
        clearInterval(timer);
        void Promise.reject(new Error('a slip'));
        setTimeout(async () => {
          console.log((await up()) ? 'STILL UP' : 'GONE');
          process.exit();
        }, 100);
      }, 100);`;
    const { stdout } = await signald(preload, ['--port', String(port)]);
    expect(stdout).toContain('signald: a background task failed: Error: a slip');
    expect(stdout).toContain('STILL UP');
  });

  it('still exits when it fails to start', async () => {
    // A folder can't be opened as the store. Its own port and the message, because a running Signal
    // holding 4317 ends this one too, and would pass for the reason meant here.
    const port = await freePort();
    const { stdout, stderr, exitCode } = await signald('', [
      '--port',
      String(port),
      '--db',
      tmpdir(),
    ]);
    expect(exitCode).toBe(1);
    expect(stderr).toContain('unable to open database file');
    expect(stdout).not.toContain('a background task failed');
  });
});

// #331: on a home of its own, with git, gh and claude that never return.
describe('signald with every first read hanging', () => {
  let dir: string;
  let child: ResultPromise;
  let startedMs: number;
  let port: number;
  let said = '';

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
