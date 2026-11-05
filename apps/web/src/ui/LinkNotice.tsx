import { useEffect, useState } from 'react';
import { useSignal } from '../store/signal';
import { isRemote, machineName } from './remote';

/** A blip isn't news: the line has to stay down this long before anything is said. */
const GRACE_MS = 4_000;

/**
 * #249: on a paired phone, the page stays up when its machine goes away, showing what it last
 * heard as if it were current. This says which machine can't be reached and how old the page is.
 * Never on the machine itself, where the Field's own `live` mark is enough.
 */
export function LinkNotice({ remote = isRemote() }: { remote?: boolean }) {
  const link = useSignal((s) => s.link);
  // How long the line has been down, and so how old the page is. Null while it's up or in grace.
  const [down, setDown] = useState<{ since: number; now: number } | null>(null);

  useEffect(() => {
    if (!remote || link === 'live') return;
    const since = Date.now();
    const show = () => setDown({ since, now: Date.now() });
    const grace = setTimeout(show, GRACE_MS);
    const tick = setInterval(show, 30_000);
    return () => {
      clearTimeout(grace);
      clearInterval(tick);
      setDown(null);
    };
  }, [remote, link]);

  if (!remote || !down || link === 'live') return null;
  return (
    <div className="link-notice" role="status">
      <p className="link-notice-text">
        <b>Can't reach {machineName()}.</b> It may be asleep, or Tailscale may be off on this phone.{' '}
        <span className="link-notice-age">This page is from {ago(down.now - down.since)}.</span>
      </p>
      <button type="button" className="link-notice-retry" onClick={() => window.location.reload()}>
        Try again
      </button>
    </div>
  );
}

function ago(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'moments ago';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
}
