import { useEffect, useState } from 'react';
import { MACHINE_PATH, type Machine, type Peer } from '@signal/shared';
import { onLoopback } from '../actions/devices/devices';
import { signalFetch } from '../token';
import { registerOfflinePage } from '../ui/remote';
import { PROBE_EVERY_MS, probePeer, standingText, type PeerStanding } from './machine';
import './machine.css';

const RETRY_MS = 10_000;

/** Which Signal this is, once signald says. A daemon that's away is tried again. */
function useMachine(): Machine | null {
  const [machine, setMachine] = useState<Machine | null>(null);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const res = await signalFetch(MACHINE_PATH).catch(() => null);
      const body = res?.ok ? ((await res.json()) as Machine) : null;
      if (!alive) return;
      if (body) setMachine(body);
      else timer = setTimeout(ask, RETRY_MS);
    };
    void ask();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);
  return machine;
}

/** Keeps asking how a machine stands while this page is on screen, and at once on coming back. */
function useStanding(host: string): PeerStanding {
  const [standing, setStanding] = useState<PeerStanding>({ state: 'checking' });
  useEffect(() => {
    let alive = true;
    let asking = false;
    const ask = async () => {
      if (asking || document.visibilityState === 'hidden') return;
      asking = true;
      const next = await probePeer(host);
      asking = false;
      if (alive) setStanding(next);
    };
    void ask();
    const timer = setInterval(ask, PROBE_EVERY_MS);
    document.addEventListener('visibilitychange', ask);
    window.addEventListener('online', ask);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', ask);
      window.removeEventListener('online', ask);
    };
  }, [host]);
  return standing;
}

function PeerLink({ peer }: { peer: Peer }) {
  return <PeerChip peer={peer} standing={useStanding(peer.host)} />;
}

/**
 * One machine, one tap: a plain link, so a switch is a page load carrying that machine's own
 * cookie, and needs no sign-in once paired. Asleep isn't a link, since nothing would answer it. On
 * this machine's own browser, a new tab: the phone has only the one window it's looking at.
 */
export function PeerChip({
  peer,
  standing,
  newTab = onLoopback(),
}: {
  peer: Peer;
  standing: PeerStanding;
  newTab?: boolean;
}) {
  const words = (
    <>
      <span className="machine-dot" aria-hidden="true" />
      <span className="machine-name">{peer.label}</span>
      <span className="machine-standing">{standingText(standing)}</span>
    </>
  );
  if (standing.state === 'asleep')
    return (
      <span className="machine" data-state="asleep" title={`${peer.label} isn't answering`}>
        {words}
      </span>
    );
  return (
    <a
      className="machine"
      data-state={standing.state}
      href={`https://${peer.host}/`}
      {...(newTab ? { target: '_blank', rel: 'noopener' } : {})}
    >
      {words}
    </a>
  );
}

export function MachineMarker({ machine }: { machine: Machine }) {
  return (
    <span className="machine" data-state="here" aria-current="true">
      <span className="machine-dot" aria-hidden="true" />
      <span className="machine-name">{machine.label}</span>
    </span>
  );
}

/** Nothing to tell on a machine with no others, looked at from that machine itself. */
export function MachineBar() {
  const machine = useMachine();
  useEffect(() => {
    if (!machine) return;
    document.title = `Signal · ${machine.label}`;
    // #249: so what's said when this machine can't be reached uses the name shown here.
    registerOfflinePage(machine.label);
  }, [machine]);
  if (!machine || (machine.peers.length === 0 && onLoopback())) return null;
  return (
    <nav className="machines" aria-label="Machines">
      <MachineMarker machine={machine} />
      {machine.peers.map((peer) => (
        <PeerLink key={peer.host} peer={peer} />
      ))}
    </nav>
  );
}
