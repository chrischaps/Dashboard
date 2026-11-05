import { readFile } from 'node:fs/promises';
import type { SweepPlan, SweepReport } from '@signal/shared';

/** Reads JSON a PowerShell script wrote, which may start with a byte-order mark. */
async function readJson<T>(path: string): Promise<T> {
  const text = await readFile(path, 'utf8');
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as T;
}

/** `execute.ps1`'s report. Throws when there's none, or it isn't JSON. */
export async function readSweepReport(path: string): Promise<SweepReport> {
  const report = await readJson<SweepReport>(path);
  // Windows PowerShell writes a one-item array as the item itself.
  report.results = [report.results ?? []].flat();
  report.closeInApp = [report.closeInApp ?? []].flat();
  return report;
}

/** `inventory.ps1`'s plan, its arrays made arrays again. Throws when there's none. */
export async function readSweepPlan(path: string): Promise<SweepPlan> {
  const plan = await readJson<SweepPlan>(path);
  plan.items = [plan.items ?? []].flat();
  plan.warnings = [plan.warnings ?? []].flat();
  return plan;
}
