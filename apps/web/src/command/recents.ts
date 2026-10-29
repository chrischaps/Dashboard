/**
 * The commands this browser ran last (#25), newest first. A convenience, nothing more: storage
 * can be missing, full or blocked (a private window), and then the bar simply has no recents.
 */
export interface Recent {
  id: string;
  label: string;
  /** Epoch ms. */
  at: number;
}

export const RECENTS_KEY = 'signal.command.recent';
export const RECENTS_MAX = 8;

type Store = Pick<Storage, 'getItem' | 'setItem'>;

const storage = (): Store | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

export function loadRecents(store: Store | null = storage()): Recent[] {
  try {
    const raw = store?.getItem(RECENTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (r): r is Recent =>
          typeof r === 'object' &&
          r !== null &&
          typeof (r as Recent).id === 'string' &&
          typeof (r as Recent).label === 'string' &&
          typeof (r as Recent).at === 'number',
      )
      .slice(0, RECENTS_MAX);
  } catch {
    return [];
  }
}

/** Puts `entry` first (once), keeps the newest few, and returns what's now stored. */
export function remember(
  entry: Omit<Recent, 'at'>,
  now = Date.now(),
  store: Store | null = storage(),
): Recent[] {
  const next = [
    { ...entry, at: now },
    ...loadRecents(store).filter((r) => r.id !== entry.id),
  ].slice(0, RECENTS_MAX);
  try {
    store?.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    // Full or blocked: this run just isn't remembered.
  }
  return next;
}
