import { describe, expect, it } from 'vitest';
import { parsePatch, type PullFile } from '@signal/shared';
import { langOf, tokenize } from './highlight';
import { CHUNK, chunks, fileAt, layoutFiles, pickRow, pickSpot, rowIndex } from './layout';
import { prFocusPath } from './open';
import { projectPath } from '../route';

const file = (
  path: string,
  patch: string | null,
  collapse: PullFile['collapse'] = null,
): PullFile => ({
  path,
  previousPath: null,
  change: 'modified',
  additions: 1,
  deletions: 0,
  patch,
  collapse,
});

describe('PR focus links', () => {
  it('opens over the Board by default, or any tab', () => {
    expect(prFocusPath('chrischaps/TheCapitol', 591)).toBe('/p/chrischaps/TheCapitol/board?pr=591');
    expect(projectPath('a/b', 'issues', { issue: 3, pr: 9 })).toBe('/p/a/b/issues?issue=3&pr=9');
  });
});

describe('layoutFiles', () => {
  it('parses shown files, and leaves folded and binary ones empty until unfolded', () => {
    const files = [
      file('src/a.ts', '@@ -1 +1 @@\n-a\n+b'),
      file('pnpm-lock.yaml', '@@ -1 +1,2 @@\n x\n+y', 'lockfile'),
      file('logo.png', null, 'binary'),
    ];
    expect(layoutFiles(files, new Set()).map((f) => [f.shown, f.lines.length])).toEqual([
      [true, 3],
      [false, 0],
      [false, 0],
    ]);
    const open = layoutFiles(files, new Set(['pnpm-lock.yaml', 'logo.png']));
    expect(open.map((f) => f.shown)).toEqual([true, true, false]);
  });

  it('cuts rows into chunks, and finds the file at a scroll position', () => {
    expect(chunks(CHUNK * 2 + 1)).toEqual([
      [0, CHUNK],
      [CHUNK, CHUNK * 2],
      [CHUNK * 2, CHUNK * 2 + 1],
    ]);
    const tops = [100, 400, 900];
    expect([0, 100, 399, 400, 5000].map((y) => fileAt(tops, y))).toEqual([-1, 0, 0, 1, 2]);
  });
});

describe('tokenize', () => {
  it('colours a line without changing a character of it', () => {
    const line = "  const n = parse('x // y', 42); // why";
    const tokens = tokenize(line, langOf('a.ts'));
    expect(tokens.map(([, t]) => t).join('')).toBe(line);
    expect(tokens.filter(([tone]) => tone)).toEqual([
      ['kw', 'const'],
      ['fn', 'parse'],
      ['str', "'x // y'"],
      ['num', '42'],
      ['com', '// why'],
    ]);
  });

  it('knows GDScript comments, and leaves unknown files plain', () => {
    expect(tokenize('var hp = 3 # max', langOf('player.gd')).at(-1)).toEqual(['com', '# max']);
    expect(tokenize('just text', langOf('README'))).toEqual([[null, 'just text']]);
  });
});

describe('line comments: picking lines (#81)', () => {
  const lines = parsePatch(
    ['@@ -1,3 +1,4 @@', ' a', '-b', '+B', '+C', '@@ -10,2 +11,2 @@', ' x', '+y'].join('\n'),
  );

  it('picks a line, and stretches a shift-click over the same hunk', () => {
    const one = pickRow(null, 'f.ts', lines, 3, false)!;
    expect(one).toEqual({ path: 'f.ts', anchor: 3, from: 3, to: 3 });
    expect(pickSpot(lines, one)).toEqual({ path: 'f.ts', side: 'new', line: 2, start: null });
    const range = pickRow(one, 'f.ts', lines, 1, true)!;
    expect(range).toEqual({ path: 'f.ts', anchor: 3, from: 1, to: 3 });
    expect(pickSpot(lines, range)).toEqual({
      path: 'f.ts',
      side: 'new',
      line: 2,
      start: { side: 'new', line: 1 },
    });
  });

  it('starts again in another hunk or file, and ignores hunk headers', () => {
    const one = pickRow(null, 'f.ts', lines, 3, false)!;
    expect(pickRow(one, 'f.ts', lines, 7, true)).toEqual({
      path: 'f.ts',
      anchor: 7,
      from: 7,
      to: 7,
    });
    expect(pickRow(one, 'g.ts', lines, 1, true)).toMatchObject({ path: 'g.ts', from: 1 });
    expect(pickRow(one, 'f.ts', lines, 0, false)).toBe(one);
  });

  it('names a removed line by its old number', () => {
    expect(pickSpot(lines, { path: 'f.ts', anchor: 2, from: 2, to: 2 })).toMatchObject({
      side: 'old',
      line: 2,
    });
  });

  it('finds the row a draft hangs under', () => {
    expect(rowIndex('f.ts', lines).get('new:12')).toBe(7);
    expect(rowIndex('f.ts', lines).get('old:2')).toBe(2);
  });
});
