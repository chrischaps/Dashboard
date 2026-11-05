import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MachineMarker, PeerChip } from './MachineBar';
import { probePeer, standingText, type PeerStanding } from './machine';

const HOST = 'legion.example.ts.net';
const peer = { label: 'desktop', host: HOST };
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const refused = () => Promise.reject(new TypeError('Failed to fetch'));

describe('asking how another machine stands (#248)', () => {
  it("asks that machine itself, with the phone's own cookie for it", async () => {
    const asked: [string, RequestInit][] = [];
    const standing = await probePeer(HOST, (url, init) => {
      asked.push([url, init]);
      return Promise.resolve(json({ label: 'desktop', paired: true, working: 2, waiting: 1 }));
    });
    expect(standing).toEqual({ state: 'paired', working: 2, waiting: 1 });
    expect(asked).toHaveLength(1);
    expect(asked[0]![0]).toBe(`https://${HOST}/peer`);
    expect(asked[0]![1].credentials).toBe('include');
  });

  it('says a machine that knows nothing of this phone is not paired', async () => {
    const standing = await probePeer(HOST, () =>
      Promise.resolve(json({ label: 'desktop', paired: false })),
    );
    expect(standing).toEqual({ state: 'unpaired' });
  });

  it("calls a machine awake when its answer can't be read, and sends no cookie to find out", async () => {
    const inits: RequestInit[] = [];
    const standing = await probePeer(HOST, (_url, init) => {
      inits.push(init);
      return init.mode === 'no-cors' ? Promise.resolve(new Response()) : refused();
    });
    expect(standing).toEqual({ state: 'awake' });
    expect(inits[1]).toMatchObject({ mode: 'no-cors', credentials: 'omit' });
  });

  it('calls a machine awake when Tailscale answers for a Signal that is off', async () => {
    const standing = await probePeer(HOST, () =>
      Promise.resolve(new Response('Bad Gateway', { status: 502 })),
    );
    expect(standing).toEqual({ state: 'awake' });
  });

  it('calls a machine asleep when nothing answers at all', async () => {
    expect(await probePeer(HOST, refused)).toEqual({ state: 'asleep' });
  });

  it('says asleep within the timeout when a request just hangs', async () => {
    let calls = 0;
    const started = Date.now();
    const standing = await probePeer(
      HOST,
      (_url, init) =>
        new Promise((_resolve, reject) => {
          calls++;
          init.signal!.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
        }),
      40,
    );
    expect(standing).toEqual({ state: 'asleep' });
    // A hang is its own answer: no second request to wait for.
    expect(calls).toBe(1);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe('the switcher', () => {
  const chip = (standing: PeerStanding, newTab = false) =>
    renderToStaticMarkup(<PeerChip peer={peer} standing={standing} newTab={newTab} />);

  it('counts what is happening there, in words', () => {
    expect(standingText({ state: 'paired', working: 2, waiting: 1 })).toBe('2 working · 1 waiting');
    expect(standingText({ state: 'paired', working: 0, waiting: 3 })).toBe('3 waiting');
    expect(standingText({ state: 'paired', working: 0, waiting: 0 })).toBe('quiet');
  });

  it('is a plain link to the machine, one tap, in this window', () => {
    const html = chip({ state: 'paired', working: 2, waiting: 0 });
    expect(html).toContain(`href="https://${HOST}/"`);
    expect(html).toContain('2 working');
    expect(html).not.toContain('target=');
  });

  it("takes an unpaired phone to the page that says how, and doesn't look broken", () => {
    const html = chip({ state: 'unpaired' });
    expect(html).toContain(`href="https://${HOST}/"`);
    expect(html).toContain('not paired');
  });

  it("says a machine is asleep, and doesn't offer a link nothing would answer", () => {
    const html = chip({ state: 'asleep' });
    expect(html).toContain('asleep');
    expect(html).not.toContain('href=');
  });

  it("opens a new tab from a machine's own browser", () => {
    expect(chip({ state: 'awake' }, true)).toContain('target="_blank"');
  });

  it('marks this Signal, and it is not a link', () => {
    const html = renderToStaticMarkup(<MachineMarker machine={{ label: 'laptop', peers: [] }} />);
    expect(html).toContain('laptop');
    expect(html).toContain('aria-current="true"');
    expect(html).not.toContain('href=');
  });
});
