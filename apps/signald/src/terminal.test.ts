import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { describe, expect, it } from 'vitest';
import { openCommand, terminalCommand } from './terminal.js';

const ask = { title: '#1 A session', argv: ['claude', 'attach', '84ee74f4'] };

describe('terminalCommand', () => {
  it('opens a Windows Terminal tab on Windows', () => {
    expect(terminalCommand(ask, 'win32')).toEqual({
      file: 'wt.exe',
      args: ['-w', 'new', 'new-tab', '--title', '#1 A session', 'claude', 'attach', '84ee74f4'],
    });
    expect(terminalCommand({ ...ask, cwd: 'C:/r' }, 'win32').args.slice(5, 7)).toEqual([
      '-d',
      'C:/r',
    ]);
  });

  it('hands macOS one quoted line, apart from the script', () => {
    const { file, args } = terminalCommand(
      { title: 'x', argv: ['node', "/Users/sam/it's here/a.mjs"], cwd: '/Users/sam/my app' },
      'darwin',
    );
    expect(file).toBe('osascript');
    expect(args.at(-1)).toBe("cd '/Users/sam/my app' && 'node' '/Users/sam/it'\\''s here/a.mjs'");
    expect(args.slice(0, -1).join('\n')).not.toContain('sam');
  });

  // A fake terminal first on the PATH, which writes down what it was asked to run.
  it.skipIf(process.platform === 'win32')(
    'runs the command in the first terminal found',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'signal-term-'));
      const said = join(dir, 'said');
      const fake = join(dir, 'x-terminal-emulator');
      writeFileSync(
        fake,
        `#!/bin/sh\n{ pwd; printf '%s\\n' "$@"; } > '${said}.part'\nmv '${said}.part' '${said}'\n`,
      );
      chmodSync(fake, 0o755);
      const { file, args } = terminalCommand({ ...ask, argv: ['a b', '$(id)'], cwd: '/' }, 'linux');
      await execa(file, args, { env: { PATH: `${dir}:${process.env.PATH}` } });
      for (let i = 0; i < 100 && !existsSync(said); i++)
        await new Promise((r) => setTimeout(r, 20));
      expect(readFileSync(said, 'utf8')).toBe('/\n-e\na b\n$(id)\n');
    },
  );

  it.skipIf(process.platform === 'win32')(
    'says what to run when there is no terminal',
    async () => {
      const { args } = terminalCommand(ask, 'linux');
      const { exitCode, stderr } = await execa('/bin/sh', args, {
        env: { PATH: '/nonexistent' },
        extendEnv: false,
        reject: false,
      });
      expect(exitCode).toBe(1);
      expect(stderr).toContain('run this in one yourself: claude attach 84ee74f4');
    },
  );
});

describe('openCommand', () => {
  it('uses each system to open a link', () => {
    const url = 'claude://resume?session=x';
    expect(openCommand(url, 'win32')).toEqual({
      file: 'cmd.exe',
      args: ['/d', '/c', 'start', '', url],
    });
    expect(openCommand(url, 'darwin')).toEqual({ file: 'open', args: [url] });
    expect(openCommand(url, 'linux')).toEqual({ file: 'xdg-open', args: [url] });
  });
});
