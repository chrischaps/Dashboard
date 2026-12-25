// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  roomLine,
  type RoomHeld,
  type RoomResult,
  type StreamEntry,
  type SweepDisk,
  type SweepResult,
} from '@signal/shared';
import { useSignal } from '../../store/signal';
import { StreamPane } from './StreamPane';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const GB = 1024 ** 3;
const disk = (freeGb: number): SweepDisk => ({
  drive: 'C:',
  freeBytes: freeGb * GB,
  usedBytes: (952 - freeGb) * GB,
  totalBytes: 952 * GB,
});

/** A run that made room, from 12 GB free towards 150, ending at `afterGb`. */
function room(afterGb: number, held: RoomHeld[], took = true): RoomResult {
  const target: SweepResult = {
    id: 'repo-target:c:/dev/flint/target',
    label: 'Flint/target',
    kind: 'repo-target',
    outcome: 'done',
    reason: '',
    sizeBytes: (afterGb - 12) * GB,
  };
  return {
    room: {
      trigger: 'low-space',
      drive: 'C:',
      freeBytes: 12 * GB,
      belowBytes: 60 * GB,
      untilBytes: 150 * GB,
      held,
    },
    executed: took
      ? ({
          planRunId: 'r',
          kept: [],
          note: null,
          report: {
            schema: 'signal.sweep.report/1',
            results: [target],
            freedBytes: (afterGb - 12) * GB,
            disk: { before: disk(12), after: disk(afterGb) },
            goal: { reached: afterGb >= 150, leftCount: 0, leftBytes: 0 },
          },
        } as unknown as RoomResult['executed'])
      : null,
  };
}
const HELD = [{ why: 'a main checkout built this week', count: 2, bytes: 59 * GB }];

let root: Root;
let host: HTMLElement;
let style: HTMLStyleElement;

beforeEach(() => {
  style = document.createElement('style');
  style.textContent = readFileSync(resolve('src/routes/field/traces.css'), 'utf8');
  document.head.append(style);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  style.remove();
});

/** The one row the Stream draws for a run that ended so. */
function rowOf(summary: string) {
  const entry: StreamEntry = {
    id: 1,
    at: '2026-12-25T12:00:00Z',
    kind: 'run.updated',
    projectId: null,
    ref: 'r1',
    summary,
  };
  act(() => {
    useSignal.setState((s) => ({ state: { ...s.state, stream: [entry] } }));
    root.render(
      <MemoryRouter>
        <StreamPane />
      </MemoryRouter>,
    );
  });
  const text = host.querySelector('.stream-text')!;
  return {
    text: text.textContent,
    glyph: host.querySelector('.stream-glyph')!.textContent,
    tone: host.querySelector('.stream-row')!.getAttribute('data-tone'),
    // `-webkit-line-clamp` holds only in a `-webkit-box`.
    clamped: getComputedStyle(text).display === '-webkit-box',
  };
}
const line = (result: RoomResult) => `action global:sweep · ${roomLine(result)} · done`;

describe('the Stream on a run that made room (#367)', () => {
  it('shows one that fell short whole, and marks it', () => {
    const row = rowOf(line(room(52, HELD)));
    expect(row.text).toContain('short of 150.0 GB');
    expect(row.text).toContain('held: a main checkout built this week (2, 59.0 GB)');
    expect(row).toMatchObject({ glyph: '◆', tone: 'attention', clamped: false });
  });

  it('and one that found nothing safe to take', () => {
    const row = rowOf(line(room(12, HELD, false)));
    expect(row.text).toContain('C: has 12.0 GB free, under 60.0 GB');
    expect(row).toMatchObject({ glyph: '◆', tone: 'attention', clamped: false });
  });

  it('leaves one that reached its goal, and any other run, at two lines', () => {
    const quiet = { glyph: '✓', tone: 'muted', clamped: true };
    expect(rowOf(line(room(160, [])))).toMatchObject(quiet);
    expect(rowOf(`agent #22 · ${'a long line '.repeat(30)}· done`)).toMatchObject(quiet);
  });
});
