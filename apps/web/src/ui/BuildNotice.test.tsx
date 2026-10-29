import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ServedBuild } from '@signal/shared';
import { BuildNoticeView } from './BuildNotice';

const served = (over: Partial<ServedBuild> = {}): ServedBuild => ({
  root: 'C:/Users/chris/dev/Dashboard',
  branch: 'request-resolution',
  commit: '21dffd1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  subject: 'Board (#119)',
  base: 'main',
  baseCommit: '6b0d7f4bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  behind: 5,
  ahead: 1,
  missing: [106, 107, 108],
  ...over,
});
const render = (build: ServedBuild | null, where: 'field' | 'panel' = 'field') =>
  renderToStaticMarkup(<BuildNoticeView build={build} where={where} />);

describe('BuildNotice (#126)', () => {
  it('says what Signal is serving on the Field when it is off main', () => {
    const html = render(served());
    expect(html).toContain('Signal is serving request-resolution');
    expect(html).toContain('5 behind main');
    expect(html).toContain('restart from main for #106 #107 #108');
    expect(html).toContain('title="21dffd1 Board (#119)');
  });

  it('is not there at all for current main, or before signald has read it', () => {
    expect(render(served({ branch: 'main', behind: 0, ahead: 0, missing: [] }))).toBe('');
    expect(render(null)).toBe('');
  });

  it('tells a raw JSON result that its panel may be on main', () => {
    const html = render(served(), 'panel');
    expect(html).toContain('This skill&#x27;s panel may be on main: Signal is </span>');
    expect(html).toContain('serving request-resolution');
  });
});
