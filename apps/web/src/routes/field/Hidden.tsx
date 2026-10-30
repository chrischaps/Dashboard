import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { hiddenProjects, setHidden, useHideStore } from '../../actions/hide/hide';
import '../../actions/hide/hide.css';
import { useSignal } from '../../store/signal';
import type { PaneDepth } from '../../ui/encodings';
import type { FieldProject } from './model';

/**
 * The hide tab on a project pane (#154): a small glass tab on the pane's bottom edge, lit on
 * hover or focus. The pane is a link, so the tab sits beside it, on a plane turned and set back
 * exactly as the pane is, and reads as part of it.
 */
export function HideTab({
  project: p,
  tilt = 0,
  depth = 0,
}: {
  project: Pick<FieldProject, 'id' | 'name'>;
  tilt?: number;
  depth?: PaneDepth;
}) {
  const busy = useHideStore((s) => s.busy.includes(p.id));
  return (
    <span
      className="field-hide-plane"
      data-depth={depth}
      style={{ '--tilt': `${tilt}deg` } as CSSProperties}
    >
      <button
        type="button"
        className="field-hide"
        disabled={busy}
        title={`Hide ${p.name} from Signal on this machine. Bring it back from Hidden.`}
        aria-label={`Hide ${p.name} from Signal`}
        // A press here is a click, never the start of a drag on the pane.
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => void setHidden(p, true)}
      >
        hide
      </button>
    </span>
  );
}

/**
 * The way back (#154): "◌ 2 hidden" in the Field bar, opening the list of hidden projects, each
 * with "bring back". Nothing shows while nothing is hidden.
 */
export function HiddenList() {
  const projects = useSignal((s) => s.state.projects);
  const hidden = hiddenProjects(projects);
  const busy = useHideStore((s) => s.busy);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();

  // Closes on Escape and on a click anywhere else.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  if (hidden.length === 0) return null;
  return (
    <div className="field-hidden" ref={root}>
      <button
        type="button"
        className="chip field-hidden-toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="chip-glyph" aria-hidden="true">
          ◌
        </span>
        {hidden.length} hidden
      </button>
      {open && (
        <div className="field-hidden-list" id={id} role="region" aria-label="Hidden projects">
          <p className="label field-hidden-head">// hidden on this machine</p>
          <ul>
            {hidden.map((p) => (
              <li key={p.id}>
                <span className="field-hidden-name">
                  {p.name}
                  {p.name.toLowerCase() !== p.id && <span className="field-hidden-id">{p.id}</span>}
                </span>
                <button
                  type="button"
                  className="field-hidden-back"
                  disabled={busy.includes(p.id)}
                  onClick={() => void setHidden(p, false)}
                >
                  bring back
                </button>
              </li>
            ))}
          </ul>
          <p className="field-hidden-note">
            Kept in this machine&rsquo;s config.local.json. To hide a repo on every machine, add it
            to <code>hidden</code> in signal.config.json.
          </p>
        </div>
      )}
    </div>
  );
}
