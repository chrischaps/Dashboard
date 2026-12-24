import type { Link } from '../store/signal';
import { getToken } from '../token';
import { isRemote } from './remote';

/**
 * What an empty screen says while nothing has come from signald. The page keeps its key in memory
 * only (token.ts), so a reload or a bookmark of the bare address is refused for good, which looks
 * the same as a daemon that's down. That page says how to get in instead of waiting.
 */
export function waitingWords(link: Link, remote = isRemote()): string {
  return link === 'offline' && !remote && getToken() === null
    ? 'this page has no key · open the address signald printed when it started, after “Open Signal”'
    : 'waiting for signald…';
}
