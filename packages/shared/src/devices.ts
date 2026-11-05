// Paired devices (#247): a phone reaching this machine's Signal over the tailnet.

/** The routes behind the Devices panel. Loopback only: a device can't manage devices. */
export const DEVICES_PATH = '/api/devices';
export const DEVICES_PAIR_PATH = '/api/devices/pair';
export const devicesRevokePath = (id: string): string =>
  `/api/devices/${encodeURIComponent(id)}/revoke`;

/** The page on the remote listener where a pairing code is spent. */
export const PAIR_PAGE_PATH = '/pair';
/** A pairing code lasts this long, and only the newest one works. */
export const PAIR_CODE_MS = 5 * 60_000;

/** One paired device. Its token is never here: signald keeps only the hash. */
export interface Device {
  id: string;
  name: string;
  /** ISO times. */
  pairedAt: string;
  lastSeenAt: string | null;
}

/** `GET /api/devices`. */
export interface DevicesStatus {
  /** This machine's tailnet names, from `remoteHosts` in config.local.json. Empty: it's off. */
  hosts: string[];
  /** The loopback port `tailscale serve` should point at. */
  remotePort: number;
  devices: Device[];
}

/** `POST /api/devices/pair`. */
export interface PairBody {
  name: string;
}

/** The answer to a pairing request: the URL to draw as a QR code, with its code inside. */
export interface PairAnswer {
  url: string;
  expiresAt: string;
}
