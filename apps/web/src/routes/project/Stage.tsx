import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { matchPath, useLocation, useNavigate } from 'react-router';
import { useSignal } from '../../store/signal';
import { Field } from '../Field';
import { findProject } from './model';
import { ProjectShell } from './ProjectShell';
import { lockScroll, paneFor, pullForward, pushBack, type PullParts } from './pullForward';
import { PROJECT_ROOT, parseProjectPath, projectPath, type ProjectRoute } from './route';
import './project.css';

/**
 * The Field and, over it, whichever project is pulled forward. One component for `/` and
 * `/p/…`, so the Field never unmounts: Back finds it exactly as it was left. The shell stays
 * mounted while it shrinks back into its pane, then goes.
 */
export function FieldStage() {
  const location = useLocation();
  const navigate = useNavigate();
  const state = useSignal((s) => s.state);
  const splat = matchPath(`/${PROJECT_ROOT}/*`, location.pathname)?.params['*'];
  const route = useMemo(
    () => (splat === undefined ? null : parseProjectPath(splat, findProject(state))),
    [splat, state],
  );

  // What's on screen: the URL's project, or the one still on its way back to the Field. A shell
  // open on the first paint came from a pasted link or a reload: it fades in, and closing it
  // goes to the Field rather than back out of the app.
  const [firstKey] = useState(location.key);
  const [shown, setShown] = useState<Shown | null>(route && { route, fromField: false });
  const [leaving, setLeaving] = useState(false);
  const same = shown && route?.projectId === shown.route.projectId && route.tab === shown.route.tab;
  if (route && (!same || leaving)) {
    setShown({ route, fromField: shown && !leaving ? shown.fromField : location.key !== firstKey });
    setLeaving(false);
  }
  if (!route && shown && !leaving) setLeaving(true);

  const frame = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const parts = (): PullParts | null =>
    frame.current && scrim.current && content.current
      ? { frame: frame.current, scrim: scrim.current, content: content.current }
      : null;

  const release = useRef<(() => void) | null>(null);
  const refocus = useRef<HTMLElement | null>(null);
  const openId = shown?.route.projectId ?? null;
  const fromField = shown?.fromField ?? false;

  useLayoutEffect(() => {
    if (!openId || leaving) return;
    const pane = paneFor(openId);
    const p = parts();
    release.current ??= lockScroll();
    pane?.setAttribute('data-pulled', '');
    if (p) void pullForward(p, fromField ? pane : null);
    return () => pane?.removeAttribute('data-pulled');
    // Opening is keyed on the project alone; a tab change happens inside the open shell.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, leaving]);

  useEffect(() => {
    if (!leaving || !openId) return;
    const pane = paneFor(openId);
    const p = parts();
    let live = true;
    pane?.setAttribute('data-pulled', '');
    void (p ? pushBack(p, pane) : Promise.resolve()).then(() => {
      if (!live) return;
      pane?.removeAttribute('data-pulled');
      release.current?.();
      release.current = null;
      refocus.current = pane?.closest<HTMLElement>('a, button') ?? null;
      setShown(null);
      setLeaving(false);
    });
    return () => {
      live = false;
    };
  }, [leaving, openId]);

  // Focus goes back to the pane it came from, once the Field is no longer inert.
  useEffect(() => {
    if (shown) return;
    refocus.current?.focus({ preventScroll: true });
    refocus.current = null;
  }, [shown]);

  useEffect(() => () => release.current?.(), []);

  // `/p/owner/repo` and other loose spellings settle on the canonical URL.
  useEffect(() => {
    if (route && !route.canonical)
      void navigate(projectPath(route.projectId, route.tab) + location.search, { replace: true });
  }, [route, location.search, navigate]);

  const close = useCallback(() => {
    if (fromField) void navigate(-1);
    else void navigate('/');
  }, [fromField, navigate]);

  const open = shown !== null;
  return (
    <>
      <div
        className="pf-behind"
        data-receded={(open && !leaving) || undefined}
        inert={open}
        aria-hidden={open || undefined}
        style={{ transformOrigin: `50% ${scrollMiddle()}px` }}
      >
        <Field />
      </div>
      {shown && (
        <div className="pf" data-leaving={leaving || undefined}>
          <div ref={scrim} className="pf-scrim" aria-hidden="true" />
          <div ref={frame} className="pf-frame" aria-hidden="true" />
          <div ref={content} className="pf-content">
            <ProjectShell
              projectId={shown.route.projectId}
              tab={shown.route.tab}
              onClose={close}
              closing={leaving}
            />
          </div>
        </div>
      )}
    </>
  );
}

interface Shown {
  route: ProjectRoute;
  /** Opened by a click (or Forward) on the Field, so Back is one step away. */
  fromField: boolean;
}

/** The middle of the viewport in page coordinates, so the Field recedes toward where you are. */
const scrollMiddle = () =>
  typeof window === 'undefined' ? 0 : window.scrollY + window.innerHeight / 2;
