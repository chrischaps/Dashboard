import { existsSync, watch, type FSWatcher } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { SignalEvent, Skill, Snapshot } from '@signal/shared';
import { scanSkills, type SkillRoots } from '../skills/read.js';
import type { Collector } from './collector.js';

export interface SkillsOptions {
  /** `~/.claude`; tests point it at a fixture. */
  claudeHome?: string;
  /** How long after a change's first fs event the skills are read again. */
  debounceMs?: number;
  /** A full rescan on a timer: plugin installs, synced plugins, anything no watcher saw. */
  rescanMs?: number;
  /** How often to check whether the registry's projects changed. */
  projectCheckMs?: number;
  log?: (message: string) => void;
}

/**
 * The skills registry (DESIGN.md §8, #24): every SKILL.md Claude Code would offer, global,
 * per project and from enabled plugins, with its `dashboard:` block parsed. It watches the
 * skill folders and rescans on a timer, and publishes what changed as one `skills.synced`.
 *
 * Watching is shallow on purpose where it must be: a project's `.claude` also holds its
 * worktrees, so only `.claude/skills` is watched deeply, and `.claude` itself only for a
 * `skills` folder coming or going. It only reads.
 */
export function skillsCollector(options: SkillsOptions = {}): Collector {
  const claudeHome = options.claudeHome ?? join(homedir(), '.claude');
  const log = options.log ?? ((message) => console.log(`skills: ${message}`));
  return {
    name: 'skills',
    start(ctx) {
      const watchers = new Map<string, FSWatcher>();
      let timer: NodeJS.Timeout | undefined;
      let running: Promise<void> | undefined;
      let again = false;
      let stopped = false;
      let first = true;
      let projectsKey = '';

      const roots = (): SkillRoots => ({
        claudeHome,
        projects: Object.values(ctx.snapshot().projects).map((p) => ({ id: p.id, path: p.path })),
      });

      const pass = (): Promise<void> => {
        if (running) {
          again = true;
          return running;
        }
        running = (async () => {
          do {
            again = false;
            const r = roots();
            projectsKey = keyOf(r);
            rewatch(r);
            const skills = await scanSkills(r);
            if (stopped) return;
            const events = diffSkills(ctx.snapshot(), skills);
            if (events.length > 0) ctx.publish(...events);
            if (first) {
              const docked = skills.filter((s) => s.dashboard).length;
              log(`${skills.length} skills (${docked} with a dashboard block)`);
              for (const s of skills) if (s.problem) log(`${s.path}: ${s.problem}`);
              first = false;
            }
          } while (again && !stopped);
        })()
          .catch((err) => log(`pass failed: ${(err as Error).message}`))
          .finally(() => (running = undefined));
        return running;
      };
      // A burst gets one pass, `debounceMs` after its first event. Not reset by later ones: a
      // deleted folder's watcher can fire without end on Windows, and a pass must still run.
      const schedule = () => {
        if (timer) return;
        timer = setTimeout(() => {
          timer = undefined;
          void pass();
        }, options.debounceMs ?? 250);
      };

      const watchAt = (dir: string, recursive: boolean, only?: (file: string) => boolean) => {
        const key = `${dir}|${recursive}`;
        if (watchers.has(key) || !existsSync(dir)) return;
        try {
          const w = watch(dir, { recursive }, (_event, file) => {
            if (!existsSync(dir)) {
              // Gone: stop listening to it. The next pass watches it again if it comes back.
              w.close();
              watchers.delete(key);
              schedule();
            } else if (!only || file === null || only(file)) schedule();
          });
          // A watched folder that's deleted errors on Windows; the next pass re-watches.
          w.on('error', () => {
            w.close();
            watchers.delete(key);
            schedule();
          });
          watchers.set(key, w);
        } catch (err) {
          log(`can't watch ${dir}: ${(err as Error).message}`);
        }
      };

      /** Watches what exists now; the next pass picks up folders that appear later. */
      const rewatch = (r: SkillRoots) => {
        const wanted = new Set<string>();
        const want = (dir: string, recursive: boolean, only?: (file: string) => boolean) => {
          wanted.add(`${dir}|${recursive}`);
          watchAt(dir, recursive, only);
        };
        want(join(claudeHome, 'skills'), true);
        // settings.json (enabledPlugins), and a `skills` folder appearing.
        want(claudeHome, false, (f) => f === 'settings.json' || f === 'skills');
        want(join(claudeHome, 'plugins'), false, (f) => f === 'installed_plugins.json');
        for (const p of r.projects) {
          const dotClaude = join(p.path, '.claude');
          // `.claude` itself only for `skills` coming or going; inside `skills`, everything.
          want(dotClaude, false, (f) => f === 'skills');
          want(join(dotClaude, 'skills'), true);
        }
        for (const [key, w] of watchers)
          if (!wanted.has(key)) {
            w.close();
            watchers.delete(key);
          }
      };

      void pass();
      const rescan = setInterval(() => void pass(), options.rescanMs ?? 60_000);
      // The registry names projects after the first pass, and can add or drop one later.
      const projectCheck = setInterval(() => {
        if (keyOf(roots()) !== projectsKey) void pass();
      }, options.projectCheckMs ?? 5_000);

      return async () => {
        stopped = true;
        clearTimeout(timer);
        clearInterval(rescan);
        clearInterval(projectCheck);
        for (const w of watchers.values()) w.close();
        await running;
      };
    },
  };
}

const keyOf = (r: SkillRoots) =>
  r.projects
    .map((p) => `${p.id}=${p.path}`)
    .sort()
    .join('\n');

/** What a fresh scan changes against the store: one `skills.synced`, or nothing. */
export function diffSkills(state: Snapshot, skills: Skill[]): SignalEvent[] {
  const fresh = new Map(skills.map((s) => [s.id, s]));
  const upserted = skills.filter((s) => !same(state.skills[s.id], s));
  const removed = Object.keys(state.skills).filter((id) => !fresh.has(id));
  return upserted.length + removed.length > 0 ? [{ kind: 'skills.synced', upserted, removed }] : [];
}

/** Equal as data, whatever order their keys came back from SQLite in. */
function same(a: Skill | undefined, b: Skill): boolean {
  return a !== undefined && stable(a) === stable(b);
}

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  );
