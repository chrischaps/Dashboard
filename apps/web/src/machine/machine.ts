import { PEER_PATH, type PeerAnswer } from '@signal/shared';

// How another machine stands, as this phone sees it (#248). The browser asks the machine itself,
// and carries the device token it holds for that machine: one Signal never holds another's. It's
// also the truer question, because what matters is whether this phone can reach that machine.

/** Long enough for a tailnet that's just woken up; short enough to say "asleep" within seconds. */
export const PROBE_TIMEOUT_MS = 3_000;
/** How often an open page asks again. A hidden one doesn't ask at all. */
export const PROBE_EVERY_MS = 3_000;

export type PeerStanding =
  | { state: 'checking' }
  /** Signal answered and knows this phone. */
  | { state: 'paired'; working: number; waiting: number }
  /** Signal answered and doesn't. A tap lands on that machine's page, which says how to pair. */
  | { state: 'unpaired' }
  /**
   * The machine answered but its Signal didn't say anything this page may read: it's off, or too
   * old, or doesn't list this machine among its peers. A tap still goes there.
   */
  | { state: 'awake' }
  /** Nothing answered: asleep, off, or out of this phone's reach. */
  | { state: 'asleep' };

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Asks once, within the timeout. A readable answer says the most. Failing that, a blind request
 * still tells a machine that's awake from one that isn't: its answer can't be read, but it comes.
 */
export async function probePeer(
  host: string,
  fetcher: Fetcher = (url, init) => fetch(url, init),
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<PeerStanding> {
  const url = `https://${host}${PEER_PATH}`;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await fetcher(url, { credentials: 'include', cache: 'no-store', signal });
    const answer = res.ok ? ((await res.json()) as PeerAnswer) : null;
    if (!answer) return { state: 'awake' };
    return answer.paired
      ? { state: 'paired', working: answer.working, waiting: answer.waiting }
      : { state: 'unpaired' };
  } catch {
    if (signal.aborted) return { state: 'asleep' };
  }
  try {
    await fetcher(url, { mode: 'no-cors', credentials: 'omit', cache: 'no-store', signal });
    return { state: 'awake' };
  } catch {
    return { state: 'asleep' };
  }
}

/** The words beside a machine's name. */
export function standingText(standing: PeerStanding): string {
  switch (standing.state) {
    case 'checking':
      return 'checking';
    case 'unpaired':
      return 'not paired';
    case 'awake':
      return 'awake';
    case 'asleep':
      return 'asleep';
    case 'paired': {
      const parts = [
        ...(standing.working > 0 ? [`${standing.working} working`] : []),
        ...(standing.waiting > 0 ? [`${standing.waiting} waiting`] : []),
      ];
      return parts.length > 0 ? parts.join(' · ') : 'quiet';
    }
  }
}
