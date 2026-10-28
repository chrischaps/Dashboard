import { SIGNAL_PORT } from '@signal/shared';
import { Pane } from '../ui/Pane';
import { useHealth } from '../useHealth';
import { Pulse } from './Pulse';

/** The landing page. For now it only proves the line from browser to daemon is live. */
export function Field() {
  const health = useHealth();

  return (
    <section className="field">
      <div className="floor" aria-hidden="true" />
      <Pane className="carrier" title="signald">
        <p className={health ? 'status live' : 'status'}>
          <span className="dot" aria-hidden="true" />
          {health
            ? `${health.mode} · up ${Math.round(health.uptimeMs / 1000)}s`
            : 'waiting for signald…'}
        </p>
        <h1>The line is open.</h1>
        <p className="lede">
          Served through the daemon on 127.0.0.1:{SIGNAL_PORT}. The Field arrives with M1.
        </p>
        <Pulse />
      </Pane>
    </section>
  );
}
