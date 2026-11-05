import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, MouseEvent } from 'react';
import {
  DEVICES_PAIR_PATH,
  DEVICES_PATH,
  devicesRevokePath,
  type Device,
  type DevicesStatus,
  type PairAnswer,
} from '@signal/shared';
import { signalFetch } from '../../token';
import { Pane } from '../../ui/Pane';
import { useDevicesPanel } from './devices';
import { qrPath } from './qr';
import './devices.css';

// The Devices panel (#247): a QR code that pairs one phone with this machine, and who's paired.
// Each machine has its own, because each machine has its own Signal and tokens.

const POLL_MS = 2_000;

export function DevicesSlot() {
  const open = useDevicesPanel((s) => s.open);
  return open ? <DevicesPanel /> : null;
}

async function readDevices(): Promise<DevicesStatus> {
  const res = await signalFetch(DEVICES_PATH);
  if (!res.ok) throw new Error(await res.text());
  return (await res.json()) as DevicesStatus;
}

function DevicesPanel() {
  const close = useCallback(() => useDevicesPanel.getState().setOpen(false), []);
  const [status, setStatus] = useState<DevicesStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pairing, setPairing] = useState<PairAnswer | null>(null);
  const [justPaired, setJustPaired] = useState<string | null>(null);
  const known = useRef<Set<string> | null>(null);

  const refresh = useCallback(
    () =>
      readDevices().then(
        (next) => {
          setStatus(next);
          const added = known.current && next.devices.find((d) => !known.current!.has(d.id));
          known.current = new Set(next.devices.map((d) => d.id));
          if (added) {
            setJustPaired(added.name);
            setPairing(null);
          }
        },
        (e: Error) => setError(`Couldn't read this machine's devices: ${e.message}`),
      ),
    [],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // While a code is showing, watch for the phone arriving, so the code clears itself.
  useEffect(() => {
    if (!pairing) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [pairing, refresh]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [close]);

  const pair = async (name: string) => {
    setError(null);
    setJustPaired(null);
    try {
      const res = await signalFetch(DEVICES_PAIR_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) throw new Error(((await res.json()) as { error: string }).error);
      setPairing((await res.json()) as PairAnswer);
    } catch (e) {
      setError(`Couldn't make a code: ${(e as Error).message}`);
    }
  };

  const revoke = async (device: Device) => {
    setError(null);
    try {
      const res = await signalFetch(devicesRevokePath(device.id), { method: 'POST' });
      if (!res.ok) throw new Error(((await res.json()) as { error: string }).error);
    } catch (e) {
      setError(`Couldn't revoke ${device.name}: ${(e as Error).message}`);
    }
    await refresh();
  };

  const backdrop = (e: MouseEvent) => {
    if (e.target === e.currentTarget) close();
  };

  return (
    <div className="devices" role="presentation" onMouseDown={backdrop}>
      <div className="devices-dialog" role="dialog" aria-modal="true" aria-label="Devices">
        <Pane
          title="Devices"
          meta={status?.hosts[0] ?? 'on this machine'}
          className="devices-pane"
          footer={
            <span className="label">
              <span className="key-hint">esc to close · </span>each machine pairs its own devices
              <button type="button" className="devices-close" onClick={close}>
                close
              </button>
            </span>
          }
        >
          {error && (
            <p className="devices-error" role="alert">
              {error}
            </p>
          )}
          {status === null ? (
            !error && <p className="devices-note">Reading…</p>
          ) : (
            <DevicesBody
              status={status}
              pairing={pairing}
              justPaired={justPaired}
              onPair={(name) => void pair(name)}
              onRevoke={(d) => void revoke(d)}
              onExpired={() => setPairing(null)}
            />
          )}
        </Pane>
      </div>
    </div>
  );
}

/** Everything under the title, as a function of what signald said. Exported for tests. */
export function DevicesBody({
  status,
  pairing,
  justPaired,
  onPair,
  onRevoke,
  onExpired,
}: {
  status: DevicesStatus;
  pairing: PairAnswer | null;
  justPaired: string | null;
  onPair(name: string): void;
  onRevoke(device: Device): void;
  onExpired(): void;
}) {
  if (status.hosts.length === 0) return <SetUp remotePort={status.remotePort} />;
  return (
    <>
      {justPaired && (
        <p className="devices-paired" role="status">
          {justPaired} is paired. Add it to your home screen from the browser menu.
        </p>
      )}
      {pairing ? (
        <PairCode pairing={pairing} onExpired={onExpired} />
      ) : (
        <PairForm onPair={onPair} remotePort={status.remotePort} />
      )}
      <DeviceList devices={status.devices} onRevoke={onRevoke} />
    </>
  );
}

function SetUp({ remotePort }: { remotePort: number }) {
  return (
    <div className="devices-setup">
      <p className="devices-note">Phone access is off on this machine. To turn it on:</p>
      <ol>
        <li>
          Add this machine's tailnet name to <code>~/.signal/config.local.json</code>:
          <pre>{`"remoteHosts": ["<this machine>.<tailnet>.ts.net"]`}</pre>
        </li>
        <li>Restart Signal.</li>
        <li>
          Point Tailscale at Signal's phone port, which only this tailnet can reach:
          <pre>{`tailscale serve --bg ${remotePort}`}</pre>
        </li>
      </ol>
      <p className="devices-note">
        Never use Funnel, and never point Serve at the main port: Signal refuses both.
      </p>
    </div>
  );
}

function PairForm({ onPair, remotePort }: { onPair(name: string): void; remotePort: number }) {
  const [name, setName] = useState('Phone');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) onPair(name.trim());
  };
  return (
    <form className="devices-form" onSubmit={submit}>
      <label className="label" htmlFor="devices-name">
        Name this device
      </label>
      <div className="devices-form-row">
        <input
          id="devices-name"
          value={name}
          maxLength={40}
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" disabled={!name.trim()}>
          Show a code
        </button>
      </div>
      <p className="devices-note">
        Needs <code>tailscale serve --bg {remotePort}</code> running on this machine, and Tailscale
        on the phone.
      </p>
    </form>
  );
}

function PairCode({ pairing, onExpired }: { pairing: PairAnswer; onExpired(): void }) {
  const qr = useMemo(() => qrPath(pairing.url), [pairing.url]);
  const left = useSecondsLeft(pairing.expiresAt);
  useEffect(() => {
    if (left <= 0) onExpired();
  }, [left, onExpired]);
  return (
    <div className="devices-code">
      {/* Dark on white whatever the theme, with the quiet zone a scanner needs. */}
      <svg
        className="devices-qr"
        viewBox={`-4 -4 ${qr.size + 8} ${qr.size + 8}`}
        role="img"
        aria-label="Pairing code"
        shapeRendering="crispEdges"
      >
        <rect x={-4} y={-4} width={qr.size + 8} height={qr.size + 8} fill="#fff" />
        <path d={qr.d} fill="#000" />
      </svg>
      <p className="devices-note">
        Scan it with the phone's camera. It works once, for another {formatLeft(left)}, and only
        with Tailscale on.
      </p>
    </div>
  );
}

function DeviceList({ devices, onRevoke }: { devices: Device[]; onRevoke(d: Device): void }) {
  if (devices.length === 0) return <p className="devices-note">No devices paired yet.</p>;
  return (
    <ul className="devices-list">
      {devices.map((d) => (
        <li key={d.id}>
          <span className="devices-name">{d.name}</span>
          <span className="devices-when label">
            {d.lastSeenAt
              ? `seen ${d.lastSeenAt.slice(0, 16).replace('T', ' ')} UTC`
              : 'not seen yet'}
          </span>
          <button type="button" onClick={() => onRevoke(d)} aria-label={`Revoke ${d.name}`}>
            revoke
          </button>
        </li>
      ))}
    </ul>
  );
}

function useSecondsLeft(until: string): number {
  const end = Date.parse(until);
  const [left, setLeft] = useState(() => Math.ceil((end - Date.now()) / 1000));
  useEffect(() => {
    const timer = setInterval(() => setLeft(Math.ceil((end - Date.now()) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [end]);
  return left;
}

export function formatLeft(seconds: number): string {
  const s = Math.max(0, seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
