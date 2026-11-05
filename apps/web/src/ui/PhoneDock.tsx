import { useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { openCommandBar } from '../command/CommandBar';
import { fieldCounts } from '../routes/field/counts';
import { ISSUE_PARAM, PR_PARAM } from '../routes/project/route';
import { useSignal } from '../store/signal';
import { PHONE_WIDTH, useMedia } from './useMedia';

/** Long enough for a project to shrink back into the Field. */
const SETTLE_TRIES = 40;
const SETTLE_MS = 50;

/**
 * #249: the phone's thumb bar. Everything Signal puts at the top of the screen, or under a key,
 * has its way here: what's waiting, what's running, the command bar, and out of whatever is open.
 * Drawn only below 760 px, so at desktop widths it isn't in the page at all.
 */
export function PhoneDock() {
  const phone = useMedia(PHONE_WIDTH);
  return phone ? <Dock /> : null;
}

function Dock() {
  const state = useSignal((s) => s.state);
  const counts = useMemo(() => fieldCounts(state), [state]);
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  const focused = params.has(ISSUE_PARAM) || params.has(PR_PARAM);
  const onField = pathname === '/';

  /** Back to the Field, then to one of its sections once any open project has gone. */
  const show = (section: string | null) => {
    if (!onField) void navigate('/');
    const settle = (tries: number) => {
      if (document.querySelector('.pf') && tries > 0) {
        setTimeout(() => settle(tries - 1), SETTLE_MS);
        return;
      }
      const el = section && document.querySelector(`[data-side="${section}"]`);
      if (el) el.scrollIntoView({ block: 'start' });
      else window.scrollTo({ top: 0 });
    };
    settle(SETTLE_TRIES);
  };

  return (
    <nav className="phone-dock" aria-label="Signal">
      {focused ? (
        <button
          type="button"
          className="phone-dock-tab"
          onClick={() => void navigate(pathname, { replace: true })}
        >
          <span className="phone-dock-glyph" aria-hidden="true">
            ←
          </span>
          Close
        </button>
      ) : (
        <button
          type="button"
          className="phone-dock-tab"
          aria-current={onField ? 'page' : undefined}
          onClick={() => show(null)}
        >
          <span className="phone-dock-glyph" aria-hidden="true">
            ▦
          </span>
          Field
        </button>
      )}
      <button
        type="button"
        className="phone-dock-tab"
        data-tone={counts.needs > 0 ? 'attention' : undefined}
        onClick={() => show('needs-you')}
      >
        <span className="phone-dock-glyph" aria-hidden="true">
          ◆
        </span>
        <span className="phone-dock-count">{counts.needs}</span> Needs you
      </button>
      <button
        type="button"
        className="phone-dock-tab"
        data-tone={counts.working > 0 ? 'live' : undefined}
        onClick={() => show('working')}
      >
        <span className="phone-dock-glyph" aria-hidden="true">
          ●
        </span>
        <span className="phone-dock-count">{counts.working}</span> Working
      </button>
      <button type="button" className="phone-dock-tab" onClick={openCommandBar}>
        <span className="phone-dock-glyph" aria-hidden="true">
          ⌕
        </span>
        Go
      </button>
    </nav>
  );
}
