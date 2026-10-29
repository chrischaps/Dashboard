import { describe, expect, it } from 'vitest';
import { emptySnapshot, reduce } from './reduce.ts';
import {
  ageText,
  freshness,
  sameHealth,
  staleAfter,
  worstFreshness,
  type SourceHealth,
} from './sources.ts';

const NOW = Date.parse('2026-10-29T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const health = (over: Partial<SourceHealth> = {}): SourceHealth => ({
  source: 'github',
  state: 'ok',
  okAt: ago(5_000),
  checkedAt: ago(5_000),
  everyMs: 60_000,
  problem: null,
  ...over,
});

const SIGNED_OUT = {
  code: 'signed-out',
  message: "gh isn't signed in",
  hint: 'Run `gh auth login`.',
};

describe('freshness (#31)', () => {
  it('is waiting until a source reports', () => {
    expect(freshness(undefined, NOW)).toEqual({ kind: 'waiting' });
  });

  it('is fresh within two reads, stale after', () => {
    expect(freshness(health({ okAt: ago(100_000) }), NOW)).toEqual({
      kind: 'fresh',
      ageMs: 100_000,
    });
    expect(freshness(health({ okAt: ago(130_000) }), NOW)).toMatchObject({
      kind: 'stale',
      ageMs: 130_000,
      source: 'github',
    });
  });

  it('never calls a fast source stale before a minute and a half', () => {
    expect(staleAfter(5_000)).toBe(90_000);
    expect(freshness(health({ everyMs: 5_000, okAt: ago(60_000) }), NOW).kind).toBe('fresh');
  });

  it('keeps how old the kept data is when a source fails', () => {
    const f = freshness(
      health({ state: 'error', okAt: ago(14 * 60_000), problem: SIGNED_OUT }),
      NOW,
    );
    expect(f).toEqual({ kind: 'error', ageMs: 14 * 60_000, source: 'github', problem: SIGNED_OUT });
    const never = freshness(health({ state: 'error', okAt: null, problem: SIGNED_OUT }), NOW);
    expect(never).toMatchObject({ kind: 'error', ageMs: null });
  });

  it('takes the worst of several sources, and the oldest among equals', () => {
    const sources = {
      git: health({ source: 'git', okAt: ago(1_000) }),
      github: health({ okAt: ago(30_000) }),
      claims: health({ source: 'claims', state: 'error', problem: SIGNED_OUT }),
    };
    expect(worstFreshness(sources, ['git', 'github'], NOW)).toEqual({
      kind: 'fresh',
      ageMs: 30_000,
    });
    expect(worstFreshness(sources, ['git', 'github', 'claims'], NOW).kind).toBe('error');
    expect(worstFreshness(sources, ['git', 'vault'], NOW).kind).toBe('waiting');
  });
});

describe('ageText', () => {
  it('says ages the way a glance reads them', () => {
    expect(ageText(3_000)).toBe('just now');
    expect(ageText(42_000)).toBe('42 s');
    expect(ageText(14 * 60_000)).toBe('14 min');
    expect(ageText(3 * 3_600_000)).toBe('3 h');
    expect(ageText(2 * 86_400_000)).toBe('2 d');
  });
});

describe('source.health', () => {
  it('only counts a change of state or problem as news', () => {
    expect(sameHealth(health(), health({ okAt: ago(1), checkedAt: ago(1) }))).toBe(true);
    expect(sameHealth(health(), health({ state: 'error', problem: SIGNED_OUT }))).toBe(false);
    expect(sameHealth(undefined, health())).toBe(false);
  });

  it('lands in the snapshot by source', () => {
    const h = health({ state: 'error', problem: SIGNED_OUT });
    const next = reduce(emptySnapshot(), {
      entry: {
        id: 1,
        at: ago(0),
        kind: 'source.health',
        projectId: null,
        ref: 'source:github',
        summary: '',
      },
      event: { kind: 'source.health', health: h },
    });
    expect(next.sources.github).toEqual(h);
  });
});
