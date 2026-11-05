// Moving between machines on a phone (#248). The phone's browser asks each machine how it stands,
// with the device token it holds for that machine, so no Signal needs another's credentials.

/** A machine to switch to. A name and nothing else: never a token. */
export interface Peer {
  label: string;
  /** Its tailnet name, `legion.example.ts.net`. */
  host: string;
}

/** `GET /api/machine`: which Signal this is, and the other machines. */
export const MACHINE_PATH = '/api/machine';
export interface Machine {
  label: string;
  peers: Peer[];
}

/** The numbers another machine's switcher shows: the Field bar's, counted the same way. */
export interface PeerCounts {
  working: number;
  /** What the Field bar calls needs: decisions, stalled epic runs and PRs ready for review. */
  waiting: number;
}

/** On the remote listener, the one path another machine's page may read. */
export const PEER_PATH = '/peer';
/** The numbers come only with this machine's own device token. */
export type PeerAnswer =
  { label: string; paired: false } | ({ label: string; paired: true } & PeerCounts);
