import { describe, expect, it } from 'vitest';
import type { Command } from '../actions/seams';
import { fuzzy, marks, rank } from './fuzzy';
import { listRows } from './list';
import { RECENTS_KEY, RECENTS_MAX, loadRecents, remember } from './recents';

const cmd = (id: string, label: string, over: Partial<Command> = {}): Command => ({
  id,
  label,
  group: 'go',
  run: () => {},
  ...over,
});

const labels = (cs: Command[], q: string) =>
  rank(cs, q, (c) => ({ label: c.label, more: [...(c.keywords ?? []), c.hint] })).map(
    (r) => r.item.label,
  );

describe('fuzzy', () => {
  it('finds whole words, at word starts first', () => {
    expect(fuzzy('vault', 'Open TheCapitol Vault')!.at).toEqual([16, 17, 18, 19, 20]);
    expect(fuzzy('cap', 'Open TheCapitol')!.at).toEqual([8, 9, 10]);
  });

  it('finds letters in order, across words', () => {
    expect(fuzzy('thecapitol', 'Open The Capitol')).not.toBeNull();
    expect(fuzzy('tcap', 'Open The Capitol')!.at).toEqual([5, 9, 10, 11]);
  });

  it('keeps numbers whole', () => {
    expect(fuzzy('557', 'Send an agent to #557')).not.toBeNull();
    expect(fuzzy('557', 'Send an agent to #5 then #57')).toBeNull();
  });

  it('refuses scatter', () => {
    expect(fuzzy('xq', 'Open Soba')).toBeNull();
    // A real title from The Capitol that used to answer "vault".
    expect(
      fuzzy('vault', '#470 Suburb v2: pies on a stem with no lots near its bulb come out'),
    ).toBeNull();
    expect(fuzzy('osa', 'a long title with letters scattered on and on')).toBeNull();
  });

  it('marks a label at its hits', () => {
    expect(marks('Open Soba', [5, 6])).toEqual([
      { text: 'Open ', hit: false },
      { text: 'So', hit: true },
      { text: 'ba', hit: false },
    ]);
  });
});

describe('rank', () => {
  const cs = [
    cmd('a', 'Open Soba Worktrees'),
    cmd('b', 'Open TheCapitol Vault'),
    cmd('c', 'Open TheCapitol'),
    cmd('d', 'Send an agent to #557', { hint: 'Grass caps the faucet' }),
    cmd('e', 'Sweep', { keywords: ['sweep', 'clean up worktrees'] }),
  ];

  it('reads the examples from the issue', () => {
    expect(labels(cs, 'open TheCapitol vault')[0]).toBe('Open TheCapitol Vault');
    expect(labels(cs, 'send an agent to #557')[0]).toBe('Send an agent to #557');
    expect(labels(cs, 'run sweep')[0]).toBe('Sweep');
  });

  it('ignores filler words that match nothing, but needs the rest', () => {
    expect(labels(cs, 'go capitol vault')).toEqual(['Open TheCapitol Vault']);
    expect(labels(cs, 'capitol nonsense')).toEqual([]);
  });

  it('prefers the shorter label on a tie', () => {
    expect(labels(cs, 'capitol')).toEqual(['Open TheCapitol', 'Open TheCapitol Vault']);
  });

  it('searches hints and keywords for less', () => {
    expect(labels(cs, 'faucet')).toEqual(['Send an agent to #557']);
  });

  it('keeps everything, in order, for an empty query', () => {
    expect(labels(cs, '  ')).toEqual(cs.map((c) => c.label));
  });
});

describe('listRows', () => {
  const P = 'me/a';
  const cs = [
    cmd('go:field', 'Go to the Field'),
    cmd('go:project:me/a', 'Open A'),
    cmd('go:project:me/b', 'Open B'),
    cmd(`go:tab:${P}:vault`, 'Open A Vault'),
    cmd(`go:tab:me/b:vault`, 'Open B Vault'),
    cmd(`go:issue:${P}#7`, '#7 Fix it'),
    cmd(`issue:send-agent:${P}#7`, 'Send an agent to #7', { group: 'launch' }),
    cmd('skill:global:sweep', 'Sweep', { group: 'skill' }),
  ];
  const recent = [{ id: 'go:project:me/b', label: 'Open B', at: 1 }];

  it('rests on recents, then what is here', () => {
    const rows = listRows(cs, '', recent, { projectId: null, issue: null });
    expect(rows.map((r) => [r.section, r.command.id])).toEqual([
      ['recent', 'go:project:me/b'],
      ['here', 'go:project:me/a'],
      ['here', 'go:field'],
      ['here', 'skill:global:sweep'],
    ]);
  });

  it("in a project with an issue in focus, puts the issue's verbs first", () => {
    const rows = listRows(cs, '', [], { projectId: P, issue: 7 });
    expect(rows.slice(0, 2).map((r) => r.command.id)).toEqual([
      `go:issue:${P}#7`,
      `issue:send-agent:${P}#7`,
    ]);
    expect(rows.map((r) => r.command.id)).toContain(`go:tab:${P}:vault`);
    expect(rows.map((r) => r.command.id)).not.toContain('go:tab:me/b:vault');
  });

  it("ranks this project's matches above another's", () => {
    const rows = listRows(cs, 'vault', [], { projectId: 'me/b', issue: null });
    expect(rows.map((r) => r.command.id)).toEqual(['go:tab:me/b:vault', `go:tab:${P}:vault`]);
  });
});

describe('recents', () => {
  const memory = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      m,
    };
  };

  it('keeps the newest first, once each, at most a few', () => {
    const s = memory();
    for (let i = 0; i < RECENTS_MAX + 3; i++) remember({ id: `c${i}`, label: `C${i}` }, i, s);
    remember({ id: 'c5', label: 'C5' }, 99, s);
    const r = loadRecents(s);
    expect(r).toHaveLength(RECENTS_MAX);
    expect(r[0]).toEqual({ id: 'c5', label: 'C5', at: 99 });
    expect(r.filter((x) => x.id === 'c5')).toHaveLength(1);
  });

  it('survives storage that is missing, full or holds junk', () => {
    expect(loadRecents(null)).toEqual([]);
    const s = memory();
    s.m.set(RECENTS_KEY, '{not json');
    expect(loadRecents(s)).toEqual([]);
    s.m.set(RECENTS_KEY, JSON.stringify([{ id: 1 }, { id: 'a', label: 'A', at: 2 }]));
    expect(loadRecents(s)).toEqual([{ id: 'a', label: 'A', at: 2 }]);
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(remember({ id: 'x', label: 'X' }, 1, full)).toEqual([{ id: 'x', label: 'X', at: 1 }]);
  });
});
