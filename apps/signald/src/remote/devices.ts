import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PAIR_CODE_MS, type Device } from '@signal/shared';

// The phones paired with this machine (#247). Each holds its own random token, so one can be
// revoked without touching the install token or another device. Only a token's hash is written
// down: reading devices.json doesn't let anyone in. Each machine has its own file, so a phone
// pairs with the laptop and the desktop separately, and revoking on one leaves the other alone.

/** The part of a socket this needs. */
export interface Connection {
  once(event: 'close', listener: () => void): unknown;
  destroy(): unknown;
}

interface StoredDevice extends Device {
  hash: string;
}

/** lastSeenAt is for a person reading a list: an hour-old answer is fine, and saves a write. */
const SAVE_LAST_SEEN_MS = 10 * 60_000;

const sha256 = (text: string) => createHash('sha256').update(text).digest();

export class Devices {
  private devices: StoredDevice[];
  /** The one live pairing code, in memory only: a restart ends it. */
  private pending: { hash: Buffer; name: string; expiresAt: number } | null = null;
  private savedLastSeen = new Map<string, number>();
  /** Each device's open connections, so revoking can end a stream that's already running. */
  private connections = new Map<string, Set<Connection>>();

  constructor(
    private readonly path: string,
    private readonly now: () => number = Date.now,
  ) {
    this.devices = load(path);
  }

  list(): Device[] {
    return this.devices.map(({ id, name, pairedAt, lastSeenAt }) => ({
      id,
      name,
      pairedAt,
      lastSeenAt,
    }));
  }

  /** A new single-use code for a device of this name. It replaces any code before it. */
  startPairing(name: string): { code: string; expiresAt: number } {
    const code = randomBytes(32).toString('base64url');
    const expiresAt = this.now() + PAIR_CODE_MS;
    this.pending = { hash: sha256(code), name, expiresAt };
    return { code, expiresAt };
  }

  /** Spends a code: the new device and its token, or null if the code isn't live. */
  redeem(code: string): { device: Device; token: string } | null {
    const pending = this.pending;
    if (!pending || this.now() >= pending.expiresAt) return null;
    if (!timingSafeEqual(sha256(code), pending.hash)) return null;
    this.pending = null;
    const token = randomBytes(32).toString('base64url');
    const stored: StoredDevice = {
      id: randomBytes(8).toString('hex'),
      name: pending.name,
      pairedAt: new Date(this.now()).toISOString(),
      lastSeenAt: null,
      hash: sha256(token).toString('hex'),
    };
    this.devices = [...this.devices, stored];
    this.save();
    return { device: this.list().at(-1)!, token };
  }

  /** Whether this token is a paired device's. Unlike `authenticate`, it notes nothing. */
  recognises(token: string | undefined): boolean {
    return this.find(token) !== undefined;
  }

  /** The device this token belongs to, or null. Notes when it was last seen. */
  authenticate(token: string | undefined): Device | null {
    const found = this.find(token);
    if (!found) return null;
    const now = this.now();
    found.lastSeenAt = new Date(now).toISOString();
    if (now - (this.savedLastSeen.get(found.id) ?? 0) >= SAVE_LAST_SEEN_MS) {
      this.savedLastSeen.set(found.id, now);
      this.save();
    }
    return found;
  }

  private find(token: string | undefined): StoredDevice | undefined {
    if (!token) return undefined;
    const given = sha256(token);
    return this.devices.find((d) => timingSafeEqual(given, Buffer.from(d.hash, 'hex')));
  }

  /** Notes a connection this device is using, until it closes. */
  track(id: string, connection: Connection): void {
    let open = this.connections.get(id);
    if (!open) this.connections.set(id, (open = new Set()));
    if (open.has(connection)) return;
    open.add(connection);
    connection.once('close', () => open.delete(connection));
  }

  /**
   * Whether there was such a device. It's locked out at once: its next request is refused, and
   * whatever it has open is cut, because a live event stream passed the gate when it started and
   * would otherwise go on delivering to a phone that's been revoked.
   */
  revoke(id: string): boolean {
    const kept = this.devices.filter((d) => d.id !== id);
    if (kept.length === this.devices.length) return false;
    this.devices = kept;
    this.save();
    for (const connection of this.connections.get(id) ?? []) connection.destroy();
    this.connections.delete(id);
    return true;
  }

  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.devices, null, 2) + '\n', { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}

/** A missing or unreadable file is no devices: that fails closed, and pairing again mends it. */
function load(path: string): StoredDevice[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
      console.log(`devices: can't read ${path}: ${(err as Error).message}`);
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) throw new Error('not a list');
    return parsed.filter(
      (d): d is StoredDevice =>
        typeof d?.id === 'string' &&
        typeof d?.name === 'string' &&
        typeof d?.pairedAt === 'string' &&
        typeof d?.hash === 'string' &&
        /^[0-9a-f]{64}$/.test(d.hash),
    );
  } catch (err) {
    console.log(`devices: ignoring ${path}: ${(err as Error).message}`);
    return [];
  }
}
