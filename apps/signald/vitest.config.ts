import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { defineConfig } from 'vitest/config';

// Tests never touch the real ~/.signal: loadConfig() reads SIGNAL_HOME first.
// 15 s, not vitest's 5 s: the git and watcher tests run real git and real fs.watch, and on CI's
// Windows runners (and with parallel sessions on this machine) they passed slowly but timed out.
export default defineConfig({
  test: {
    env: { SIGNAL_HOME: join(tmpdir(), `signal-test-${process.pid}`) },
    testTimeout: 15_000,
  },
});
