import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  workKept,
  type SweepKept,
  type SweepPlan,
  type SweepReport,
  type SweepResult,
} from '@signal/shared';

/**
 * The Vault note a sweep leaves (#29, DESIGN.md §9 step 5): what it freed, measured on the drive,
 * against what the plan expected; what it removed; what it skipped because live state had
 * changed; and what the plan kept and why. The Vault collector sees the new file and the Stream
 * shows it as `note.added`, like any other note.
 */
export interface SweepNote {
  title: string;
  /** `<title>.md`. */
  filename: string;
  markdown: string;
}

export function sweepNote(input: {
  plan: SweepPlan;
  report: SweepReport;
  kept: SweepKept[];
  /** The local date the sweep ran, for the title. */
  date: Date;
  /** What the title starts with: `Sweep`, or `Sweep on close` for signald's own (#277). */
  heading?: string;
  /** Lines that say why it ran, under the byline. */
  why?: string[];
}): SweepNote {
  const { plan, report, kept, date } = input;
  const heading = input.heading ?? 'Sweep';
  const day = localDay(date);
  const results = report.results;
  const of = (o: SweepResult['outcome']) => results.filter((r) => r.outcome === o);
  const done = of('done');
  // A checkout that lost only its target/ wasn't removed, and the note doesn't say it was (#254).
  const targets = done.filter((r) => r.kind === 'worktree-target');
  const mainTargets = done.filter((r) => r.kind === 'repo-target');
  // One that lost only its incremental/ still has its target/ (#352).
  const trims = done.filter((r) => r.kind === 'target-trim');
  // Branches go in a table of their own, with what puts each back (#337).
  const branches = done.filter((r) => r.kind === 'branch');
  const apart = ['worktree-target', 'repo-target', 'target-trim', 'branch'];
  const removed = done.filter((r) => !apart.includes(r.kind));
  const skipped = of('skipped');
  const failed = [...of('failed'), ...of('refused')];
  const workCount = workKept(kept);
  const freed = Math.max(0, report.freedBytes);
  const ram = report.ramFreedBytes ?? 0;

  const headline =
    done.length === 0
      ? 'nothing removed'
      : `reclaimed ${size(freed)}${ram > 0 ? ` and ${size(ram)} RAM` : ''}`;
  const keptPart =
    workCount > 0 ? `, kept ${workCount} with work in ${workCount === 1 ? 'it' : 'them'}` : '';
  const title = `${heading} - ${headline}${keptPart} - ${day}`;

  const lines: string[] = [];
  const add = (...l: string[]) => lines.push(...l);
  add(
    '---',
    'tags: [sweep, signal]',
    `plan: ${report.planHash}`,
    '---',
    '',
    `# ${heading}: ${headline}`,
    '',
    `*${day} ${localTime(new Date(report.finishedAt))} · ${plan.host} · inventory ${localTime(new Date(plan.generatedAt))}, ` +
      `swept in ${seconds(report.durationMs)} · plan \`${report.planHash.slice(0, 19)}…\`*`,
    '',
    ...(input.why?.length ? [...input.why, ''] : []),
    '## What it freed',
    '',
    `- **${size(freed)}** on ${report.disk.after.drive}, measured: ${size(report.disk.before.freeBytes)} free before, ` +
      `${size(report.disk.after.freeBytes)} after. The plan expected ${size(report.plannedBytes)} from the items removed.`,
  );
  if (ram > 0) add(`- **${size(ram)} RAM** from the background sessions it stopped.`);
  add(
    `- ${removed.length} removed, ${targets.length} worktree target/ cleared, ${mainTargets.length > 0 ? `${mainTargets.length} main checkout target/ cleared, ` : ''}${trims.length > 0 ? `${trims.length} target/ trimmed, ` : ''}${branches.length > 0 ? `${branches.length} merged branches deleted, ` : ''}${skipped.length} skipped because live state changed, ${failed.length} failed.`,
    '',
    'Every item was checked again against live state just before it ran: worktrees by',
    '`git worktree remove` (never `--force`) and `git worktree prune`, background sessions by',
    '`claude stop`, and only build caches and build output deleted outright.',
  );

  if (removed.length > 0) {
    add('', '## Removed', '', '| Item | Kind | Size | How |', '|---|---|---|---|');
    for (const r of removed)
      add(`| ${cell(r.label ?? r.id)} | ${r.kind} | ${itemSize(r)} | ${cell(r.reason)} |`);
  }
  const cleared = (rs: SweepResult[], title: string, how: string) => {
    if (rs.length === 0) return;
    const bytes = rs.reduce((n, r) => n + (r.sizeBytes ?? 0), 0);
    add('', `## ${title}: ${size(bytes)}`, '', how, '', '| target/ | Size |', '|---|---|');
    for (const r of rs) add(`| ${cell(r.label ?? r.id)} | ${itemSize(r)} |`);
  };
  cleared(
    targets,
    'Build output cleared, worktrees kept',
    'Only the git-ignored `target/` went. Each worktree, its branch and its files are as they were.',
  );
  cleared(
    mainTargets,
    'Build output cleared, main checkouts kept',
    'Only the git-ignored `target/` went. Nobody had built in these for a week, or you ticked them. The next build in each starts cold.',
  );
  cleared(
    trims,
    'Recent builds trimmed',
    "Only cargo's `incremental/` folders went. Every dependency is still built, and a crate of the workspace compiles whole the next time it changes.",
  );
  if (branches.length > 0) {
    add(
      '',
      `## Merged branches deleted: ${branches.length}`,
      '',
      'Each went only at the commit a merged pull request had as its head, or that the default branch already holds.',
      'The command puts one back while its commit is still here; after that, `git fetch origin pull/<n>/head` gets it from GitHub.',
      '',
      '| Branch | To put it back |',
      '|---|---|',
    );
    for (const r of branches)
      add(`| ${cell(r.label ?? r.id)} | \`${cell(r.restore ?? r.commit ?? '?')}\` |`);
  }
  if (skipped.length > 0) {
    add('', '## Skipped: live state changed since the plan', '');
    for (const r of skipped) add(`- **${r.label ?? r.id}**: ${r.reason}`);
  }
  if (failed.length > 0) {
    add('', '## Failed or refused', '');
    for (const r of failed) add(`- **${r.label ?? r.id}** (${r.outcome}): ${r.reason}`);
  }

  if (kept.length > 0) {
    add('', '## Kept, and why', '');
    const group = (title: string, groups: SweepKept[]) => {
      if (groups.length === 0) return;
      add(title, '');
      for (const k of groups)
        add(
          `- ${k.count} · ${k.why}${k.bytes > 0 ? ` · ${size(k.bytes)}` : ''}: ${names(k.labels)}`,
        );
      add('');
    };
    const count = (groups: SweepKept[]) => groups.reduce((n, k) => n + k.count, 0);
    group(
      `**${workCount} hold work** (review): Sweep never removes these. They're yours to decide.`,
      kept.filter((k) => k.holdsWork),
    );
    const look = kept.filter((k) => k.verdict === 'review' && !k.holdsWork);
    group(`**${count(look)} need a look** (review), though they hold no work:`, look);
    const keep = kept.filter((k) => k.verdict === 'keep');
    group(`**${count(keep)} kept:**`, keep);
  }

  if (report.closeInApp.length > 0) {
    add(
      '',
      '## Close these yourself',
      '',
      'Desktop sessions on closed issues. Sweep never closes them.',
      '',
    );
    for (const s of report.closeInApp)
      add(`- ${s.name ?? s.sessionId ?? '?'}${s.ramBytes ? ` · ${size(s.ramBytes)} RAM` : ''}`);
  }

  add(
    '',
    'Related: [[Sweep - a skill that cleans up only what is provably safe - 2026-10-28]]',
    '',
  );
  const markdown = lines.join('\n').replace(/\n{3,}/g, '\n\n');
  return { title, filename: `${safeName(title)}.md`, markdown };
}

/** Writes the note, never over another: a second sweep the same day gets ` (2)`. */
export async function writeSweepNote(dir: string, note: SweepNote): Promise<string> {
  const stem = note.filename.replace(/\.md$/, '');
  let path = join(dir, note.filename);
  for (let n = 2; existsSync(path); n++) path = join(dir, `${stem} (${n}).md`);
  await writeFile(path, note.markdown, { encoding: 'utf8', flag: 'wx' });
  return path;
}

/** Bytes as the notes say them: `58.1 GB`, `412 MB`. */
export function size(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

const itemSize = (r: SweepResult) =>
  r.sizeBytes ? size(r.sizeBytes) : r.ramBytes ? `${size(r.ramBytes)} RAM` : '—';

const seconds = (ms: number | undefined) => (ms === undefined ? '?' : `${Math.round(ms / 1000)} s`);

/** A few names, then how many more. */
function names(labels: string[], max = 6): string {
  const shown = labels.slice(0, max).join(', ');
  return labels.length > max ? `${shown} and ${labels.length - max} more` : shown;
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/** A title as a Windows filename: no `\ / : * ? " < > |`. */
const safeName = (title: string) => title.replace(/[\\/:*?"<>|]/g, '-').trim();

const pad = (n: number) => String(n).padStart(2, '0');
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d: Date) =>
  Number.isNaN(d.getTime()) ? '?' : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
