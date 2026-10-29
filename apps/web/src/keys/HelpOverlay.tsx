import { Fragment, useEffect, useRef } from 'react';
import type { MouseEvent } from 'react';
import { useLocation } from 'react-router';
import { useCommandBar } from '../command/CommandBar';
import { Pane } from '../ui/Pane';
import { useKeysHelp } from './help';
import { KEYMAP, keysHere, type KeyGroup } from './keymap';
import { isTyping } from './typing';
import './keys.css';

// The keys overlay (#30): `?` from anywhere that isn't a text box. It draws KEYMAP, the groups
// that work here first and lit, the rest after them. Mounted once, in Shell.tsx.

const isHelpKey = (e: KeyboardEvent) => e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey;

export function HelpOverlay() {
  const open = useKeysHelp((s) => s.open);
  useEffect(() => {
    // Capture phase, like the command bar: while the overlay is up it owns the keyboard, so
    // a j or an Esc meant for it never reaches the table or the shell underneath.
    const onKey = (e: KeyboardEvent) => {
      const help = useKeysHelp.getState();
      if (!help.open) {
        if (!isHelpKey(e) || isTyping(e.target) || useCommandBar.getState().open) return;
        e.preventDefault();
        help.setOpen(true);
        return;
      }
      // Ctrl K goes on to the command bar, which opens over where you were.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        help.setOpen(false);
        return;
      }
      if (e.key === 'Tab') return;
      e.stopPropagation();
      if (e.key === 'Escape' || isHelpKey(e)) {
        e.preventDefault();
        help.setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return open ? <Overlay /> : null;
}

/** The overlay itself, while it's up. Exported for tests, which render it without the store. */
export function Overlay() {
  const close = () => useKeysHelp.getState().setOpen(false);
  const { pathname, search } = useLocation();
  const here = keysHere(pathname, search);
  const lit = KEYMAP.filter((g) => here.scopes.includes(g.scope));
  const rest = KEYMAP.filter((g) => !here.scopes.includes(g.scope));
  const dialog = useRef<HTMLDivElement>(null);

  // Focus comes in, and goes back where it was when the overlay closes.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    dialog.current?.focus({ preventScroll: true });
    return () => before?.focus({ preventScroll: true });
  }, []);

  const backdrop = (e: MouseEvent) => {
    if (e.target === e.currentTarget) close();
  };

  return (
    <div className="keys" role="presentation" onMouseDown={backdrop}>
      <div
        ref={dialog}
        className="keys-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard map"
        tabIndex={-1}
      >
        <Pane
          title="Keys"
          meta={`here · ${here.label}`}
          className="keys-pane"
          footer={
            <span className="keys-foot label">
              <Chord keys={['?']} /> or <Chord keys={['esc']} /> to close · every verb is also in
              the command bar, <Chord keys={['ctrl', 'k']} />
            </span>
          }
        >
          <div className="keys-here">
            {lit.map((g) => (
              <Group key={g.scope} group={g} lit />
            ))}
          </div>
          <div className="keys-rest">
            {rest.map((g) => (
              <Group key={g.scope} group={g} />
            ))}
          </div>
        </Pane>
      </div>
    </div>
  );
}

function Group({ group, lit = false }: { group: KeyGroup; lit?: boolean }) {
  return (
    <section className="keys-group" data-lit={lit || undefined} aria-label={group.title}>
      <h3 className="keys-title">
        {group.title}
        <span className="keys-where">{group.where}</span>
      </h3>
      <dl className="keys-list">
        {group.bindings.map((b) => (
          <Fragment key={b.does}>
            <dt>
              {b.chords.map((c, i) => (
                <Fragment key={c.join('+')}>
                  {i > 0 && <span className="keys-or">/</span>}
                  <Chord keys={c} />
                </Fragment>
              ))}
            </dt>
            <dd>{b.does}</dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

function Chord({ keys }: { keys: string[] }) {
  return (
    <span className="keys-chord">
      {keys.map((k, i) => (
        <Fragment key={k}>
          {i > 0 && <span className="keys-plus">+</span>}
          <kbd>{k}</kbd>
        </Fragment>
      ))}
    </span>
  );
}
