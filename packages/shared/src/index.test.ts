import { describe, expect, it } from 'vitest';
import { SIGNAL_HOST, SIGNAL_PORT } from './index.js';

describe('shared constants', () => {
  it('pins signald to localhost:4317', () => {
    expect(SIGNAL_HOST).toBe('127.0.0.1');
    expect(SIGNAL_PORT).toBe(4317);
  });
});

describe('reduce: notes.synced (#18)', () => {
  it('removes, then upserts, in one patch', async () => {
    const { emptySnapshot, reduce } = await import('./index.js');
    const note = (path: string, title: string) => ({
      path,
      title,
      date: null,
      projectId: null,
      cloudOnly: false,
      mtime: '2026-10-28T00:00:00.000Z',
    });
    const start = { ...emptySnapshot(), notes: { a: note('a', 'A'), b: note('b', 'B') } };
    const next = reduce(start, {
      entry: { id: 1, at: '', kind: 'notes.synced', projectId: null, ref: 'vault', summary: '' },
      event: { kind: 'notes.synced', upserted: [note('c', 'A renamed')], removed: ['a'] },
    });
    expect(Object.keys(next.notes).sort()).toEqual(['b', 'c']);
    expect(start.notes.a).toBeDefined();
  });
});
