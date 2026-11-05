import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import {
  ALERT_KINDS,
  ALERTS_PAGE_PATH,
  alertItems,
  type AlertItem,
  type AlertKind,
  type AlertsStatus,
} from '@signal/shared';
import { onLoopback } from '../../actions/devices/devices';
import { useSignal } from '../../store/signal';
import { Pane } from '../../ui/Pane';
import { prFocusPath } from '../project/pr/open';
import { projectPath } from '../project/route';
import {
  pushProblem,
  readAlerts,
  reconcile,
  sendTestAlert,
  setAlertKinds,
  turnOff,
  turnOn,
} from './push';
import './Alerts.css';

// What's waiting, and this phone's alerts (#250). A push says only how many and which machine, so
// this is where a tap lands: one item goes straight to it, several are listed here.

const KIND_LABEL: Record<AlertKind, { title: string; one: string; hint: string }> = {
  waiting: {
    title: 'Sessions waiting',
    one: 'Waiting on you',
    hint: 'An agent has stopped to ask you something',
  },
  review: {
    title: 'PRs ready',
    one: 'Ready for review',
    hint: 'Green, mergeable, and waiting for your review',
  },
  failed: {
    title: 'Runs failed',
    one: 'Failed',
    hint: 'CI on the default branch, or an agent Signal ran',
  },
  stalled: {
    title: 'Epics stalled',
    one: 'Stalled',
    hint: 'A failure is holding the rest of an epic run',
  },
};

/** Where an item opens. Null if there's nowhere in Signal for it, as with a session outside a repo. */
export function alertPath(item: AlertItem): string | null {
  if (!item.projectId) return null;
  switch (item.kind) {
    case 'waiting':
      return projectPath(item.projectId, 'sessions');
    case 'review':
      return item.n !== null ? prFocusPath(item.projectId, item.n) : projectPath(item.projectId);
    case 'failed':
      return item.n !== null
        ? projectPath(item.projectId, 'issues', { issue: item.n })
        : projectPath(item.projectId, 'ci');
    case 'stalled':
      return item.n !== null
        ? projectPath(item.projectId, 'issues', { issue: item.n })
        : projectPath(item.projectId);
  }
}

/**
 * Where a tap on an alert goes: straight to the thing when it was about one thing still waiting,
 * however many older things wait beside it. Null stays on this page, which lists them.
 */
export function landingPath(items: readonly AlertItem[], lastAlert: readonly string[]) {
  const counted = items.filter((i) => lastAlert.includes(i.key));
  const only = counted.length === 1 ? counted[0] : undefined;
  return only ? alertPath(only) : null;
}

export function Alerts() {
  const state = useSignal((s) => s.state);
  const painted = useSignal((s) => s.paintedAt !== null);
  const items = useMemo(() => alertItems(state), [state]);
  const [status, setStatus] = useState<AlertsStatus | null>(null);
  // What the last alert was about comes first, ahead of what's been waiting for days.
  const counted = useMemo(() => new Set(status?.lastAlert), [status]);
  const listed = useMemo(
    () => [...items].sort((a, b) => Number(counted.has(b.key)) - Number(counted.has(a.key))),
    [items, counted],
  );
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const fromAlert = params.get('from') === 'alert';

  // A tap on an alert about one thing opens that thing, not the page, even with older things still
  // waiting beside it. Wait for the first snapshot, and for what signald says the alert counted.
  useEffect(() => {
    if (!fromAlert || !painted || !status) return;
    navigate(landingPath(items, status.lastAlert) ?? ALERTS_PAGE_PATH, { replace: true });
  }, [fromAlert, painted, status, items, navigate]);

  return (
    <section className="alerts">
      <AlertSettings status={status} onStatus={setStatus} />
      <Pane title="waiting now" meta={items.length === 0 ? 'nothing' : `${items.length}`}>
        {items.length === 0 ? (
          <p className="alerts-note">Nothing here needs you right now.</p>
        ) : (
          <ul className="alerts-list">
            {listed.map((item) => (
              <AlertRow key={item.key} item={item} latest={counted.has(item.key)} />
            ))}
          </ul>
        )}
      </Pane>
    </section>
  );
}

function AlertRow({ item, latest }: { item: AlertItem; latest: boolean }) {
  const path = alertPath(item);
  const body = (
    <>
      <span className="alerts-kind" data-kind={item.kind}>
        {KIND_LABEL[item.kind].one}
        {latest && ' · last alert'}
      </span>
      <span className="alerts-title">{item.title}</span>
      {item.projectName && <span className="alerts-where">{item.projectName}</span>}
    </>
  );
  return (
    <li>
      {path ? (
        <Link className="alerts-row" to={path}>
          {body}
        </Link>
      ) : (
        <div className="alerts-row">{body}</div>
      )}
    </li>
  );
}

function AlertSettings({
  status,
  onStatus,
}: {
  status: AlertsStatus | null;
  onStatus(next: AlertsStatus): void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const problem = onLoopback() ? null : pushProblem();

  useEffect(() => {
    let live = true;
    readAlerts()
      .then((read) => (problem || !read.onDevice ? read : reconcile(read)))
      .then(
        (read) => {
          if (live) onStatus(read);
        },
        (e: Error) => {
          if (live) setError(e.message);
        },
      );
    return () => {
      live = false;
    };
    // Once per visit: this is reading, not watching.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const act = async (job: () => Promise<AlertsStatus | void>, done?: string) => {
    setBusy(true);
    setError(null);
    setSaid(null);
    try {
      const next = await job();
      if (next) onStatus(next);
      if (done) setSaid(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (onLoopback() || (status && !status.onDevice)) {
    return (
      <Pane title="alerts" meta="on the phone">
        <p className="alerts-note">
          Alerts belong to a phone. Open Signal on a paired phone, and turn them on from this page
          there.
        </p>
      </Pane>
    );
  }

  const machine = window.location.hostname.split('.')[0];
  return (
    <Pane
      title="alerts"
      meta={machine}
      className="alerts-settings"
      footer={
        <span className="label">
          A push carries a count, sealed so only this phone can read it. Google carries it, and sees
          when, not what.
        </span>
      }
    >
      {error && (
        <p className="alerts-error" role="alert">
          {error}
        </p>
      )}
      {said && (
        <p className="alerts-note" role="status">
          {said}
        </p>
      )}
      {problem ? (
        <p className="alerts-note">{problem}</p>
      ) : status === null ? (
        !error && <p className="alerts-note">Reading…</p>
      ) : status.subscribed ? (
        <>
          <ul className="alerts-kinds">
            {ALERT_KINDS.map((kind) => (
              <li key={kind}>
                <label className="alerts-toggle">
                  <input
                    type="checkbox"
                    checked={status.kinds.includes(kind)}
                    disabled={busy}
                    onChange={(e) => {
                      const next = e.target.checked
                        ? [...status.kinds, kind]
                        : status.kinds.filter((k) => k !== kind);
                      void act(() => setAlertKinds(next));
                    }}
                  />
                  <span>
                    <strong>{KIND_LABEL[kind].title}</strong>
                    <small>{KIND_LABEL[kind].hint}</small>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <Delivery status={status} />
          <div className="alerts-actions">
            <button
              type="button"
              className="alerts-button"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await sendTestAlert();
                }, `Sent. It should arrive in a few seconds, saying ${machine}.`)
              }
            >
              Send a test
            </button>
            <button
              type="button"
              className="alerts-button alerts-quiet"
              disabled={busy}
              onClick={() => void act(turnOff)}
            >
              Turn off
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="alerts-note">
            Hear from {machine} when something needs you, with Signal closed. Quiet to begin with:
            only sessions waiting on you, and you can add the rest after.
          </p>
          <div className="alerts-actions">
            <button
              type="button"
              className="alerts-button"
              disabled={busy || !status.publicKey}
              onClick={() => void act(() => turnOn(status.publicKey!))}
            >
              {busy ? 'Turning on, this can take a minute…' : 'Turn on alerts'}
            </button>
          </div>
        </>
      )}
    </Pane>
  );
}

function Delivery({ status }: { status: AlertsStatus }) {
  if (status.lastError) return <p className="alerts-error">{status.lastError}</p>;
  if (!status.lastSentAt) return <p className="alerts-note">Nothing sent yet.</p>;
  return (
    <p className="alerts-note">
      Last alert{' '}
      {new Date(status.lastSentAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.
    </p>
  );
}
