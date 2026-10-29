import { describe, expect, it } from 'vitest';
import {
  checkRank,
  collapseReason,
  lineRef,
  parsePatch,
  splitDiff,
  type PullCheck,
} from './pulls.ts';

describe('splitDiff', () => {
  it("splits a diff into each file's hunks, by new path", () => {
    const diff = [
      'diff --git a/old.ts b/new.ts',
      'similarity index 90%',
      'rename from old.ts',
      'rename to new.ts',
      '--- a/old.ts',
      '+++ b/new.ts',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      'diff --git a/gone.ts b/gone.ts',
      'deleted file mode 100644',
      '--- a/gone.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-x',
      'diff --git a/moved.png b/moved.png',
      'Binary files a/moved.png and b/moved.png differ',
      '',
    ].join('\n');
    const files = splitDiff(diff);
    expect([...files.keys()]).toEqual(['new.ts', 'gone.ts', 'moved.png']);
    expect(files.get('new.ts')).toBe('@@ -1 +1 @@\n-a\n+b');
    expect(files.get('gone.ts')).toBe('@@ -1 +0,0 @@\n-x');
    expect(files.get('moved.png')).toBeNull();
  });

  it('keeps a line that looks like a header inside a hunk', () => {
    const diff =
      'diff --git a/x.md b/x.md\n--- a/x.md\n+++ b/x.md\n@@ -1 +1,2 @@\n x\n+--- not a header\n';
    expect(splitDiff(diff).get('x.md')).toBe('@@ -1 +1,2 @@\n x\n+--- not a header');
  });
});

describe('parsePatch', () => {
  it('numbers each side, so every line has an address', () => {
    const lines = parsePatch(
      '@@ -10,3 +10,3 @@ fn()\n keep\n-old\n+new\n\\ No newline at end of file',
    );
    expect(lines).toEqual([
      { t: 'hunk', text: '@@ -10,3 +10,3 @@ fn()', oldStart: 10, newStart: 10 },
      { t: 'ctx', text: 'keep', oldN: 10, newN: 10 },
      { t: 'del', text: 'old', oldN: 11 },
      { t: 'add', text: 'new', newN: 11 },
      { t: 'note', text: 'No newline at end of file' },
    ]);
    expect(lines.map((l) => lineRef('a.ts', l))).toEqual([
      null,
      { path: 'a.ts', side: 'new', line: 10 },
      { path: 'a.ts', side: 'old', line: 11 },
      { path: 'a.ts', side: 'new', line: 11 },
      null,
    ]);
  });
});

describe('collapseReason', () => {
  it.each([
    ['pnpm-lock.yaml', '@@', 'lockfile'],
    ['apps/x/Cargo.lock', '@@', 'lockfile'],
    ['go.sum', '@@', 'lockfile'],
    ['apps/web/dist/index.js', '@@', 'generated'],
    ['vendor/jquery.min.js', '@@', 'generated'],
    ['scenes/tree.png.import', '@@', 'generated'],
    ['assets/logo.png', null, 'binary'],
    ['src/lock.ts', '@@', null],
  ])('%s → %s', (path, patch, why) => {
    expect(collapseReason(path, patch)).toBe(why);
  });
});

it('puts failing checks first, then running ones', () => {
  const c = (name: string, outcome: PullCheck['outcome']): PullCheck => ({
    name,
    outcome,
    workflow: null,
    startedAt: null,
    completedAt: null,
    url: null,
  });
  const sorted = [c('a', 'success'), c('b', 'pending'), c('c', 'failure'), c('d', 'skipped')].sort(
    (x, y) => checkRank(x) - checkRank(y),
  );
  expect(sorted.map((x) => x.name)).toEqual(['c', 'b', 'a', 'd']);
});
