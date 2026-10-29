import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SourceHealth, Sources } from '@signal/shared';
import { emptyWords, FreshnessTagView, SourceAlertView, viewOf, type View } from './Freshness';

const NOW = Date.parse('2026-10-29T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const github = (over: Partial<SourceHealth> = {}): SourceHealth => ({
  source: 'github',
  state: 'ok',
  okAt: ago(12_000),
  checkedAt: ago(12_000),
  everyMs: 60_000,
  problem: null,
  ...over,
});
const OFFLINE = {
  code: 'offline',
  message: "GitHub can't be reached",
  hint: 'Check the network connection. Signal keeps what it had and tries again on its own.',
};

const view = (sources: Sources, link: 'live' | 'offline' = 'live', heardAt: number | null = NOW) =>
  viewOf(sources, ['github'], link, heardAt, NOW);

describe('freshness on screen (#31)', () => {
  it('says how old current data is, quietly', () => {
    const html = renderToStaticMarkup(
      <FreshnessTagView view={view({ github: github() })} sources={['github']} />,
    );
    expect(html).toContain('data-kind="fresh"');
    expect(html).toContain('12 s');
    expect(html).toContain('title="GitHub read 12 s ago."');
  });

  it('says what is wrong and the fix, and how old the kept data is', () => {
    const v = view({
      github: github({ state: 'error', okAt: ago(14 * 60_000), problem: OFFLINE }),
    });
    const html = renderToStaticMarkup(<SourceAlertView view={v} />);
    expect(html).toContain('data-kind="error"');
    expect(html).toContain('GitHub can&#x27;t be reached');
    expect(html).toContain('Showing what it read 14 min ago.');
    expect(html).toContain('Check the network connection.');
  });

  it('renders a hint’s commands as code', () => {
    const v: View = {
      kind: 'error',
      ageMs: null,
      source: 'github',
      problem: { code: 'signed-out', message: "gh isn't signed in", hint: 'Run `gh auth login`.' },
    };
    const html = renderToStaticMarkup(<SourceAlertView view={v} />);
    expect(html).toContain('<code>gh auth login</code>');
    expect(html).toContain('No good read since signald started.');
  });

  it('says nothing while all is current', () => {
    expect(renderToStaticMarkup(<SourceAlertView view={view({ github: github() })} />)).toBe('');
  });

  it('treats a dropped line to signald as old data, unless a source says more', () => {
    const down = view({ github: github() }, 'offline', NOW - 120_000);
    expect(down).toEqual({ kind: 'line', ageMs: 120_000 });
    expect(renderToStaticMarkup(<SourceAlertView view={down} />)).toContain(
      'Everything here is as of 2 min ago.',
    );
    const failing = view(
      { github: github({ state: 'error', problem: OFFLINE }) },
      'offline',
      NOW - 120_000,
    );
    expect(failing.kind).toBe('error');
  });

  it('never says "nothing" when it can’t know', () => {
    const fresh = view({ github: github() });
    expect(emptyWords(fresh, 'No open issues.')).toBe('No open issues.');
    const failing = view({
      github: github({ state: 'error', okAt: ago(14 * 60_000), problem: OFFLINE }),
    });
    expect(emptyWords(failing, 'No open issues.')).toBe(
      'No open issues as of 14 min ago, the last good read.',
    );
    const never = view({ github: github({ state: 'error', okAt: null, problem: OFFLINE }) });
    expect(emptyWords(never, 'No open issues.')).toBe(
      "Can't tell: no good read since signald started.",
    );
    expect(emptyWords(view({}), 'No open issues.')).toBe('Waiting for a first read…');
  });
});
