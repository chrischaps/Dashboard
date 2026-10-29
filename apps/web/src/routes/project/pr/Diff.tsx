import {
  createContext,
  forwardRef,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { lineRef, type DiffLine, type PullFile } from '@signal/shared';
import { langOf, tokenize } from './highlight';
import { ROW, chunks, type FileLayout } from './layout';

/** Watches row chunks against the scroller: one observer for the whole diff. */
type Watch = (el: Element, seen: (near: boolean) => void) => () => void;
const WatchContext = createContext<Watch | null>(null);

/**
 * How far past the scroller's edges rows are drawn. A fast flick covers about a screen a
 * frame, so a screen and a half either side keeps empty boxes off the screen.
 */
const MARGIN = '1400px 0px';

function useWatch(scroller: RefObject<HTMLElement | null>): Watch {
  const made = useRef<{ io: IntersectionObserver; seen: Map<Element, (near: boolean) => void> }>(
    null,
  );
  useEffect(
    () => () => {
      made.current?.io.disconnect();
      made.current = null;
    },
    [],
  );
  // Made on the first chunk's effect: by then the scroller (an ancestor) is in the DOM.
  return useCallback(
    (el, seen) => {
      if (!made.current) {
        const map = new Map<Element, (near: boolean) => void>();
        const io = new IntersectionObserver(
          (entries) => {
            for (const e of entries) map.get(e.target)?.(e.isIntersecting);
          },
          { root: scroller.current, rootMargin: MARGIN },
        );
        made.current = { io, seen: map };
      }
      const { io, seen: map } = made.current;
      map.set(el, seen);
      io.observe(el);
      return () => {
        map.delete(el);
        io.unobserve(el);
      };
    },
    [scroller],
  );
}

const CHANGE_MARK: Record<PullFile['change'], string> = {
  added: 'A',
  modified: 'M',
  removed: 'D',
  renamed: 'R',
  copied: 'C',
  changed: '·',
};

const FOLD_WHY: Record<NonNullable<PullFile['collapse']>, string> = {
  lockfile: 'lockfile · folded',
  generated: 'generated · folded',
  binary: 'binary · no text diff',
};

export interface DiffProps {
  layout: FileLayout[];
  /** The element that scrolls; rows are drawn as they come near it. */
  scroller: RefObject<HTMLElement | null>;
  current: number;
  onFold: (path: string) => void;
}

/**
 * The unified diff, one box per file (#79). Files are laid out by `layoutFiles`; each file's
 * rows come in chunks that are drawn only near the screen, so a 60-file, 8,000-line PR keeps a
 * few hundred rows in the DOM. Every row says where it is (`data-path`, `data-side`,
 * `data-line`: a `DiffLineRef`), which is how Line comments (#81) will find it.
 */
export const Diff = forwardRef<HTMLDivElement, DiffProps>(function Diff(
  { layout, scroller, current, onFold },
  ref,
) {
  const watch = useWatch(scroller);
  return (
    <WatchContext.Provider value={watch}>
      <div className="prdiff" ref={ref}>
        {layout.map((f, i) => (
          <FileBox key={f.file.path} f={f} index={i} current={i === current} onFold={onFold} />
        ))}
      </div>
    </WatchContext.Provider>
  );
});

const FileBox = memo(function FileBox({
  f,
  index,
  current,
  onFold,
}: {
  f: FileLayout;
  index: number;
  current: boolean;
  onFold: (path: string) => void;
}) {
  const { file, lines, shown } = f;
  const lang = useMemo(() => langOf(file.path), [file.path]);
  const foldable = file.collapse !== null && file.collapse !== 'binary' && file.patch !== null;
  return (
    <section
      className="prdiff-file"
      id={`prdiff-${index}`}
      data-path={file.path}
      data-current={current || undefined}
      aria-label={file.path}
    >
      <header className="prdiff-head">
        <span className="prdiff-change" data-change={file.change} title={file.change}>
          {CHANGE_MARK[file.change]}
        </span>
        <span className="prdiff-path">
          {dirOf(file.path) && <span className="prdiff-dir">{dirOf(file.path)}</span>}
          {baseOf(file.path)}
        </span>
        <span className="prdiff-counts">
          <span className="prdiff-add">+{file.additions}</span>
          <span className="prdiff-del">−{file.deletions}</span>
        </span>
        {file.collapse && <span className="prdiff-why">{FOLD_WHY[file.collapse]}</span>}
        {foldable && (
          <button type="button" className="chip prdiff-fold" onClick={() => onFold(file.path)}>
            {shown ? 'fold' : 'unfold'}
          </button>
        )}
        {!file.collapse && file.patch === null && <span className="prdiff-why">no text diff</span>}
      </header>
      {shown && (
        <div className="prdiff-body">
          <div className="prdiff-rows">
            {chunks(lines.length).map(([from, to]) => (
              <Chunk key={from} path={file.path} lines={lines} from={from} to={to} lang={lang} />
            ))}
          </div>
        </div>
      )}
    </section>
  );
});

/** `CHUNK` rows: drawn while they're near the screen, an empty box of their height otherwise. */
function Chunk({
  path,
  lines,
  from,
  to,
  lang,
}: {
  path: string;
  lines: DiffLine[];
  from: number;
  to: number;
  lang: ReturnType<typeof langOf>;
}) {
  const watch = useContext(WatchContext);
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => (watch && box.current ? watch(box.current, setNear) : undefined), [watch]);
  const height = (to - from) * ROW;
  return (
    <div className="prdiff-chunk" ref={box} style={{ height }} data-drawn={near || undefined}>
      {near &&
        lines.slice(from, to).map((l, i) => <Row key={from + i} path={path} l={l} lang={lang} />)}
    </div>
  );
}

function Row({ path, l, lang }: { path: string; l: DiffLine; lang: ReturnType<typeof langOf> }) {
  const at = lineRef(path, l);
  if (l.t === 'hunk' || l.t === 'note')
    return (
      <div className="prdiff-row" data-t={l.t}>
        <span className="prdiff-n" />
        <span className="prdiff-n" />
        <span className="prdiff-sign" />
        <span className="prdiff-code">{l.text}</span>
      </div>
    );
  const sign = l.t === 'add' ? '+' : l.t === 'del' ? '−' : ' ';
  return (
    <div
      className="prdiff-row"
      data-t={l.t}
      data-path={path}
      data-side={at!.side}
      data-line={at!.line}
    >
      <span className="prdiff-n">{l.t === 'add' ? '' : l.oldN}</span>
      <span className="prdiff-n">{l.t === 'del' ? '' : l.newN}</span>
      <span className="prdiff-sign">{sign}</span>
      <span className="prdiff-code">
        {tokenize(l.text, lang).map(([tone, text], i) =>
          tone ? (
            <span key={i} className={`tk-${tone}`}>
              {text}
            </span>
          ) : (
            text
          ),
        )}
      </span>
    </div>
  );
}

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');
const baseOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);
