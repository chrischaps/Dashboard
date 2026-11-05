import { useEffect, useState } from 'react';

/** Whether a media query matches now, kept current. */
export function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    mq.addEventListener('change', on);
    on();
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}

/** The width below which Signal is a stacked, touch-sized page (§3). */
export const PHONE_WIDTH = '(max-width: 760px)';
