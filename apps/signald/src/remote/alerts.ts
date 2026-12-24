import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  ALERT_KINDS,
  ALERT_PAYLOAD_BYTES,
  DEFAULT_ALERT_KINDS,
  alertItems,
  alertLine,
  type AlertCounts,
  type AlertItem,
  type AlertKind,
  type AlertPayload,
  type AlertsStatus,
  type Patch,
  type Snapshot,
} from '@signal/shared';
import { encryptPayload, sendPush, VapidKeys, type PushFetch, type PushTarget } from './webpush.js';

// Telling a paired phone when something needs you (#250, DESIGN.md §5). Each machine runs this for
// itself, with its own key and its own subscriptions, as it does its own devices.
//
// Every item a phone has been told about is written down, so nothing repeats: not after a dismiss,
// not after a restart, not when GitHub reconsiders a PR for a minute. A first item waits `hold`
// for others to arrive with it, and pushes keep `gap` apart, so a burst is one buzz.

/** How long a first item waits for company. A session answered inside this never buzzes. */
const HOLD_MS = 15_000;
/** The least time between two pushes to one phone. Hold and gap together stay under a minute. */
const GAP_MS = 45_000;
/**
 * A session that stops waiting is forgotten after this long, so its next question is news, and a
 * collector's hiccup isn't. Everything else is keyed to one occurrence, and kept far longer.
 */
const WAITING_GRACE_MS = 2 * 60_000;
const KEPT_MS = 7 * 24 * 60 * 60_000;
/** A phone that's off for longer than this has heard about it some other way. */
const TTL_S = 6 * 60 * 60;
/** How often it looks again with nothing happening, which is what ages things out. */
const SWEEP_MS = 30_000;
/** Patches arrive in bursts, and a snapshot reads the whole store. */
const SETTLE_MS = 1_000;

/** The events that can change what's alertable. Everything else is left alone. */
const RELEVANT = /^(session\.|pr\.|ci\.|run\.|issue\.|project\.)/;

interface Told {
  /** Which send told the phone; 0 for an item it was never told about, and won't be. */
  seq: number;
  /** When it was last seen to be true. */
  seen: number;
}

interface Subscription extends PushTarget {
  deviceId: string;
  kinds: AlertKind[];
  seq: number;
  /** Sends up to this one have been dismissed or opened. */
  dismissedThrough: number;
  told: Record<string, Told>;
  lastSentAt: number | null;
  /** What the last alert counted. */
  lastAlert: string[];
  lastError: string | null;
  /** The last attempt, good or bad, which sets the gap. Not saved. */
  lastTriedAt?: number;
  /** When the first unsent item showed up. Not saved: a restart starts its hold again. */
  firstFreshAt?: number | null;
  /** A push service's Retry-After. */
  notBefore?: number;
}

export interface AlertsOptions {
  path: string;
  vapidPath: string;
  snapshot: () => Snapshot;
  /** Who's still paired. A subscription outlives its device by no longer than one look. */
  deviceIds: () => string[];
  fetch?: PushFetch;
  now?: () => number;
  holdMs?: number;
  gapMs?: number;
  log?: (message: string) => void;
}

const validKinds = (raw: unknown): AlertKind[] | null =>
  Array.isArray(raw) && raw.every((k) => (ALERT_KINDS as readonly unknown[]).includes(k))
    ? ALERT_KINDS.filter((k) => raw.includes(k))
    : null;

export class Alerts {
  private readonly subs: Map<string, Subscription>;
  private readonly vapid: VapidKeys;
  private readonly now: () => number;
  private readonly fetch: PushFetch;
  private readonly holdMs: number;
  private readonly gapMs: number;
  private readonly log: (message: string) => void;
  private timer: NodeJS.Timeout | undefined;
  private settling: NodeJS.Timeout | undefined;
  private sweep: NodeJS.Timeout | undefined;
  private sending = new Set<string>();

  constructor(private readonly options: AlertsOptions) {
    this.vapid = new VapidKeys(options.vapidPath);
    this.now = options.now ?? Date.now;
    this.fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.holdMs = options.holdMs ?? HOLD_MS;
    this.gapMs = options.gapMs ?? GAP_MS;
    this.log = options.log ?? ((message) => console.log(`alerts: ${message}`));
    this.subs = new Map(load(options.path, this.log).map((s) => [s.deviceId, s]));
  }

  /** Starts watching. Returns the stop. main.ts calls it once the collectors have made a pass. */
  start(subscribe: (listener: (patch: Patch) => void) => () => void): () => void {
    const unsubscribe = subscribe((patch) => {
      if (this.subs.size === 0 || !RELEVANT.test(patch.event.kind) || this.settling) return;
      this.settling = setTimeout(() => {
        this.settling = undefined;
        this.look();
      }, SETTLE_MS);
      this.settling.unref?.();
    });
    this.sweep = setInterval(() => this.look(), SWEEP_MS);
    this.sweep.unref?.();
    this.look();
    return () => {
      unsubscribe();
      clearInterval(this.sweep);
      clearTimeout(this.timer);
      clearTimeout(this.settling);
    };
  }

  status(deviceId: string | null): AlertsStatus {
    const sub = deviceId ? this.subs.get(deviceId) : undefined;
    return {
      onDevice: deviceId !== null,
      publicKey: deviceId !== null ? this.vapid.publicKey() : null,
      subscribed: sub !== undefined,
      kinds: sub?.kinds ?? [...DEFAULT_ALERT_KINDS],
      lastSentAt: sub?.lastSentAt ? new Date(sub.lastSentAt).toISOString() : null,
      lastAlert: sub?.lastAlert ?? [],
      lastError: sub?.lastError ?? null,
    };
  }

  /**
   * Turns alerts on for a device, or carries its settings to a new endpoint. What's already
   * waiting counts as known: turning alerts on shouldn't set off everything at once.
   */
  subscribe(deviceId: string, target: PushTarget): void {
    const had = this.subs.get(deviceId);
    const sub: Subscription = had
      ? { ...had, ...target, lastError: null }
      : {
          ...target,
          deviceId,
          kinds: [...DEFAULT_ALERT_KINDS],
          seq: 0,
          dismissedThrough: 0,
          told: {},
          lastSentAt: null,
          lastAlert: [],
          lastError: null,
        };
    if (!had) {
      const now = this.now();
      for (const item of this.items()) sub.told[item.key] = { seq: 0, seen: now };
    }
    this.subs.set(deviceId, sub);
    this.save();
  }

  unsubscribe(deviceId: string): boolean {
    const had = this.subs.delete(deviceId);
    if (had) this.save();
    return had;
  }

  /** Which kinds this device wants. Null when the body isn't a list of kinds. */
  setKinds(deviceId: string, raw: unknown): AlertKind[] | null {
    const kinds = validKinds(raw);
    const sub = this.subs.get(deviceId);
    if (!kinds || !sub) return null;
    sub.kinds = kinds;
    this.save();
    return kinds;
  }

  /** The phone dismissed or opened the alert from send `through`. Only ever moves forward. */
  dismiss(deviceId: string, through: number): void {
    const sub = this.subs.get(deviceId);
    if (!sub) return;
    const next = Math.min(Math.max(sub.dismissedThrough, Math.trunc(through)), sub.seq);
    if (next === sub.dismissedThrough) return;
    sub.dismissedThrough = next;
    this.save();
  }

  /** One push now, about nothing, to prove the path works. Says why, if it doesn't. */
  async test(deviceId: string): Promise<{ ok: boolean; error: string | null }> {
    const sub = this.subs.get(deviceId);
    if (!sub) return { ok: false, error: 'Alerts are off on this phone' };
    const error = await this.push(sub, { body: 'Alerts reach this phone.' });
    this.save();
    return { ok: error === null, error };
  }

  /** Decides, for every subscription, what's news. Exposed so tests can drive the clock. */
  look(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.subs.size === 0) return;
    const items = this.items();
    const now = this.now();
    const paired = new Set(this.options.deviceIds());
    let dirty = false;
    let wake = Infinity;

    for (const sub of [...this.subs.values()]) {
      if (!paired.has(sub.deviceId)) {
        this.subs.delete(sub.deviceId);
        dirty = true;
        continue;
      }
      dirty = remember(sub, items, now) || dirty;

      const fresh: AlertItem[] = [];
      for (const item of items) {
        if (sub.told[item.key]) continue;
        if (sub.kinds.includes(item.kind)) {
          fresh.push(item);
        } else {
          // A kind it doesn't want counts as known, so choosing it later isn't a flood of old news.
          sub.told[item.key] = { seq: 0, seen: now };
          dirty = true;
        }
      }
      if (fresh.length === 0) {
        sub.firstFreshAt = null;
        continue;
      }
      sub.firstFreshAt ??= now;
      const due = Math.max(
        sub.firstFreshAt + this.holdMs,
        Math.max(sub.lastSentAt ?? 0, sub.lastTriedAt ?? 0) + this.gapMs,
        sub.notBefore ?? 0,
      );
      if (now >= due && !this.sending.has(sub.deviceId))
        void this.tell(sub, items, fresh).catch((err: unknown) =>
          this.log(`an alert failed: ${(err as Error).message}`),
        );
      else wake = Math.min(wake, Math.max(due, now + 1_000));
    }
    if (dirty) this.save();
    if (wake !== Infinity) {
      this.timer = setTimeout(() => this.look(), wake - now);
      this.timer.unref?.();
    }
  }

  /** Waits for the sends in flight. For tests. */
  async settled(): Promise<void> {
    while (this.sending.size > 0) await new Promise((resolve) => setTimeout(resolve, 1));
  }

  private items(): AlertItem[] {
    return alertItems(this.options.snapshot(), this.now());
  }

  private async tell(sub: Subscription, items: AlertItem[], fresh: AlertItem[]): Promise<void> {
    this.sending.add(sub.deviceId);
    const now = this.now();
    const seq = sub.seq + 1;
    // The count is what's still open: this send's, and earlier ones not dismissed.
    const counts: AlertCounts = {};
    const counted: string[] = [];
    const open = (item: AlertItem) => {
      const told = sub.told[item.key];
      return told && told.seq > sub.dismissedThrough;
    };
    for (const item of items) {
      if (!sub.kinds.includes(item.kind)) continue;
      if (!fresh.includes(item) && !open(item)) continue;
      counts[item.kind] = (counts[item.kind] ?? 0) + 1;
      counted.push(item.key);
    }
    let error: string | null;
    try {
      error = await this.push(sub, { body: alertLine(counts), seq });
    } finally {
      this.sending.delete(sub.deviceId);
    }
    // A failed send stays unsent, and is tried again after the gap.
    sub.lastTriedAt = now;
    if (error === null) {
      sub.lastSentAt = now;
      sub.lastAlert = counted;
      sub.seq = seq;
      for (const item of fresh) sub.told[item.key] = { seq, seen: now };
      sub.firstFreshAt = null;
    }
    this.save();
    if (this.subs.get(sub.deviceId) === sub) this.look();
  }

  /** One push. Null when the service took it, else why not. A subscription it's lost is dropped. */
  private async push(sub: Subscription, payload: AlertPayload): Promise<string | null> {
    const now = this.now();
    let error: string | null = null;
    let body: Buffer | undefined;
    try {
      body = encryptPayload(Buffer.from(JSON.stringify(payload)), sub, {
        padTo: ALERT_PAYLOAD_BYTES,
      });
      const res = await sendPush(sub, body, this.vapid, {
        fetch: this.fetch,
        now,
        ttlS: TTL_S,
        urgency: 'high',
        // While the phone's off, the newest count replaces the ones before it.
        topic: 'signal-alerts',
      });
      if (res.status === 404 || res.status === 410) {
        // The phone may have subscribed again while this was in flight: that one still works.
        if (this.subs.get(sub.deviceId)?.endpoint === sub.endpoint) {
          this.subs.delete(sub.deviceId);
          this.log(`a push subscription has ended (${res.status}), so it's removed`);
        }
        return 'The browser ended this subscription';
      }
      if (res.status === 429) {
        const wait = Number(res.headers.get('retry-after'));
        sub.notBefore = now + (Number.isFinite(wait) && wait > 0 ? wait * 1000 : 5 * 60_000);
      }
      if (!res.ok) error = `The push service answered ${res.status}`;
    } catch (err) {
      const why = (err as Error).message;
      // No body means it never got as far as sending: a key saved before subscribing checked it.
      error = body
        ? `Couldn't reach the push service: ${why}`
        : `Couldn't encrypt for this phone, so turn its alerts off and on again: ${why}`;
    }
    if (error !== sub.lastError && error) this.log(error);
    sub.lastError = error;
    return error;
  }

  /**
   * Never throws: timers call it, and on Windows the rename fails while another program holds the
   * file. Each save writes everything, so the next change writes what this one couldn't.
   */
  private save(): void {
    try {
      this.write();
    } catch (err) {
      this.log(`can't save until the next change: ${(err as Error).message}`);
    }
  }

  private write(): void {
    mkdirSync(dirname(this.options.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.options.path}.tmp`;
    const rows = [...this.subs.values()].map((s) => ({
      deviceId: s.deviceId,
      endpoint: s.endpoint,
      p256dh: s.p256dh,
      auth: s.auth,
      kinds: s.kinds,
      seq: s.seq,
      dismissedThrough: s.dismissedThrough,
      told: s.told,
      lastSentAt: s.lastSentAt,
      lastAlert: s.lastAlert,
      lastError: s.lastError,
    }));
    writeFileSync(tmp, JSON.stringify(rows, null, 2) + '\n', { mode: 0o600 });
    renameSync(tmp, this.options.path);
  }
}

/** Notes what's still true, and lets go of what's been gone long enough. True if any let go. */
function remember(sub: Subscription, items: AlertItem[], now: number): boolean {
  const present = new Set(items.map((i) => i.key));
  let changed = false;
  for (const [key, told] of Object.entries(sub.told)) {
    if (present.has(key)) {
      told.seen = now;
      continue;
    }
    const kept = key.startsWith('waiting:') ? WAITING_GRACE_MS : KEPT_MS;
    if (now - told.seen > kept) {
      delete sub.told[key];
      changed = true;
    }
  }
  return changed;
}

/** A missing or unreadable file is no subscriptions: alerts stay quiet until turned on again. */
function load(path: string, log: (message: string) => void): Subscription[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
      log(`can't read ${path}: ${(err as Error).message}`);
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) throw new Error('not a list');
    return parsed
      .filter(
        (s): s is Subscription =>
          typeof s?.deviceId === 'string' &&
          typeof s?.endpoint === 'string' &&
          typeof s?.p256dh === 'string' &&
          typeof s?.auth === 'string',
      )
      .map((s) => ({
        ...s,
        kinds: validKinds(s.kinds) ?? [...DEFAULT_ALERT_KINDS],
        seq: Number(s.seq) || 0,
        dismissedThrough: Number(s.dismissedThrough) || 0,
        told: s.told && typeof s.told === 'object' ? s.told : {},
        lastSentAt: s.lastSentAt ?? null,
        lastAlert: Array.isArray(s.lastAlert) ? s.lastAlert : [],
        lastError: s.lastError ?? null,
      }));
  } catch (err) {
    log(`ignoring ${path}: ${(err as Error).message}`);
    return [];
  }
}
