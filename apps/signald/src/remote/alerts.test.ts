import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALERT_PAYLOAD_BYTES,
  TOKEN_HEADER,
  emptySnapshot,
  type AlertsStatus,
  type PullRequest,
  type Session,
  type Snapshot,
} from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { Store } from '../store/store.js';
import { Alerts } from './alerts.js';
import { Devices } from './devices.js';
import { encryptPayload, isPushEndpoint, isPushKey, VapidKeys } from './webpush.js';

// A phone's alerts (#250). The clock is a variable, so holds and gaps pass without waiting.

const b64 = (b: Buffer) => b.toString('base64url');

/** A key of the right shape that's no point on the curve (#330). */
function offCurve(p256dh: string): string {
  const key = Buffer.from(p256dh, 'base64url');
  key[64]! ^= 1;
  return b64(key);
}

/** A browser's half of the exchange, which can read what signald seals for it. */
function browser() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    target: {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      p256dh: b64(ecdh.getPublicKey()),
      auth: b64(auth),
    },
    open: (body: Buffer) => decrypt(body, ecdh, auth),
  };
}

function decrypt(body: Buffer, ecdh: ReturnType<typeof createECDH>, auth: Buffer) {
  const salt = body.subarray(0, 16);
  const idLength = body.readUInt8(20);
  const senderKey = body.subarray(21, 21 + idLength);
  const sealed = body.subarray(21 + idLength);
  const derive = (ikm: Buffer, s: Buffer, info: Buffer, n: number) =>
    Buffer.from(hkdfSync('sha256', ikm, s, info, n));
  const ikm = derive(
    ecdh.computeSecret(senderKey),
    auth,
    Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), senderKey]),
    32,
  );
  const key = derive(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = derive(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const decipher = createDecipheriv('aes-128-gcm', key, nonce);
  decipher.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
  const end = plain.lastIndexOf(2);
  return { text: plain.subarray(0, end).toString(), recordBytes: plain.length };
}

const session = (id: string, status: Session['status'] = 'waiting'): Session => ({
  sessionId: id,
  pid: 1,
  projectId: 'chrischaps/dashboard',
  cwd: 'C:/dev/Dashboard',
  kind: 'background',
  name: `#250 secret title ${id}`,
  status,
  issueN: 250,
  rssBytes: 0,
  startedAt: '2026-11-05T10:00:00Z',
  seenAt: '2026-11-05T10:00:00Z',
});

const pull = (n: number, sha: string, over: Partial<PullRequest> = {}): PullRequest =>
  ({
    projectId: 'chrischaps/dashboard',
    n,
    title: `Secret PR ${n}`,
    url: '',
    state: 'open',
    isDraft: false,
    headRef: 'x',
    headSha: sha,
    baseRef: 'main',
    mergeable: 'mergeable',
    mergeState: 'clean',
    checks: 'success',
    additions: 0,
    deletions: 0,
    changedFiles: 0,
    comments: 0,
    closes: [],
    issueN: null,
    presentation: null,
    createdAt: '2026-11-05T10:00:00Z',
    updatedAt: '2026-11-05T10:00:00Z',
    mergedAt: null,
    ...over,
  }) as PullRequest;

function rig() {
  const home = mkdtempSync(join(tmpdir(), 'signal-alerts-'));
  let clock = Date.parse('2026-11-05T12:00:00Z');
  const state: Snapshot = {
    ...emptySnapshot(),
    projects: {
      'chrischaps/dashboard': {
        id: 'chrischaps/dashboard',
        name: 'Dashboard',
        path: 'C:/dev/Dashboard',
        remote: null,
        aliases: [],
        hidden: false,
        links: [],
      },
    },
  };
  const phone = browser();
  const sent: { url: string; init: RequestInit; text: string; size: number }[] = [];
  const answers: (Response | Error | Promise<Response>)[] = [];
  const logged: string[] = [];
  const paired = new Set(['pixel']);
  const options = {
    path: join(home, 'alerts.json'),
    vapidPath: join(home, 'vapid.json'),
    snapshot: () => state,
    deviceIds: () => [...paired],
    now: () => clock,
    log: (message: string) => void logged.push(message),
    fetch: async (url: string, init: RequestInit) => {
      const body = Buffer.from(init.body as Uint8Array);
      sent.push({ url, init, text: phone.open(body).text, size: body.length });
      const answer = answers.shift() ?? new Response(null, { status: 201 });
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  const alerts = new Alerts(options);
  const look = async () => {
    alerts.look();
    await alerts.settled();
  };
  const pass = async (ms: number) => {
    clock += ms;
    await look();
  };
  return { alerts, state, phone, sent, answers, logged, paired, home, options, look, pass };
}

const bodyOf = (s: { text: string }) => (JSON.parse(s.text) as { body: string }).body;

describe('encryption', () => {
  it("matches RFC 8291's worked example, byte for byte", () => {
    const sealed = encryptPayload(
      Buffer.from('When I grow up, I want to be a watermelon'),
      {
        p256dh:
          'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        auth: 'BTBZMqHH6r4Tts7J_aSIgg',
      },
      {
        privateKey: Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'),
        salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'),
      },
    );
    expect(sealed.toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    );
  });

  it('pads every message to one size, so its length says nothing', () => {
    const phone = browser();
    const seal = (text: string) =>
      encryptPayload(Buffer.from(text), phone.target, { padTo: ALERT_PAYLOAD_BYTES });
    expect(seal('a').length).toBe(seal('a much longer message than that').length);
    expect(phone.open(seal('a')).text).toBe('a');
  });
});

describe('VAPID', () => {
  it('signs for the endpoint origin, and names no machine', () => {
    const home = mkdtempSync(join(tmpdir(), 'signal-vapid-'));
    const keys = new VapidKeys(join(home, 'vapid.json'));
    const auth = keys.authorization('https://fcm.googleapis.com/fcm/send/abc', 1_000_000);
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(auth)!;
    const claims = JSON.parse(Buffer.from(jwt!.split('.')[1]!, 'base64url').toString());
    expect(claims.aud).toBe('https://fcm.googleapis.com');
    expect(claims.sub).toBe('https://signal.invalid/');
    expect(k).toBe(keys.publicKey());
    expect(Buffer.from(k!, 'base64url').length).toBe(65);
    // The same key comes back: a new one would strand every subscription.
    expect(new VapidKeys(join(home, 'vapid.json')).publicKey()).toBe(keys.publicKey());
    if (process.platform !== 'win32')
      expect(statSync(join(home, 'vapid.json')).mode & 0o077).toBe(0);
  });
});

describe('what a phone hears', () => {
  it('says nothing about what was already waiting when alerts went on', async () => {
    const r = rig();
    r.state.sessions = { a: session('a') };
    r.alerts.subscribe('pixel', r.phone.target);
    await r.pass(120_000);
    expect(r.sent).toHaveLength(0);
  });

  it('holds a first item, then sends a count and no text', async () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    r.state.sessions = { a: session('a') };
    await r.look();
    expect(r.sent).toHaveLength(0);
    await r.pass(15_000);
    expect(r.sent).toHaveLength(1);
    const push = r.sent[0]!;
    expect(bodyOf(push)).toBe('1 session waiting');
    expect(push.text).not.toMatch(/secret|dashboard|250/i);
    // DESIGN.md gives this size: salt, record size, key, a padded record and its tag.
    expect(push.size).toBe(21 + 65 + ALERT_PAYLOAD_BYTES + 1 + 16);
    const headers = push.init.headers as Record<string, string>;
    expect(headers.urgency).toBe('high');
    expect(headers.topic).toBe('signal-alerts');
    expect(headers['content-encoding']).toBe('aes128gcm');
    expect(push.init.redirect).toBe('error');
  });

  it('never buzzes for a session answered inside the hold', async () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    r.state.sessions = { a: session('a') };
    await r.look();
    r.state.sessions = { a: session('a', 'working') };
    await r.pass(15_000);
    await r.pass(60_000);
    expect(r.sent).toHaveLength(0);
  });

  it('groups a burst into one push', async () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    r.state.sessions = { a: session('a') };
    await r.look();
    r.state.sessions = { a: session('a'), b: session('b'), c: session('c') };
    await r.pass(15_000);
    expect(r.sent).toHaveLength(1);
    expect(bodyOf(r.sent[0]!)).toBe('3 sessions waiting');
    expect(r.alerts.status('pixel').lastAlert).toEqual(['waiting:a', 'waiting:b', 'waiting:c']);
  });

  it('keeps pushes apart, and still reaches the phone within a minute', async () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    r.state.sessions = { a: session('a') };
    await r.look();
    await r.pass(15_000);
    expect(r.sent).toHaveLength(1);
    r.state.sessions = { a: session('a'), b: session('b') };
    await r.pass(5_000);
    await r.pass(15_000);
    expect(r.sent).toHaveLength(1);
    await r.pass(25_000);
    expect(r.sent).toHaveLength(2);
    // The earlier one hasn't been dismissed, so it's still in the count.
    expect(bodyOf(r.sent[1]!)).toBe('2 sessions waiting');
  });

  it("doesn't repeat a dismissed item, or count it in the next push", async () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    r.state.sessions = { a: session('a') };
    await r.look();
    await r.pass(15_000);
    r.alerts.dismiss('pixel', 1);
    await r.pass(600_000);
    expect(r.sent).toHaveLength(1);

    r.state.sessions = { a: session('a'), b: session('b') };
    await r.look();
    await r.pass(15_000);
    expect(r.sent).toHaveLength(2);
    expect(bodyOf(r.sent[1]!)).toBe('1 session waiting');
    expect(r.alerts.status('pixel').lastAlert).toEqual(['waiting:b']);
  });

  it('remembers across a restart', async () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    r.state.sessions = { a: session('a') };
    await r.look();
    await r.pass(15_000);
    r.alerts.dismiss('pixel', 1);

    const again = new Alerts(r.options);
    again.look();
    await again.settled();
    await r.pass(600_000);
    again.look();
    await again.settled();
    expect(r.sent).toHaveLength(1);
  });

  it('tells a new question from the same session, but not a brief flicker', async () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    r.state.sessions = { a: session('a') };
    await r.look();
    await r.pass(15_000);
    // A collector's hiccup: gone for 30 s, then back.
    r.state.sessions = {};
    await r.pass(30_000);
    r.state.sessions = { a: session('a') };
    await r.pass(120_000);
    expect(r.sent).toHaveLength(1);
    // Answered, working a while, then asking again.
    r.state.sessions = { a: session('a', 'working') };
    await r.pass(60_000);
    await r.pass(61_000);
    await r.pass(1_000);
    r.state.sessions = { a: session('a') };
    await r.look();
    await r.pass(15_000);
    expect(r.sent).toHaveLength(2);
  });

  it('honours kinds: quiet by default, and adding one is no flood of old news', async () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    r.state.pulls = { 'chrischaps/dashboard#7': pull(7, 'aaa') };
    await r.look();
    await r.pass(60_000);
    expect(r.sent).toHaveLength(0);

    expect(r.alerts.setKinds('pixel', ['waiting', 'review'])).toEqual(['waiting', 'review']);
    await r.pass(60_000);
    expect(r.sent).toHaveLength(0);

    r.state.pulls['chrischaps/dashboard#8'] = pull(8, 'bbb');
    await r.look();
    await r.pass(15_000);
    expect(r.sent).toHaveLength(1);
    expect(bodyOf(r.sent[0]!)).toBe('1 PR ready');
  });

  it('tells a PR once per commit, however its checks wobble', async () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    r.alerts.setKinds('pixel', ['review']);
    const key = 'chrischaps/dashboard#7';
    r.state.pulls = { [key]: pull(7, 'aaa') };
    await r.look();
    await r.pass(15_000);
    expect(r.sent).toHaveLength(1);
    r.state.pulls = { [key]: pull(7, 'aaa', { mergeable: 'unknown' }) };
    await r.pass(600_000);
    r.state.pulls = { [key]: pull(7, 'aaa') };
    await r.pass(600_000);
    expect(r.sent).toHaveLength(1);
    r.state.pulls = { [key]: pull(7, 'bbb') };
    await r.look();
    await r.pass(15_000);
    expect(r.sent).toHaveLength(2);
  });

  it('tries a failed send again, and says why meanwhile', async () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    r.state.sessions = { a: session('a') };
    r.answers.push(new Error('offline'));
    await r.look();
    await r.pass(15_000);
    expect(r.sent).toHaveLength(1);
    expect(r.alerts.status('pixel').lastError).toMatch(/offline/);
    expect(r.alerts.status('pixel').lastSentAt).toBeNull();
    await r.pass(45_000);
    expect(r.sent).toHaveLength(2);
    expect(r.alerts.status('pixel').lastError).toBeNull();
    expect(r.alerts.status('pixel').lastSentAt).not.toBeNull();
  });

  it('waits out a Retry-After', async () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    r.state.sessions = { a: session('a') };
    r.answers.push(new Response(null, { status: 429, headers: { 'retry-after': '300' } }));
    await r.look();
    await r.pass(15_000);
    await r.pass(60_000);
    expect(r.sent).toHaveLength(1);
    await r.pass(240_000);
    expect(r.sent).toHaveLength(2);
  });

  it('drops a subscription its push service has ended', async () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    r.state.sessions = { a: session('a') };
    r.answers.push(new Response(null, { status: 410 }));
    await r.look();
    await r.pass(15_000);
    expect(r.alerts.status('pixel').subscribed).toBe(false);
    await r.pass(120_000);
    expect(r.sent).toHaveLength(1);
  });

  it('keeps a new subscription when a late 410 answers for the old one (#330)', async () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    r.state.sessions = { a: session('a') };
    let answer!: (res: Response) => void;
    r.answers.push(new Promise((resolve) => (answer = resolve)));
    await r.look();
    const inFlight = r.pass(15_000);
    // The browser swaps its subscription while the push to the old one is still out.
    const endpoint = 'https://fcm.googleapis.com/fcm/send/new';
    r.alerts.subscribe('pixel', { ...r.phone.target, endpoint });
    answer(new Response(null, { status: 410 }));
    await inFlight;
    expect(r.alerts.status('pixel').subscribed).toBe(true);
    expect(JSON.parse(readFileSync(r.options.path, 'utf8'))).toMatchObject([{ endpoint }]);
    await r.pass(60_000);
    expect(r.sent.map((s) => s.url)).toEqual([r.phone.target.endpoint, endpoint]);
  });

  it("outlives a saved key it can't use, and says so (#330)", async () => {
    const r = rig();
    r.alerts.subscribe('pixel', { ...r.phone.target, p256dh: offCurve(r.phone.target.p256dh) });
    r.state.sessions = { a: session('a') };
    await r.look();
    await r.pass(15_000);
    expect(r.sent).toHaveLength(0);
    expect(r.logged).toEqual([expect.stringMatching(/^Couldn't encrypt for this phone/)]);
    expect(r.alerts.status('pixel').lastError).toBe(r.logged[0]);
    // Nothing is stuck: with a good key, the alert that couldn't go goes.
    r.alerts.subscribe('pixel', r.phone.target);
    await r.pass(45_000);
    expect(r.sent).toHaveLength(1);
  });

  it("outlives an alerts.json it can't replace, and saves at the next change (#330)", async () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    // A folder in the file's place fails the rename on every OS, as a held file does on Windows.
    rmSync(r.options.path);
    mkdirSync(r.options.path);
    r.state.sessions = { a: session('a') };
    await r.look();
    await r.pass(15_000);
    expect(r.sent).toHaveLength(1);
    expect(r.logged).toEqual([expect.stringMatching(/^can't save until the next change: /)]);
    // look() saves too, from a timer: here, on forgetting a session that stopped waiting.
    r.state.sessions = {};
    expect(() => r.alerts.look()).not.toThrow();
    await r.pass(121_000);
    expect(r.logged).toHaveLength(2);

    rmSync(r.options.path, { recursive: true });
    r.alerts.dismiss('pixel', 1);
    expect(JSON.parse(readFileSync(r.options.path, 'utf8'))).toMatchObject([
      { deviceId: 'pixel', seq: 1, dismissedThrough: 1, told: {} },
    ]);
    expect(r.logged).toHaveLength(2);
  });

  it('sends nothing to a device no longer paired, and forgets its subscription', async () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    r.state.sessions = { a: session('a') };
    await r.look();
    r.paired.clear();
    await r.pass(15_000);
    expect(r.sent).toHaveLength(0);
    expect(readFileSync(r.options.path, 'utf8')).not.toContain('fcm.googleapis');
  });

  it("can't be moved backwards or past what was sent", () => {
    const r = rig();
    r.alerts.subscribe('pixel', r.phone.target);
    r.alerts.dismiss('pixel', 99);
    const rows = () => JSON.parse(readFileSync(r.options.path, 'utf8'))[0];
    expect(rows().dismissedThrough).toBe(0);
  });
});

describe('the routes', () => {
  const HOST = 'msi.example.ts.net';
  const ORIGIN = `https://${HOST}`;

  function server() {
    const home = mkdtempSync(join(tmpdir(), 'signal-alert-routes-'));
    const config = { ...loadConfig([], { SIGNAL_HOME: home }) };
    const store = Store.open({ path: ':memory:' });
    const devices = new Devices(join(home, 'devices.json'));
    const sent: string[] = [];
    const alerts = new Alerts({
      path: join(home, 'alerts.json'),
      vapidPath: join(home, 'vapid.json'),
      snapshot: () => store.snapshot(),
      deviceIds: () => devices.list().map((d) => d.id),
      log: () => {},
      fetch: async (url) => {
        sent.push(url);
        return new Response(null, { status: 201 });
      },
    });
    const app = createApp(config, {
      store,
      devices,
      alerts,
      remoteHosts: [HOST],
      statusline: { settingsPath: join(home, 'settings.json') },
    });
    const socket = (port: number) => ({
      incoming: { socket: Object.assign(new EventEmitter(), { localPort: port, destroy() {} }) },
    });
    const remote = (path: string, init: RequestInit = {}) =>
      app.request(
        `http://${HOST}${path}`,
        { ...init, headers: { host: HOST, origin: ORIGIN, ...init.headers } },
        socket(4318),
      );
    const loopback = (path: string, init: RequestInit = {}) =>
      app.request(`http://127.0.0.1:4317${path}`, init, socket(4317));
    const pair = async () => {
      const res = await remote('/pair', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: devices.startPairing('Pixel').code }),
      });
      return res.headers.get('set-cookie')!.split(';')[0]!;
    };
    return { app, config, devices, alerts, remote, loopback, pair, sent };
  }

  const json = (cookie: string, body: unknown): RequestInit => ({
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const subscription = () => {
    const { target } = browser();
    return { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } };
  };

  it('are closed to anyone unpaired', async () => {
    const s = server();
    expect((await s.remote('/api/alerts')).status).toBe(401);
    const res = await s.remote('/api/alerts/subscribe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(subscription()),
    });
    expect(res.status).toBe(401);
  });

  it('run the whole cycle for a paired phone', async () => {
    const s = server();
    const cookie = await s.pair();
    const before = (await (
      await s.remote('/api/alerts', { headers: { cookie } })
    ).json()) as AlertsStatus;
    expect(before).toMatchObject({ onDevice: true, subscribed: false, kinds: ['waiting'] });
    expect(before.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);

    const on = await s.remote('/api/alerts/subscribe', json(cookie, subscription()));
    expect(on.status).toBe(200);
    expect(((await on.json()) as AlertsStatus).subscribed).toBe(true);

    const kinds = await s.remote('/api/alerts/kinds', json(cookie, { kinds: ['failed'] }));
    expect(((await kinds.json()) as AlertsStatus).kinds).toEqual(['failed']);
    const bad = await s.remote('/api/alerts/kinds', json(cookie, { kinds: ['nonsense'] }));
    expect(bad.status).toBe(409);

    expect(
      (await s.remote('/api/alerts/test', { method: 'POST', headers: { cookie } })).status,
    ).toBe(200);
    expect(s.sent).toHaveLength(1);

    const off = await s.remote('/api/alerts/unsubscribe', { method: 'POST', headers: { cookie } });
    expect(((await off.json()) as AlertsStatus).subscribed).toBe(false);
  });

  it.each([
    ['this machine', 'http://127.0.0.1:4317/api/sweep/execute'],
    ['a plain address on the tailnet', 'https://100.64.0.1/x'],
    ['a look-alike', 'https://fcm.googleapis.com.evil.example/x'],
    ['another port', 'https://fcm.googleapis.com:8443/x'],
    ['not https', 'http://fcm.googleapis.com/x'],
  ])("won't aim signald at %s", async (_what, endpoint) => {
    const s = server();
    const cookie = await s.pair();
    const res = await s.remote(
      '/api/alerts/subscribe',
      json(cookie, { ...subscription(), endpoint }),
    );
    expect(res.status).toBe(400);
  });

  it("refuses a key that's no point on the curve, and keeps nothing (#330)", async () => {
    const s = server();
    const cookie = await s.pair();
    const good = subscription();
    const res = await s.remote(
      '/api/alerts/subscribe',
      json(cookie, { ...good, keys: { ...good.keys, p256dh: offCurve(good.keys.p256dh) } }),
    );
    expect(res.status).toBe(400);
    expect(s.alerts.status(s.devices.list()[0]!.id).subscribed).toBe(false);
  });

  it('refuses a cross-site request, even with the cookie', async () => {
    const s = server();
    const cookie = await s.pair();
    const res = await s.remote('/api/alerts/dismiss', {
      ...json(cookie, { through: 1 }),
      headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/json' },
    });
    expect(res.status).toBe(403);
  });

  it('belong to a phone: the loopback UI can read, and not write', async () => {
    const s = server();
    const read = (await (await s.loopback('/api/alerts')).json()) as AlertsStatus;
    expect(read).toMatchObject({ onDevice: false, publicKey: null, subscribed: false });
    const res = await s.loopback('/api/alerts/subscribe', {
      method: 'POST',
      headers: { [TOKEN_HEADER]: s.config.token, 'content-type': 'application/json' },
      body: JSON.stringify(subscription()),
    });
    expect(res.status).toBe(403);
  });

  it('revoking a device ends its alerts at once', async () => {
    const s = server();
    const cookie = await s.pair();
    await s.remote('/api/alerts/subscribe', json(cookie, subscription()));
    const id = s.devices.list()[0]!.id;
    expect(s.alerts.status(id).subscribed).toBe(true);
    const res = await s.loopback(`/api/devices/${id}/revoke`, {
      method: 'POST',
      headers: { [TOKEN_HEADER]: s.config.token },
    });
    expect(res.status).toBe(200);
    expect(s.alerts.status(id).subscribed).toBe(false);
  });
});

describe('isPushKey', () => {
  const good = browser().target.p256dh;
  const starting = (byte: number) => {
    const key = Buffer.from(good, 'base64url');
    key[0] = byte;
    return b64(key);
  };
  it('takes what a browser gives', () => expect(isPushKey(good)).toBe(true));
  it.each([
    ['a point off the curve', offCurve(good)],
    ['all zeros', b64(Buffer.alloc(65))],
    ['a compressed point', b64(Buffer.from(starting(2), 'base64url').subarray(0, 33))],
    // OpenSSL reads this form, but no browser writes it.
    ['a hybrid point', starting(6 + (Buffer.from(good, 'base64url')[64]! & 1))],
    ['padding', `${good}=`],
    ['nothing', ''],
  ])('refuses %s', (_what, key) => expect(isPushKey(key)).toBe(false));
});

describe('isPushEndpoint', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://jmt17.google.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc',
    'https://wns2-par02p.notify.windows.com/w/?token=abc',
  ])('takes %s', (url) => expect(isPushEndpoint(url)).toBe(true));

  it.each([
    'http://fcm.googleapis.com/x',
    'https://fcm.googleapis.com:444/x',
    'https://user@fcm.googleapis.com/x',
    'https://fcm.googleapis.com.evil.example/x',
    'https://127.0.0.1:4317/api',
    'https://100.64.0.1/x',
    'not a url',
  ])('refuses %s', (url) => expect(isPushEndpoint(url)).toBe(false));
});
