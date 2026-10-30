import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { StatusLineStatus } from '@signal/shared';
import { UsageSetupView } from './UsageSetup';

const status = (over: Partial<StatusLineStatus> = {}): StatusLineStatus => ({
  state: 'unwired',
  settingsPath: 'C:/Users/x/.claude/settings.json',
  hook: '~/.signal/usage-hook.sh',
  command: null,
  wraps: null,
  why: null,
  paste: null,
  canUnwire: false,
  overrides: [],
  ...over,
});

const view = (st: StatusLineStatus | null, said: string | null = null) =>
  renderToStaticMarkup(
    <UsageSetupView status={st} busy={false} said={said} onWire={() => {}} onUnwire={() => {}} />,
  );

// #158: the empty meter offers the fix where it says there's nothing to show.
describe('the empty usage meter', () => {
  it('while signald is asked: no reading yet, and no button to flicker', () => {
    const html = view(null);
    expect(html).toContain('no reading yet');
    expect(html).not.toContain('<button');
  });

  it('unwired: one button, which says what it will do to which file', () => {
    const html = view(status({ command: 'bash ~/.claude/sl.sh', wraps: 'bash ~/.claude/sl.sh' }));
    expect(html).toContain('wire the status line');
    expect(html).toContain('C:/Users/x/.claude/settings.json');
    expect(html).toContain('wrapping yours so it runs and prints as before');
    expect(html).toContain('backed up first');
    expect(html).not.toContain('scripts/usage-hook.sh');
  });

  it('wired: says a reading lands after the next reply, shows the hook, and offers undo', () => {
    const html = view(
      status({ state: 'wired', canUnwire: true }),
      'wired: the status line calls the hook',
    );
    expect(html).toContain('wired</span> · a reading lands after the next reply');
    expect(html).toContain('~/.signal/usage-hook.sh');
    expect(html).toContain('>undo<');
    expect(html).not.toContain('wire the status line');
    expect(html).toContain('wired: the status line calls the hook');
  });

  it('wired by hand: the same message, and no undo of something Signal didn’t write', () => {
    const html = view(status({ state: 'by-hand' }));
    expect(html).toContain('a reading lands after the next reply');
    expect(html).not.toContain('>undo<');
  });

  it('refused: says Signal can’t, and offers why rather than a button that would fail', () => {
    const html = view(status({ state: 'refused', why: 'no Git Bash', paste: '"statusLine": {}' }));
    expect(html).toContain('Signal can’t wire it here');
    expect(html).toContain('>why<');
    expect(html).not.toContain('wire the status line');
  });

  it('a project with its own status line: says how many the hook won’t read', () => {
    const html = view(
      status({ overrides: [{ where: 'Flint', file: 'C:/dev/Flint/.claude/settings.json' }] }),
    );
    expect(html).toContain('not read in 1');
  });
});
