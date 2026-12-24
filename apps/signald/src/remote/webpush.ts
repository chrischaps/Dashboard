import {
  ECDH,
  createCipheriv,
  createECDH,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  type JsonWebKey,
} from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// Web Push (#250) with node:crypto and fetch, so Signal adds no dependency for it: RFC 8291's
// message encryption, RFC 8188's aes128gcm content coding, and RFC 8292's VAPID. The test checks
// the encryption against RFC 8291's own worked example.

export interface PushTarget {
  endpoint: string;
  /** The browser's P-256 public key, base64url. */
  p256dh: string;
  /** The browser's 16-byte auth secret, base64url. */
  auth: string;
}

const b64 = (data: Buffer | Uint8Array) => Buffer.from(data).toString('base64url');
const unb64 = (text: string) => Buffer.from(text, 'base64url');
const hkdf = (ikm: Buffer, salt: Buffer, info: Buffer, length: number) =>
  Buffer.from(hkdfSync('sha256', ikm, salt, info, length));

/**
 * Whether `encryptPayload` can seal for this key: a point on P-256, written the one way browsers
 * write it. The right shape isn't enough, because node:crypto throws on a point off the curve.
 */
export function isPushKey(p256dh: string): boolean {
  // convertKey takes an empty key for a good one.
  if (p256dh === '') return false;
  try {
    return (
      ECDH.convertKey(p256dh, 'prime256v1', 'base64url', 'base64url', 'uncompressed') === p256dh
    );
  } catch {
    return false;
  }
}

/** The record size the header declares. A padded alert always fits in the one record. */
const RECORD_SIZE = 4096;

/** The sender's half of the exchange, and the salt. Random in use; fixed by the RFC's example. */
export interface Ephemeral {
  privateKey?: Buffer;
  salt?: Buffer;
}

/**
 * Encrypts `payload` so only that browser can read it. `padTo` pads the plaintext to a fixed
 * size, so a message's length can't tell the push service anything about what it says.
 */
export function encryptPayload(
  payload: Buffer,
  target: Pick<PushTarget, 'p256dh' | 'auth'>,
  options: Ephemeral & { padTo?: number } = {},
): Buffer {
  const browserKey = unb64(target.p256dh);
  const ecdh = createECDH('prime256v1');
  if (options.privateKey) ecdh.setPrivateKey(options.privateKey);
  else ecdh.generateKeys();
  const ourKey = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(browserKey);
  const salt = options.salt ?? randomBytes(16);

  const ikm = hkdf(
    shared,
    unb64(target.auth),
    Buffer.concat([Buffer.from('WebPush: info\0'), browserKey, ourKey]),
    32,
  );
  const key = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);

  // One record: the text, a 0x02 that says it's the last, then zeros up to the padded size.
  const padding = Buffer.alloc(Math.max(0, (options.padTo ?? 0) - payload.length));
  const plain = Buffer.concat([payload, Buffer.from([2]), padding]);
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  const sealed = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(ourKey.length, 20);
  return Buffer.concat([header, ourKey, sealed]);
}

/** This machine's VAPID key pair: how a push service knows the sender is the one who subscribed. */
export class VapidKeys {
  private jwk: JsonWebKey | null = null;

  constructor(private readonly path: string) {}

  /** The public key in the form a browser subscribes with: an uncompressed P-256 point. */
  publicKey(): string {
    const { x, y } = this.load();
    return b64(Buffer.concat([Buffer.from([4]), unb64(x!), unb64(y!)]));
  }

  /** An `Authorization` value for this endpoint's origin, good for `ttlS` seconds. */
  authorization(endpoint: string, nowMs: number, ttlS = 12 * 60 * 60): string {
    const jwk = this.load();
    const body = b64(
      Buffer.from(
        JSON.stringify({
          aud: new URL(endpoint).origin,
          exp: Math.floor(nowMs / 1000) + ttlS,
          // RFC 8292 asks for a contact. This one names nobody and no machine.
          sub: 'https://signal.invalid/',
        }),
      ),
    );
    const head = b64(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
    const signature = sign('sha256', Buffer.from(`${head}.${body}`), {
      key: createPrivateKey({ key: jwk, format: 'jwk' }),
      dsaEncoding: 'ieee-p1363',
    });
    return `vapid t=${head}.${body}.${b64(signature)}, k=${this.publicKey()}`;
  }

  /** Reads the pair, making it on first use. A subscription lasts as long as the key does. */
  private load(): JsonWebKey {
    if (this.jwk) return this.jwk;
    try {
      const read = JSON.parse(readFileSync(this.path, 'utf8')) as JsonWebKey;
      // Throws on anything that isn't a whole P-256 private key.
      createPublicKey({ key: read, format: 'jwk' });
      if (read.crv !== 'P-256' || !read.d) throw new Error('not a P-256 private key');
      this.jwk = read;
      return read;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
        console.log(`alerts: making a new key, can't use ${this.path}: ${(err as Error).message}`);
    }
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const made = privateKey.export({ format: 'jwk' });
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(made) + '\n', { mode: 0o600 });
    renameSync(tmp, this.path);
    this.jwk = made;
    return made;
  }
}

/** What's needed of `fetch`. Tests pass a recorder. */
export type PushFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface PushOptions {
  /** How long the push service may hold it for a phone that's off, in seconds. */
  ttlS: number;
  /** `high` wakes a phone in Doze; `normal` can wait for its next window. */
  urgency: 'high' | 'normal';
  /** A newer message on the same topic replaces one the phone hasn't collected. */
  topic?: string;
}

/** One encrypted POST to the push service. No redirects: only the endpoint itself gets this. */
export async function sendPush(
  target: PushTarget,
  body: Buffer,
  vapid: VapidKeys,
  options: PushOptions & { fetch: PushFetch; now: number },
): Promise<Response> {
  return options.fetch(target.endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: String(options.ttlS),
      urgency: options.urgency,
      authorization: vapid.authorization(target.endpoint, options.now),
      ...(options.topic ? { topic: options.topic } : {}),
    },
    body: new Uint8Array(body),
    signal: AbortSignal.timeout(15_000),
  });
}

/**
 * The push services browsers really use. signald only ever POSTs to these, so a paired phone
 * can't aim it at something on this machine or this network, and DESIGN.md can name who's told.
 */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^[a-z0-9-]+\.google\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
];

export function isPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.port === '' &&
    url.username === '' &&
    PUSH_HOSTS.some((host) => host.test(url.hostname))
  );
}
