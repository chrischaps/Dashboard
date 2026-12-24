import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it, onTestFinished } from 'vitest';
import { run } from './run.js';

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
