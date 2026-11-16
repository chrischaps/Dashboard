import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { commandResolver, setsPath } from './resolve.js';
import { run, spawnable } from './run.js';

/** A fake disk: the files that exist, and every path asked about. */
function disk(files: string[]) {
  const have = new Set(files.map((f) => f.toLowerCase()));
  const asked: string[] = [];
  return {
    asked,
    add: (f: string) => have.add(f.toLowerCase()),
    remove: (f: string) => have.delete(f.toLowerCase()),
    isFile: (p: string) => {
      asked.push(p);
      return have.has(p.toLowerCase());
    },
  };
}

const GH = join('C:\\Program Files\\GitHub CLI', 'gh.EXE');
const env = {
  PATH: ';C:\\Windows\\system32;C:\\Windows\\system32\\;"C:\\Program Files\\GitHub CLI";;',
  PATHEXT: '.COM;.EXE;.BAT;.CMD',
};

describe('commandResolver (#307)', () => {
  it('finds a bare name along PATH in PATHEXT order, and searches only once', () => {
    const d = disk([GH]);
    const r = commandResolver({ platform: 'win32', env: () => env, isFile: d.isFile });
    expect(r.resolve('gh')).toBe(GH);
    // system32 once (the repeat and the empty entries skipped), then GitHub CLI up to .EXE.
    expect(d.asked).toHaveLength(4 + 2);
    d.asked.length = 0;
    expect(r.resolve('gh')).toBe(GH);
    expect(r.resolve('GH')).toBe(GH);
    expect(d.asked).toEqual([]);
  });

  it('keeps no miss, so a program installed later is found', () => {
    const d = disk([]);
    const r = commandResolver({ platform: 'win32', env: () => env, isFile: d.isFile });
    expect(r.resolve('gh')).toBe('gh');
    d.add(GH);
    expect(r.resolve('gh')).toBe(GH);
  });

  it('looks again after forget(), for a program that moved', () => {
    const moved = join('C:\\Windows\\system32', 'gh.EXE');
    const d = disk([GH]);
    const r = commandResolver({ platform: 'win32', env: () => env, isFile: d.isFile });
    expect(r.resolve('gh')).toBe(GH);
    d.remove(GH);
    d.add(moved);
    expect(r.resolve('gh')).toBe(GH);
    r.forget('gh');
    expect(r.resolve('gh')).toBe(moved);
  });

  it('tries a name with an extension as given first', () => {
    const ps = join('C:\\Windows\\system32', 'powershell.exe');
    const d = disk([ps]);
    const r = commandResolver({ platform: 'win32', env: () => env, isFile: d.isFile });
    expect(r.resolve('powershell.exe')).toBe(ps);
    expect(d.asked).toEqual([ps]);
  });

  it('reads Path in any case from a plain environment', () => {
    const d = disk([GH]);
    const r = commandResolver({
      platform: 'win32',
      env: () => ({ Path: env.PATH, PathExt: env.PATHEXT }),
      isFile: d.isFile,
    });
    expect(r.resolve('gh')).toBe(GH);
  });

  it('leaves paths, and every name off Windows, to the spawn', () => {
    const d = disk([GH]);
    const win = commandResolver({ platform: 'win32', env: () => env, isFile: d.isFile });
    expect(win.resolve('C:/tools/gh.exe')).toBe('C:/tools/gh.exe');
    expect(win.resolve('.\\gh')).toBe('.\\gh');
    const linux = commandResolver({ platform: 'linux', env: () => env, isFile: d.isFile });
    expect(linux.resolve('gh')).toBe('gh');
    expect(d.asked).toEqual([]);
  });

  it('knows when a caller brings its own PATH', () => {
    expect(setsPath(undefined)).toBe(false);
    expect(setsPath({ GIT_COMMITTER_DATE: 'x' })).toBe(false);
    expect(setsPath({ Path: 'C:\\x' })).toBe(true);
  });
});

describe.runIf(process.platform === 'win32')('spawning by the kept path (#307)', () => {
  // execa's own cross-spawn, the one that searched PATH before every spawn.
  const fromExeca = createRequire(createRequire(import.meta.url).resolve('execa'));
  const crossSpawn = fromExeca('cross-spawn') as {
    _parse: (cmd: string, args: string[], opts: object) => { file: string };
  };

  const statsDuring = (fn: () => void) => {
    const spy = vi.spyOn(fs, 'statSync');
    try {
      fn();
      return spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
  };

  it('makes cross-spawn check one file, where a bare name searched PATH', () => {
    const node = spawnable('node');
    expect(node.toLowerCase()).toMatch(/node\.exe$/);
    const bare = statsDuring(() => crossSpawn._parse('node', [], {}));
    const kept = statsDuring(() => crossSpawn._parse(spawnable('node'), [], {}));
    expect(kept).toBe(1);
    expect(bare).toBeGreaterThan(kept);
  });

  it('still runs a program by its bare name', async () => {
    const ok = await run('node', ['-e', 'process.stdout.write("hi")']);
    expect(ok).toMatchObject({ stdout: 'hi', exitCode: 0 });
  });

  it('follows a program that moved after its path was kept', async () => {
    const root = mkdtempSync(join(tmpdir(), 'signal-307-'));
    const [first, second] = [join(root, 'a'), join(root, 'b')];
    mkdirSync(first);
    mkdirSync(second);
    const name = `signal-moves-${process.pid}`;
    writeFileSync(join(first, `${name}.cmd`), '@echo first\r\n');
    const path = process.env.PATH;
    process.env.PATH = `${first};${second};${path}`;
    try {
      expect((await run(name, [])).stdout).toBe('first');
      rmSync(join(first, `${name}.cmd`));
      writeFileSync(join(second, `${name}.cmd`), '@echo second\r\n');
      expect((await run(name, [])).stdout).toBe('second');
      expect(spawnable(name).toLowerCase()).toBe(join(second, `${name}.cmd`).toLowerCase());
    } finally {
      process.env.PATH = path;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
