import { createHash } from 'node:crypto';
import type { SweepItem } from '@signal/shared';

/**
 * A plan's hash, as `Get-PlanHash` in skills/sweep/scripts/lib.ps1 computes it: sha256 of every
 * item's `id|verdict|reason`, one line each, in the plan's order, as UTF-8. signald recomputes it
 * before executing anything (#29), so a plan whose verdicts changed after the inventory, by hand
 * or by a model retyping it, doesn't match the hash it carries.
 */
export function sweepPlanHash(
  items: readonly Pick<SweepItem, 'id' | 'verdict' | 'reason'>[],
): string {
  const basis = items.map((i) => `${i.id}|${i.verdict}|${i.reason ?? ''}`).join('\n');
  return `sha256:${createHash('sha256').update(basis, 'utf8').digest('hex')}`;
}
