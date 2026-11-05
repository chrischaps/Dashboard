import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

// #249: the service worker runs in no module system, so the test loads its source as the browser
// does, into a stand-in for `self`, then fires fetch events at it.
const SOURCE = readFileSync(fileURLToPath(new URL('../../public/sw.js', import.meta.url)), 'utf8');

function worker(network: () => Promise<Response>, search = '') {
  const handlers: Record<string, (e: unknown) => void> = {};
  const self = {
    location: { hostname: 'msi.tail1234.ts.net', search },
    addEventListener: (name: string, fn: (e: unknown) => void) => (handlers[name] = fn),
  };
  vi.stubGlobal('fetch', vi.fn(network));
  new Function('self', SOURCE)(self);
  const send = (mode: string) => {
    let answer: Promise<Response> | null = null;
    handlers.fetch!({
      request: { mode, url: 'https://msi.tail1234.ts.net/' },
      respondWith: (r: Promise<Response>) => (answer = r),
    });
    return answer as Promise<Response> | null;
  };
  return { send, handlers };
}

afterEach(() => vi.unstubAllGlobals());

describe('the offline page (#249)', () => {
  it('says which machine, when a page load gets no answer at all', async () => {
    const { send } = worker(() => Promise.reject(new TypeError('Failed to fetch')));
    const res = await send('navigate')!;
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).toContain("Can't reach msi");
    expect(text).toContain('may be asleep');
  });

  it('uses the label the switcher shows, when the page registered it with one', async () => {
    const down = () => Promise.reject(new TypeError('Failed to fetch'));
    const res = await worker(down, '?machine=laptop').send('navigate')!;
    expect(await res.text()).toContain("Can't reach laptop");
  });

  it('never trusts a label as markup', async () => {
    const down = () => Promise.reject(new TypeError('Failed to fetch'));
    const res = await worker(down, '?machine=%3Cscript%3Ex').send('navigate')!;
    expect(await res.text()).not.toContain('<script>x');
  });

  it.each([502, 503, 504])('says Signal is stopped when Tailscale answers %i for it', async (s) => {
    const { send } = worker(() => Promise.resolve(new Response('Bad gateway', { status: s })));
    expect(await (await send('navigate')!).text()).toContain("Signal isn't running on it");
  });

  it('lets a revoked phone through to the pairing page, never an offline shell', async () => {
    const { send } = worker(() => Promise.resolve(new Response('pair', { status: 401 })));
    const res = await send('navigate')!;
    expect(res.status).toBe(401);
    expect(await res.text()).toBe('pair');
  });

  it('passes a working page straight through', async () => {
    const { send } = worker(() => Promise.resolve(new Response('shell')));
    expect(await (await send('navigate')!).text()).toBe('shell');
  });

  it('stays out of everything but page loads, so the API and streams are untouched', () => {
    const { send } = worker(() => Promise.reject(new Error('should not be asked')));
    expect(send('cors')).toBeNull();
    expect(send('same-origin')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  // One worker per origin: the alerts (#250) and this page share it, so neither may lose the other.
  it('keeps the alerts worker in the same file', () => {
    const { handlers } = worker(() => Promise.resolve(new Response('shell')));
    for (const name of ['push', 'notificationclick', 'notificationclose', 'pushsubscriptionchange'])
      expect(handlers[name], name).toBeTypeOf('function');
  });

  it('names an alert with the label the page registered it with', async () => {
    const shown: string[] = [];
    const handlers: Record<string, (e: unknown) => void> = {};
    const self = {
      location: { hostname: 'msi.tail1234.ts.net', search: '?machine=laptop' },
      registration: { showNotification: async (title: string) => void shown.push(title) },
      addEventListener: (name: string, fn: (e: unknown) => void) => (handlers[name] = fn),
    };
    new Function('self', SOURCE)(self);
    let done: Promise<unknown> = Promise.resolve();
    handlers.push!({
      data: { json: () => ({ body: '1 needs you', seq: 1 }) },
      waitUntil: (p: Promise<unknown>) => (done = p),
    });
    await done;
    expect(shown).toEqual(['Signal · laptop']);
  });

  it('caches nothing, so nothing private can stay on the phone', () => {
    expect(SOURCE).not.toMatch(/caches\.|indexedDB|localStorage/);
  });
});
