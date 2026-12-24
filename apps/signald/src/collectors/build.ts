import type { ServedBuild } from '@signal/shared';
import { readServedBuild, readStartedOn, type StartedOn } from '../git/build.js';
import { TimedOut } from '../run.js';
import type { Collector } from './collector.js';

export interface BuildOptions {
  /** Where to find the checkout; defaults to the one this file is in. Tests pass a temp repo. */
  from?: string;
  /** The branch Signal should be serving. */
  base?: string;
  /** How often to compare against `origin/<base>` again, which moves whenever anyone fetches. */
  pollMs?: number;
  log?: (message: string) => void;
}

/**
 * The served build (#126): the branch and commit signald started on, read once, and how far
 * that commit is behind and ahead of `origin/main`, read again every minute. It publishes
 * `build.checked` when that changes, which the Field header turns into a notice.
 */
export function buildCollector(options: BuildOptions = {}): Collector {
  const log = options.log ?? ((message) => console.log(`build: ${message}`));
  return {
    name: 'build',
    async start(ctx) {
      /** Undefined until git has answered; null when this isn't a git checkout. */
      let started: StartedOn | null | undefined;
      let held: ServedBuild | null = null;
      let stopped = false;
      const look = async () => {
        if (started === undefined) {
          started = await readStartedOn(options.from);
          if (!started) log('not running from a git checkout; nothing to compare');
        }
        if (!started) return;
        const build = await readServedBuild(started, options.base);
        if (stopped || JSON.stringify(build) === JSON.stringify(held)) return;
        held = build;
        ctx.publish({ kind: 'build.checked', build });
        log(describeBuild(build));
      };
      // #331: a git that never came back says nothing about the build; the next check asks again.
      const check = () =>
        look().catch((err: unknown) => {
          if (!(err instanceof TimedOut)) throw err;
          log(`${err.message}; keeping what was read before`);
        });
      await check();
      const timer = setInterval(() => void check(), options.pollMs ?? 60_000);
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    },
  };
}

function describeBuild(b: ServedBuild): string {
  const where = `${b.branch ?? '(detached)'} @ ${b.commit.slice(0, 7)}`;
  if (b.behind === null) return `serving ${where}; no origin/${b.base} to compare with`;
  return `serving ${where}, ${b.behind} behind and ${b.ahead} ahead of origin/${b.base}`;
}
