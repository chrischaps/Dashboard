import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  gb,
  keptWhy,
  lastRoomRun,
  roomReached,
  sweepKept,
  trimOf,
  type CleanOnClose,
  type KeepFree,
  type RoomHeld,
  type RoomResult,
  type Snapshot,
  type SweepExecuted,
  type SweepItem,
  type SweepKind,
  type SweepPlan,
  type SweepProgress,
  type SweepReport,
} from '@signal/shared';
import type { Runs } from '../actions/runs.js';
import type { Collector } from '../collectors/collector.js';
import { key } from '../registry/scan.js';
import { usableConfig } from './cleanup.js';
import {
  PS,
  executeArgs,
  runExecutor,
  sayIfBehind,
  sweepFiles,
  sweepLock,
  sweepScripts,
  sweepSkill,
  takeInventory,
  type Powershell,
  type SweepLock,
} from './installed.js';
import { sweepNote, writeSweepNote } from './note.js';

export interface RoomOptions {
  /** `keepFree` as it is now, null when off: `roomSettings`. */
  settings: () => Exclude<KeepFree, 'off'> | null;
  /** A project's `cleanOnClose`: one that is off keeps its folders out of this too. */
  mode: (projectId: string, folder?: string) => CleanOnClose;
  powershell: Powershell;
  runs: Runs;
  /** Where the plans, id lists and reports go: `<home>/sweep`. */
  dir: string;
  /** Signal's own `skills/`: what the installed sweep is compared with before it runs (#316). */
  carriedSource: string;
  /** The Vault folder for the note, or null when none is set. */
  vaultDir: () => string | null;
  /** Shared with `cleanupOnClose` and the panel's sweeps (#363), so only one runs at a time. */
  lock?: SweepLock;
  intervalMs?: number;
  /** How long to wait after falling short of the goal, or failing. */
  retryMs?: number;
  now?: () => Date;
  log?: (message: string) => void;
  progress?: (runId: string, progress: SweepProgress | null) => void;
}

const GB = 1024 ** 3;
const RETRY_MS = 60 * 60_000;
/** How long "nothing is safe to take" stands before it's said again. */
const SAID_FOR_MS = 24 * 60 * 60_000;

/** What this takes: build output, never a worktree, a session, a branch or a project cache. */
const BUILD_OUTPUT: readonly SweepKind[] = [
  'worktree-target',
  'repo-target',
  'cargo-cache',
  // The executor comes to these only once nothing that can go whole is left (#352).
  'target-trim',
];

/**
 * Makes room when the disk runs low (#351). The disk collector reads the drive's free space each
 * minute. When it is under `keepFree.belowGb`, this runs Sweep's inventory, hands the executor the
 * build output the plan calls safe, and has it stop at `untilGb`: it deletes the folder written
 * longest ago first, one at a time, and reads the drive after each. Only when those are gone does it
 * trim `incremental/` from the builds of the last week (#352). No rule here says what is safe,
 * and nothing held at review is ever named.
 *
 * It falls short when everything safe has gone. The run then says how far it got and what holds the
 * rest, and the next look is `retryMs` later: an inventory takes minutes, and what is safe changes
 * by the day. A look that finds nothing to take and has said so within a day says nothing. Both
 * survive a restart, read back from the last run.
 */
export function roomKeeper(options: RoomOptions): Collector {
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message) => console.log(`room: ${message}`));
  const retryMs = options.retryMs ?? RETRY_MS;
  const lock = options.lock ?? sweepLock();
  return {
    name: 'room',
    start(ctx) {
      const last = lastRoomRun(Object.values(ctx.snapshot().runs));
      const wasShort = last && !(last.status === 'done' && roomReached(last.result as RoomResult));
      const lastAt = last ? Date.parse(last.endedAt) : 0;
      let waitUntil = wasShort ? lastAt + retryMs : 0;
      let saidShortAt = wasShort && last.status === 'done' ? lastAt : 0;
      /** When the goal was last reached: a reading from before it says nothing about now. */
      let reachedAt = wasShort ? 0 : lastAt;
      let busy = false;

      const tick = async () => {
        if (busy) return;
        busy = true;
        let unlock: (() => void) | null = null;
        try {
          const state = ctx.snapshot();
          const disk = state.disk;
          const want = disk && options.settings();
          if (!disk || !want) return;
          if (disk.freeBytes >= want.belowGb * GB) {
            saidShortAt = 0;
            return;
          }
          if (now().getTime() < waitUntil || Date.parse(disk.checkedAt) <= reachedAt) return;
          unlock = lock.take('room');
          if (!unlock) return;
          // Whatever happens next, a failure waits too, rather than running every minute.
          waitUntil = now().getTime() + retryMs;
          await makeRoom(state, disk.root);
        } catch (err) {
          log(`failed: ${(err as Error).message}`);
        } finally {
          unlock?.();
          busy = false;
        }
      };

      const makeRoom = async (state: Snapshot, root: string) => {
        const scripts = sweepScripts(state);
        if (!scripts) return log('no sweep skill is installed, so no room can be made');
        await sayIfBehind(options, ctx, log);
        // An executor that dropped the flag would take everything safe, not just enough.
        if (!/\$UntilFreeGb\b/.test(await readFile(scripts.execute, 'utf8')))
          return log(
            'the installed sweep skill has no -UntilFreeGb, so no room can be made: sync ~/.claude/skills/sweep from skills/sweep',
          );

        const files = await sweepFiles(options.dir, `room-${now().getTime()}`);
        // Each target/ on its own, even in a worktree that could go whole: worktrees stay here.
        const paths = Object.values(state.worktrees).map((w) => w.path);
        await writeFile(files.targetsFor, paths.join('\n'), 'utf8');
        const inventoryArgs = [
          ...PS,
          '-File',
          scripts.inventory,
          // The drive that was read is the one to sweep.
          '-Root',
          root,
          '-Out',
          files.plan,
          '-TargetsForFile',
          files.targetsFor,
          '-SkipClaudeData',
          '-SkipBranches',
          '-SkipProjectCaches',
        ];
        log('the disk is low: taking an inventory');
        const plan = await takeInventory(options.powershell, inventoryArgs, files.plan);

        // The inventory takes minutes: `keepFree` and the drive count as they are now.
        const want = options.settings();
        if (!want) return void (waitUntil = 0);
        if (plan.disk.freeBytes >= want.belowGb * GB) {
          waitUntil = 0;
          reachedAt = now().getTime();
          return;
        }

        const output = plan.items.filter((i) => BUILD_OUTPUT.includes(i.kind));
        const off = output.filter((i) => isOff(i, plan, ctx.snapshot(), options.mode));
        const mine = output.filter((i) => !off.includes(i));
        const ids = mine.filter((i) => i.verdict === 'safe' && !i.action.manual).map((i) => i.id);
        const room: RoomResult['room'] = {
          trigger: 'low-space',
          drive: plan.disk.drive,
          freeBytes: plan.disk.freeBytes,
          belowBytes: want.belowGb * GB,
          untilBytes: want.untilGb * GB,
          held: tally([
            ...mine
              .filter((i) => i.verdict !== 'safe')
              .map((i) => {
                // One folder, held for one reason: its target/'s (#352).
                const whole = mine.find((t) => t.id === trimOf(i));
                return { why: keptWhy((whole ?? i).reason), ...share(i) };
              }),
            ...off.map((i) => ({ why: 'its project has cleanOnClose off', ...share(i) })),
          ]),
        };
        const skillId = sweepSkill(state)?.id ?? null;
        const base = { kind: 'action', status: 'running', skillId } as const;

        if (ids.length === 0) {
          if (now().getTime() - saidShortAt < SAID_FOR_MS) return;
          const run = options.runs.create({ ...base, args: inventoryArgs });
          const result: RoomResult = { room, executed: null };
          options.runs.finish(run.id, 'done', result);
          saidShortAt = now().getTime();
          log(`${gb(room.freeBytes)} free, and nothing is safe to take`);
          return;
        }

        await writeFile(files.ids, ids.join('\n'), 'utf8');
        const args = [...executeArgs(scripts, files, plan), '-UntilFreeGb', String(want.untilGb)];
        // What it's for, for a restart that has to finish this run from its files (#327).
        const run = options.runs.create({ ...base, args, result: { room } });
        try {
          const report = await runExecutor(options.powershell, args, files, (p) =>
            options.progress?.(run.id, p),
          );
          const result = await concludeRoom(
            { vaultDir: options.vaultDir, now },
            run.id,
            plan,
            room,
            report,
          );
          options.runs.finish(run.id, 'done', result);
          const at = now().getTime();
          const reached = roomReached(result);
          waitUntil = reached ? 0 : at + retryMs;
          reachedAt = reached ? at : 0;
          saidShortAt = reached ? 0 : at;
          log(
            `freed ${gb(Math.max(0, report.freedBytes))}, ${gb(report.disk.after.freeBytes)} free` +
              (reached ? '' : `, short of ${gb(room.untilBytes)}`),
          );
        } catch (e) {
          options.runs.finish(run.id, 'failed', {
            error: e instanceof Error ? e.message : String(e),
            room,
          });
          throw e;
        }
      };

      const interval = setInterval(() => void tick(), options.intervalMs ?? 60_000);
      void tick();
      return () => clearInterval(interval);
    },
  };
}

/** `keepFree` from the config files, read each time (#351): null when off, or a file is broken. */
export function roomSettings(options: {
  home: string;
  sharedConfigPath?: string;
  log?: (message: string) => void;
}): RoomOptions['settings'] {
  const log = options.log ?? ((message) => console.log(`room: ${message}`));
  const read = usableConfig(options, (why) =>
    log(`no room is made until the config can be used: ${why}`),
  );
  return () => {
    const keepFree = read()?.keepFree;
    return !keepFree || keepFree === 'off' ? null : keepFree;
  };
}

/**
 * A run's result from its executor's report: what holds the rest when it fell short, and a note in
 * the Vault when anything went. Also how a restart finishes one whose report outlived signald
 * (#327). `room.held` is what the plan held back; what the executor couldn't take is added here.
 */
export async function concludeRoom(
  deps: { vaultDir: () => string | null; now: () => Date },
  runId: string,
  plan: SweepPlan,
  room: RoomResult['room'],
  report: SweepReport,
): Promise<RoomResult> {
  const reached = report.goal?.reached ?? false;
  const left = report.results
    .filter((r) => r.outcome !== 'done')
    .map((r) => ({
      why: r.outcome === 'failed' ? "files in it couldn't be deleted" : keptWhy(r.reason),
      bytes: r.sizeBytes ?? 0,
    }));
  const held = reached ? [] : tally([...room.held, ...left.map((l) => ({ ...l, count: 1 }))]);
  const kept = sweepKept({ items: plan.items.filter((i) => BUILD_OUTPUT.includes(i.kind)) });
  const executed: SweepExecuted = { planRunId: runId, report, kept, note: null };
  const result: RoomResult = { room: { ...room, held }, executed };

  const dir = deps.vaultDir();
  if (dir === null) return result;
  if (!existsSync(dir)) executed.noteError = `there is no Vault folder at ${dir}`;
  else if (report.results.some((r) => r.outcome === 'done')) {
    try {
      const note = sweepNote({
        plan,
        report,
        kept,
        date: deps.now(),
        heading: 'Sweep to make room',
        why: whyLines(result),
      });
      const path = (await writeSweepNote(dir, note)).replace(/\\/g, '/');
      executed.note = {
        title: note.title,
        path,
        obsidian: `obsidian://open?path=${encodeURIComponent(path)}`,
      };
    } catch (e) {
      executed.noteError = e instanceof Error ? e.message : String(e);
    }
  }
  return result;
}

function whyLines({ room, executed }: RoomResult): string[] {
  const goal = executed!.report.goal;
  const lines = [
    `Signal ran this sweep itself (#351): ${room.drive} had ${gb(room.freeBytes)} free, under the ${gb(room.belowBytes)} that \`keepFree\` sets.`,
    `Only build output that Sweep's plan called safe could go, the folder written longest ago first, until ${gb(room.untilBytes)} was free. The \`incremental/\` in this week's builds came last.`,
  ];
  if (goal?.reached)
    lines.push(
      goal.leftCount > 0
        ? `It got there with ${goal.leftCount} more safe to take (${gb(goal.leftBytes)}), and left those alone.`
        : 'It got there with the last of it.',
    );
  else
    lines.push(
      `It fell short: nothing safe is left. What holds the rest: ${
        room.held.map((h) => `${h.why} (${h.count}, ${gb(h.bytes)})`).join(', ') || 'nothing'
      }.`,
    );
  return lines;
}

/** An item's part of the folders held: a trim adds its bytes to its target/, not another folder. */
const share = (i: SweepItem) => ({ bytes: i.sizeBytes ?? 0, count: trimOf(i) ? 0 : 1 });

/** Folders that stayed, gathered by reason, the most space first. */
function tally(rows: { why: string; bytes: number; count?: number }[]): RoomHeld[] {
  const groups = new Map<string, RoomHeld>();
  for (const { why, bytes, count = 1 } of rows) {
    const g = groups.get(why) ?? { why, count: 0, bytes: 0 };
    g.count += count;
    g.bytes += bytes;
    groups.set(why, g);
  }
  return [...groups.values()].sort((a, b) => b.bytes - a.bytes || b.count - a.count);
}

/**
 * Whether a build folder belongs to a project with `cleanOnClose` off. A `target/` is its repo's; a
 * cargo cache is that of every checkout its dep-info names, and one of them is enough.
 */
export function isOff(
  item: SweepItem,
  plan: Pick<SweepPlan, 'items'>,
  state: Pick<Snapshot, 'projects' | 'worktrees'>,
  mode: RoomOptions['mode'],
): boolean {
  const repoOff = (repoPath: unknown, repo?: string | null): boolean => {
    if (typeof repoPath !== 'string') return false;
    const at = key(repoPath);
    const id = Object.values(state.projects).find((p) => key(p.path) === at)?.id;
    const folder = basename(repoPath.replace(/\\/g, '/'));
    return [id, repo ?? folder].some((i) => i !== undefined && mode(i, folder) === 'off');
  };
  if (item.kind !== 'cargo-cache') return repoOff(item.evidence.repoPath, item.repo);

  const owners = [item.evidence.builtFor ?? []].flat() as { path?: unknown }[];
  return owners.some(({ path }) => {
    if (typeof path !== 'string') return false;
    const at = key(path);
    const inPlan = plan.items.find((i) => {
      const checkout =
        i.kind === 'worktree'
          ? i.path
          : i.kind === 'worktree-target'
            ? i.evidence.worktreePath
            : i.kind === 'repo-target'
              ? i.evidence.repoPath
              : null;
      return typeof checkout === 'string' && key(checkout) === at;
    });
    if (inPlan) return repoOff(inPlan.evidence.repoPath, inPlan.repo);
    const worktree = Object.values(state.worktrees).find((w) => key(w.path) === at);
    return worktree ? mode(worktree.projectId) === 'off' : repoOff(path);
  });
}
