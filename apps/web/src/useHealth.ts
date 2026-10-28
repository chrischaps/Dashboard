import { useEffect, useState } from 'react';
import type { Health } from '@signal/shared';

/** Polls signald's /api/health; null until the first answer or while the daemon is down. */
export function useHealth(intervalMs = 2000): Health | null {
  const [health, setHealth] = useState<Health | null>(null);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const res = await fetch('/api/health');
        const body = res.ok ? ((await res.json()) as Health) : null;
        if (alive) setHealth(body);
      } catch {
        if (alive) setHealth(null);
      }
    };
    void poll();
    const id = setInterval(poll, intervalMs);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [intervalMs]);

  return health;
}
