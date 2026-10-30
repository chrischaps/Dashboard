import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  STATUSLINE_PATH,
  STATUSLINE_UNWIRE_PATH,
  STATUSLINE_WIRE_PATH,
  type StatusLineResult,
  type StatusLineStatus,
} from '@signal/shared';
import { signalFetch } from '../../token';

/**
 * The empty usage meter (#158): no reading yet, and the fix right there. One click puts the
 * usage hook in Claude Code's status line (signald backs the settings up and wraps any line
 * there whole), and the meter says it's wired until the first reading lands. Where signald
 * won't write the file, it says why and offers the line to paste.
 */
export function UsageSetup() {
  const [status, setStatus] = useState<StatusLineStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    signalFetch(STATUSLINE_PATH)
      .then((r) => (r.ok ? (r.json() as Promise<StatusLineStatus>) : null))
      .then((s) => live && setStatus(s))
      .catch(() => live && setStatus(null));
    return () => {
      live = false;
    };
  }, []);

  const act = async (path: string) => {
    setBusy(true);
    setSaid(null);
    try {
      const res = await signalFetch(path, { method: 'POST' });
      const body = (await res.json().catch(() => ({}))) as Partial<StatusLineResult> & {
        error?: string;
      };
      if (body.status) setStatus(body.status);
      if (!res.ok) throw new Error(body.error ?? `signald said ${res.status}`);
      setSaid(body.backup ? `${body.said} · backup at ${body.backup}` : (body.said ?? null));
    } catch (e) {
      setSaid(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <UsageSetupView
      status={status}
      busy={busy}
      said={said}
      onWire={() => void act(STATUSLINE_WIRE_PATH)}
      onUnwire={() => void act(STATUSLINE_UNWIRE_PATH)}
    />
  );
}

/** What the empty meter shows for a status, with no fetching: the tests render this. */
export function UsageSetupView({
  status,
  busy,
  said,
  onWire,
  onUnwire,
}: {
  status: StatusLineStatus | null;
  busy: boolean;
  said: string | null;
  onWire: () => void;
  onUnwire: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(open, root, setOpen);
  const wired = status?.state === 'wired' || status?.state === 'by-hand';
  const more = status && (status.state === 'refused' || status.overrides.length > 0);

  return (
    <div className="usage" data-state="none" role="status" ref={root}>
      <span className="usage-label">usage</span>
      {wired ? (
        <span className="usage-note">
          <span className="usage-wired">wired</span> · a reading lands after the next reply
          <code className="usage-hook" title={`the status line calls ${status.hook}`}>
            {status.hook}
          </code>
        </span>
      ) : (
        <span className="usage-note">
          no reading yet
          {status?.state === 'refused' && ' · Signal can’t wire it here'}
        </span>
      )}
      {status?.state === 'unwired' && (
        <button
          type="button"
          className="usage-act"
          data-primary="true"
          disabled={busy}
          onClick={onWire}
          title={
            `Adds ${status.hook} to Claude Code's status line in ${status.settingsPath}` +
            (status.wraps
              ? ', wrapping yours so it runs and prints as before.'
              : '. You have no status line, so it prints nothing.') +
            ' The file is backed up first, and undo puts it back.'
          }
        >
          {busy ? 'wiring…' : 'wire the status line'}
        </button>
      )}
      {status?.canUnwire && (
        <button type="button" className="usage-act" disabled={busy} onClick={onUnwire}>
          {busy ? 'undoing…' : 'undo'}
        </button>
      )}
      {more && (
        <button
          type="button"
          className="usage-act"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {status.state === 'refused' ? 'why' : `not read in ${status.overrides.length}`}
        </button>
      )}
      {said && <span className="usage-said">{said}</span>}
      {open && status && <UsageSetupMore status={status} />}
    </div>
  );
}

/** Why Signal won't write the file, the line to paste, and where the hook won't run. */
function UsageSetupMore({ status }: { status: StatusLineStatus }) {
  return (
    <div className="usage-week usage-more" role="dialog" aria-label="Setting up the usage hook">
      {status.why && <p>{status.why}</p>}
      {status.paste && (
        <>
          <p className="usage-label">put this in {status.settingsPath}</p>
          <CopyLine line={status.paste} />
        </>
      )}
      {status.overrides.length > 0 && (
        <>
          <p className="usage-label">
            these set their own status line, so the hook won’t run there
          </p>
          <ul>
            {status.overrides.map((o) => (
              <li key={o.file}>
                {o.where} · <code>{o.file}</code>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function CopyLine({ line }: { line: string }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(line);
      setCopied('yes');
    } catch {
      setCopied('no');
    }
  };
  return (
    <span className="usage-paste">
      <code>{line}</code>
      <button type="button" className="usage-act" onClick={() => void copy()}>
        {copied === 'yes' ? 'copied ✓' : copied === 'no' ? 'select it to copy' : 'copy'}
      </button>
    </span>
  );
}

/** Escape or a click outside closes it, as the week's chart does. */
function useDismiss(
  open: boolean,
  root: RefObject<HTMLElement | null>,
  setOpen: (open: boolean) => void,
) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [open, root, setOpen]);
}
