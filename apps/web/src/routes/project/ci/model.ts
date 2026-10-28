import type { CiRun, Snapshot } from '@signal/shared';
import type { Tone } from '../sessions/model';

// The CI tab (#16): the project's last runs on its default branch, as #7 keeps them.

export interface CiRow {
  run: CiRun;
  glyph: string;
  /** `success`, `failure`, `running`, `queued`… */
  text: string;
  tone: Tone;
  /** How long it took, for a finished run; null while it runs. */
  durationMs: number | null;
}

export function ciOutcome(run: CiRun): Pick<CiRow, 'glyph' | 'text' | 'tone'> {
  if (run.status === 'queued') return { glyph: '…', text: 'queued', tone: 'muted' };
  if (run.status === 'in_progress') return { glyph: '●', text: 'running', tone: 'live' };
  const c = run.conclusion ?? 'unknown';
  if (c === 'success') return { glyph: '✓', text: c, tone: 'live' };
  if (c === 'failure' || c === 'timed_out' || c === 'startup_failure')
    return { glyph: '✗', text: c.replace('_', ' '), tone: 'attention' };
  return { glyph: '–', text: c.replace('_', ' '), tone: 'muted' };
}

/** Newest first, as the snapshot holds them. */
export function ciRows(state: Snapshot, projectId: string): CiRow[] {
  return (state.ci[projectId] ?? []).map((run) => ({
    run,
    ...ciOutcome(run),
    durationMs:
      run.status === 'completed' ? Date.parse(run.updatedAt) - Date.parse(run.createdAt) : null,
  }));
}

/** 4m 12s, 38s, 1h 3m. */
export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
