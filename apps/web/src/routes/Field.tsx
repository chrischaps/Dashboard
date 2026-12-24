import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { useSignal } from '../store/signal';
import { BuildNotice } from '../ui/BuildNotice';
import { DiskNotice } from '../ui/DiskNotice';
import { SourceBar } from '../ui/Freshness';
import { Chip } from '../ui/primitives';
import { PHONE_WIDTH, useMedia } from '../ui/useMedia';
import { layoutField, pinFor, type Pin, type Rect } from './field/layout';
import { fieldProjects, PANE_PX, type FieldProject } from './field/model';
import { loadPins, loadView, savePins, saveView, type FieldView } from './field/prefs';
import { ProjectPane } from './field/ProjectPane';
import { fieldCounts } from './field/counts';
import { FIELD_SIDE } from './field/seams';
import { HiddenList, HideTab } from './field/Hidden';
import { UsageMeter } from './field/UsageMeter';
import { GithubMeter } from './field/GithubMeter';
import { FirstRun } from '../actions/setup/SetupPanel';
import { waitingWords } from '../ui/waiting';
import { onLoopback } from '../actions/devices/devices';
import { isTyping } from '../keys/typing';
import './Field.css';

const GAP = 20;
const LEGEND = 40;
const NUDGE = 24;

/**
 * The landing page: the whole workshop at a glance (DESIGN.md §3, §4). Each project is a pane
 * sized by its open work and set back by the time since it was last touched. `L` swaps to a
 * ranked list; below 760 px the list is the only layout.
 */
export function Field() {
  const state = useSignal((s) => s.state);
  const link = useSignal((s) => s.link);
  const [now, setNow] = useState(() => Date.now());
  const projects = useMemo(() => fieldProjects(state, now), [state, now]);
  const narrow = useMedia(PHONE_WIDTH);
  const [view, setView] = useState<FieldView>(loadView);
  const [pins, setPins] = useState<Record<string, Pin>>(loadPins);
  const root = useRef<HTMLDivElement>(null);

  // Ages and depths drift with the clock, not only with events.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const toggle = useCallback(
    () =>
      setView((v) => {
        const next = v === 'list' ? 'field' : 'list';
        saveView(next);
        return next;
      }),
    [],
  );

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'l' && e.key !== 'L') return;
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      // Behind a pulled-forward project the Field is inert, and its keys are the shell's.
      if (root.current?.closest('[inert]')) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  const pin = (id: string, p: Pin | null) =>
    setPins((all) => {
      const next = { ...all };
      if (p) next[id] = p;
      else delete next[id];
      savePins(next);
      return next;
    });

  // The same selectors as the Needs you pane and the tray (#32), so they always agree.
  const counts = useMemo(() => fieldCounts(state), [state]);

  const list = narrow || view === 'list';
  // Nothing found yet, on the machine itself: the form that says where to look, and no alarms.
  const firstRun = link === 'live' && Object.keys(state.projects).length === 0 && onLoopback();

  return (
    <div className="field-view" ref={root}>
      <div className="field-bar">
        <span className="label">
          // workspace · {projects.length} projects · {counts.open} open · {counts.sessions}{' '}
          sessions
        </span>
        <BuildNotice where="field" />
        <DiskNotice now={now} />
        <span className="field-bar-gap" />
        {!firstRun && <UsageMeter now={now} />}
        {!firstRun && <GithubMeter now={now} />}
        <span className="field-stat" data-tone="live">
          ● {counts.working} working
        </span>
        <span className="field-stat" data-tone="signal">
          ◇ {counts.claims} {counts.claims === 1 ? 'claim' : 'claims'} held
        </span>
        <span className="field-stat" data-tone="attention">
          ◆ {counts.needs} need you
        </span>
        <span className="field-link" data-link={link} role="status">
          <span className="dot" aria-hidden="true" />
          {link}
        </span>
        {/* #154: the projects hidden here, and the way back. */}
        <HiddenList />
        {!narrow && !firstRun && (
          <>
            {!list && Object.keys(pins).length > 0 && (
              <Chip onClick={() => setPins(() => (savePins({}), {}))}>reset layout</Chip>
            )}
            <Chip onClick={toggle} pressed={list}>
              list · L
            </Chip>
          </>
        )}
      </div>

      {/* #31: a source that's failing or behind, and its fix; nothing while all is current. */}
      {!firstRun && <SourceBar />}

      <div className="field-layout">
        {firstRun ? (
          <FirstRun />
        ) : projects.length === 0 ? (
          <p className="field-empty label">
            {link !== 'live'
              ? waitingWords(link)
              : Object.keys(state.projects).length > 0
                ? 'every project is hidden · bring one back from ◌ hidden'
                : 'no projects found yet'}
          </p>
        ) : list ? (
          <ProjectList projects={projects} />
        ) : (
          <Stage projects={projects} pins={pins} onPin={pin} />
        )}
        {FIELD_SIDE.length > 0 && !firstRun && (
          <aside className="field-side">
            {FIELD_SIDE.map(({ key, Pane }) => (
              // No box of its own at desktop widths. On a phone it's what orders the page (#249).
              <div key={key} className="field-side-item" data-side={key}>
                <Pane />
              </div>
            ))}
          </aside>
        )}
      </div>
    </div>
  );
}

interface Drag {
  id: string;
  pointer: number;
  x0: number;
  y0: number;
  dx: number;
  dy: number;
  moved: boolean;
}

/** Panes in space: free-form, seeded by project id, dragged where the user wants them. */
function Stage({
  projects,
  pins,
  onPin,
}: {
  projects: FieldProject[];
  pins: Record<string, Pin>;
  onPin: (id: string, pin: Pin | null) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragged = useRef(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const top = el.getBoundingClientRect().top + window.scrollY;
      setBox({ w: el.clientWidth, h: Math.max(560, window.innerHeight - top - 24) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  const layout = useMemo(
    () =>
      box.w > 0
        ? layoutField(
            projects.map((p) => ({ id: p.id, ...PANE_PX[p.size], pin: pins[p.id] })),
            box.w,
            box.h,
            { gap: GAP, reserveBottom: LEGEND },
          )
        : null,
    [projects, pins, box],
  );
  const room = (layout?.height ?? box.h) - LEGEND;

  const drop = (id: string, r: Rect) => {
    const x = clamp(r.x, 0, box.w - r.w);
    const y = clamp(r.y, 0, room - r.h);
    onPin(id, pinFor({ ...r, x, y }, box.w, room, stamp()));
  };

  const onPointerDown = (id: string) => (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    dragged.current = false;
    setDrag({ id, pointer: e.pointerId, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, moved: false });
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    const dx = e.clientX - drag.x0;
    const dy = e.clientY - drag.y0;
    const moved = drag.moved || Math.hypot(dx, dy) > 4;
    // Capture only once it's a drag: capturing on press would retarget the click to the slot,
    // and the pane's link would never open.
    if (moved && !drag.moved) e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ ...drag, dx, dy, moved });
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    const r = layout?.rects[drag.id];
    if (drag.moved && r) {
      dragged.current = true;
      drop(drag.id, { ...r, x: r.x + drag.dx, y: r.y + drag.dy });
    }
    setDrag(null);
  };

  // Alt + arrows moves the focused pane, so arranging never needs a mouse.
  const onKeyDown = (id: string) => (e: KeyboardEvent<HTMLDivElement>) => {
    const r = layout?.rects[id];
    if (!e.altKey || !r) return;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[
      e.key
    ];
    if (!step) return;
    e.preventDefault();
    drop(id, { ...r, x: r.x + step[0]! * NUDGE, y: r.y + step[1]! * NUDGE });
  };

  const byId = new Map(projects.map((p) => [p.id, p]));
  const lines: { key: string; a: Rect; b: Rect }[] = [];
  if (layout) {
    for (const p of projects) {
      for (const other of p.links) {
        if (p.id >= other) continue;
        const a = layout.rects[p.id];
        const b = layout.rects[other];
        if (a && b) lines.push({ key: `${p.id}~${other}`, a, b });
      }
    }
  }
  const center = (r: Rect, id: string) =>
    drag?.id === id && drag.moved
      ? { x: r.x + drag.dx + r.w / 2, y: r.y + drag.dy + r.h / 2 }
      : { x: r.x + r.w / 2, y: r.y + r.h / 2 };

  return (
    <section
      ref={ref}
      className="field-stage"
      aria-label="Projects, sized by open work and set back by time since last touch"
      style={{ height: layout?.height }}
    >
      <div className="floor" aria-hidden="true" />
      {layout && (
        <svg className="field-links" aria-hidden="true" width={box.w} height={layout.height}>
          {lines.map(({ key, a, b }) => {
            const [ia, ib] = key.split('~') as [string, string];
            const ca = center(a, ia);
            const cb = center(b, ib);
            return <line key={key} x1={ca.x} y1={ca.y} x2={cb.x} y2={cb.y} />;
          })}
        </svg>
      )}
      {layout &&
        projects.map((p) => {
          const r = layout.rects[p.id]!;
          const live = drag?.id === p.id && drag.moved;
          // Panes turn to face the middle, as in the mock-up: tilt is layout, never meaning.
          const tilt = Math.round(clamp((0.5 - (r.x + r.w / 2) / box.w) * 34, -16, 16));
          return (
            <div
              key={p.id}
              className="field-slot"
              data-project-pane={p.id}
              data-dragging={live || undefined}
              data-pinned={pins[p.id] ? true : undefined}
              style={{
                left: r.x,
                top: r.y,
                width: r.w,
                height: r.h,
                zIndex: live ? 10 : 4 - p.depth,
                transform: live ? `translate(${drag.dx}px, ${drag.dy}px)` : undefined,
              }}
              onPointerDown={onPointerDown(p.id)}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={() => setDrag(null)}
              onKeyDown={onKeyDown(p.id)}
              onDragStart={(e) => e.preventDefault()}
              onClickCapture={(e) => {
                // A drag ends with a click on the pane's link; swallow it.
                if (dragged.current) {
                  e.preventDefault();
                  e.stopPropagation();
                  dragged.current = false;
                }
              }}
            >
              <ProjectPane project={byId.get(p.id)!} tilt={live ? 0 : tilt} />
              {!live && <HideTab project={p} tilt={tilt} depth={p.depth} />}
            </div>
          );
        })}
      <div className="field-legend label" aria-hidden="true">
        <span>▭ size · open work</span>
        <span>depth · since last touch</span>
        <span data-tone="live">— agent trace</span>
        <span>··· shared code</span>
        <span>drag or alt + arrows to arrange · L for list · hover to hide</span>
      </div>
    </section>
  );
}

/** The same panes as a ranked list: busiest first, arrow keys move between them. */
function ProjectList({ projects }: { projects: FieldProject[] }) {
  const onKeyDown = (e: KeyboardEvent<HTMLOListElement>) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    const panes = [...e.currentTarget.querySelectorAll<HTMLElement>('.field-pane')];
    const i = panes.indexOf(document.activeElement as HTMLElement);
    const next = panes[Math.max(0, Math.min(panes.length - 1, i + step))];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };
  return (
    <ol className="field-list" aria-label="Projects, busiest first" onKeyDown={onKeyDown}>
      {projects.map((p) => (
        <li key={p.id} data-project-pane={p.id}>
          <ProjectPane project={p} fill />
          <HideTab project={p} />
        </li>
      ))}
    </ol>
  );
}

/** When a pane was dropped; only ever called from event handlers. */
const stamp = () => Date.now();

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
