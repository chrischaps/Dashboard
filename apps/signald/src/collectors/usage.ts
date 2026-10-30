import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { parseStatusLine, type UsageReading } from '@signal/shared';
import type { Collector } from './collector.js';

export interface UsageOptions {
  /** Where the status-line hook writes `<host>.json`: `$SIGNAL_USAGE_DIR`, else `~/.signal/usage`. */
  dir?: string;
  /** How long a burst of writes settles before the files are read. */
  debounceMs?: number;
  /** A read on a timer, for what no watcher sees (a synced folder, a missed event). */
  pollMs?: number;
  /**
   * The same numbers are re-published once a reading is this much newer, so the meter's age
   * keeps up while Claude Code is drawing status lines. A change in a number always publishes.
   */
  refreshMs?: number;
  log?: (message: string) => void;
}

export const defaultUsageDir = (env: NodeJS.ProcessEnv = process.env): string =>
  env.SIGNAL_USAGE_DIR ?? join(homedir(), '.signal', 'usage');

/**
 * Claude usage (#88): the session and weekly limits from Claude Code's status line. The hook
 * (`scripts/usage-hook.sh`) writes each status line's input JSON to `<dir>/<host>.json`; this
 * reads every file there and publishes the newest reading. The limits are the account's, so the
 * newest file wins whichever machine wrote it; point every machine's dir at one synced folder
 * and each sees them all. It only reads, and how old a reading is stays in the reading: the UI
 * calls it stale by the clock (`usageFreshness`), so no timer has to publish that.
 */
export function usageCollector(options: UsageOptions = {}): Collector {
  const dir = options.dir ?? defaultUsageDir();
  const log = options.log ?? ((message) => console.log(`usage: ${message}`));
  const refreshMs = options.refreshMs ?? 5 * 60_000;
  return {
    name: 'usage',
    start(ctx) {
      let timer: NodeJS.Timeout | undefined;
      let watcher: FSWatcher | undefined;
      let said = '';
      const say = (message: string) => {
        if (message !== said) log((said = message));
      };

      // #31: how old the reading is stays in the reading; this says whether there is one.
      const health = ctx.health('usage', options.pollMs ?? 30_000);
      const pass = () => {
        const reading = newestReading(dir, say);
        if (!reading) {
          health.fail({
            code: 'no-reading',
            message: 'no usage reading yet',
            hint: 'Wire the status line from the usage meter on the Field (it calls ~/.signal/usage-hook.sh); a reading lands after the next reply.',
          });
          return;
        }
        health.ok();
        const held = ctx.snapshot().usage.latest;
        if (!changed(held, reading, refreshMs)) return;
        ctx.publish({ kind: 'usage.reading', reading });
        say(`reading from ${reading.host}`);
      };
      const schedule = () => {
        clearTimeout(timer);
        timer = setTimeout(pass, options.debounceMs ?? 200);
      };
      const rewatch = () => {
        if (watcher) return;
        try {
          mkdirSync(dir, { recursive: true });
          watcher = watch(dir, schedule);
          watcher.on('error', () => {
            watcher?.close();
            watcher = undefined;
          });
        } catch (err) {
          say(`can't watch ${dir}: ${(err as Error).message}`);
        }
      };

      rewatch();
      pass();
      const interval = setInterval(() => {
        rewatch();
        pass();
      }, options.pollMs ?? 30_000);
      return () => {
        clearTimeout(timer);
        clearInterval(interval);
        watcher?.close();
      };
    },
  };
}

/**
 * The newest reading among the hook's files, by when each was written. A file without
 * `rate_limits`, or one that doesn't parse (caught mid-write), is passed over.
 */
export function newestReading(
  dir: string,
  log: (message: string) => void = () => {},
): UsageReading | null {
  if (!existsSync(dir)) {
    log(`no ${dir} yet: wire usage-hook.sh into the status line from the Field's usage meter`);
    return null;
  }
  let best: UsageReading | null = null;
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch (err) {
    log(`can't read ${dir}: ${(err as Error).message}`);
    return null;
  }
  for (const name of names) {
    const path = join(dir, name);
    try {
      const observedAt = statSync(path).mtime.toISOString();
      if (best && best.observedAt >= observedAt) continue;
      const reading = parseStatusLine(
        JSON.parse(readFileSync(path, 'utf8')),
        basename(name, '.json'),
        observedAt,
      );
      if (reading) best = reading;
    } catch {
      // Half-written or gone between the listing and the read: the next pass gets it.
    }
  }
  if (!best) log(`no reading in ${dir} yet: Claude Code adds rate_limits after a first reply`);
  return best;
}

/** Worth publishing: the first reading, a newer one whose numbers moved, or a much newer one. */
export function changed(held: UsageReading | null, next: UsageReading, refreshMs: number): boolean {
  if (!held) return true;
  if (next.observedAt <= held.observedAt) return false;
  const numbers = (r: UsageReading) => JSON.stringify([r.session, r.week, r.tiers, r.host]);
  if (numbers(held) !== numbers(next)) return true;
  return Date.parse(next.observedAt) - Date.parse(held.observedAt) >= refreshMs;
}
