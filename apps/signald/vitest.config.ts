import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { defineConfig } from 'vitest/config';

// Tests never touch the real ~/.signal: loadConfig() reads SIGNAL_HOME first.
export default defineConfig({
  test: { env: { SIGNAL_HOME: join(tmpdir(), `signal-test-${process.pid}`) } },
});
