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
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from 'react';
import { lineRef, spotLabel, type DiffLine, type PullFile, type ReviewDraft } from '@signal/shared';
import { langOf, tokenize } from './highlight';
import { ROW, chunks, rowIndex, type FileLayout, type Pick } from './layout';

/** Watches row chunks against the scroller: one observer for the whole diff. */
type Watch = (el: Element, seen: (near: boolean) => void) => () => void;
const WatchContext = createContext<Watch | null>(null);

/**
 * Line comments (#81): what the diff needs to let Chris pick lines and write about them. Null
 * where the diff can't take comments (the change since a review isn't the PR's own diff).
 */
export interface LineComments {
  drafts: ReviewDraft[];
  picked: Pick | null;
  /** A click on a row's number; `extend` is shift held. */
  pick(path: string, lines: readonly DiffLine[], index: number, extend: boolean): void;
  save(body: string): void;
  cancel(): void;
  edit(id: string, body: string): void;
  remove(id: string): void;
}
const CommentContext = createContext<LineComments | null>(null);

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
  comments?: LineComments | null;
}

/**
 * The unified diff, one box per file (#79). Files are laid out by `layoutFiles`; each file's
 * rows come in chunks that are drawn only near the screen, so a 60-file, 8,000-line PR keeps a
 * few hundred rows in the DOM. Every row says where it is (`data-path`, `data-side`,
 * `data-line`: a `DiffLineRef`). A click on a row's number starts a line comment there
 * (#81); shift-click stretches it over a range in the same hunk.
 */
export const Diff = forwardRef<HTMLDivElement, DiffProps>(function Diff(
  { layout, scroller, current, onFold, comments = null },
  ref,
) {
  const watch = useWatch(scroller);
  return (
    <WatchContext.Provider value={watch}>
      <CommentContext.Provider value={comments}>
        <div className="prdiff" ref={ref} data-commenting={comments ? true : undefined}>
          {layout.map((f, i) => (
            <FileBox key={f.file.path} f={f} index={i} current={i === current} onFold={onFold} />
          ))}
        </div>
      </CommentContext.Provider>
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
  const comments = useContext(CommentContext);
  const rows = useMemo(() => rowIndex(file.path, lines), [file.path, lines]);
  // What hangs under each row: its drafts (the composer goes under the last picked row).
  const drafts = comments?.drafts;
  const under = useMemo(() => {
    const out = new Map<number, ReviewDraft[]>();
    for (const d of drafts ?? []) {
      if (d.path !== file.path) continue;
      const i = rows.get(`${d.side}:${d.line}`);
      if (i !== undefined) out.set(i, [...(out.get(i) ?? []), d]);
    }
    return out;
  }, [drafts, file.path, rows]);
  const picked = comments?.picked?.path === file.path ? comments.picked : null;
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
              <Chunk
                key={from}
                path={file.path}
                lines={lines}
                from={from}
                to={to}
                lang={lang}
                under={under}
                picked={picked}
              />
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
  under,
  picked,
}: {
  path: string;
  lines: DiffLine[];
  from: number;
  to: number;
  lang: ReturnType<typeof langOf>;
  under: Map<number, ReviewDraft[]>;
  picked: Pick | null;
}) {
  const watch = useContext(WatchContext);
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => (watch && box.current ? watch(box.current, setNear) : undefined), [watch]);
  const height = (to - from) * ROW;
  // A chunk with a comment in it is always drawn, and grows by the comments' height; the rest
  // keep their exact height, so the scrollbar stays honest.
  let notes = picked !== null && picked.to >= from && picked.to < to;
  for (let i = from; i < to && !notes; i++) notes = under.has(i);
  const drawn = near || notes;
  return (
    <div
      className="prdiff-chunk"
      ref={box}
      style={notes ? { minHeight: height } : { height }}
      data-drawn={drawn || undefined}
    >
      {drawn &&
        lines.slice(from, to).map((l, i) => {
          const at = from + i;
          return (
            <RowWith
              key={at}
              path={path}
              lines={lines}
              index={at}
              l={l}
              lang={lang}
              picked={picked !== null && at >= picked.from && at <= picked.to}
              drafts={under.get(at)}
              composing={picked !== null && picked.to === at ? picked : null}
            />
          );
        })}
    </div>
  );
}

/** A row and whatever hangs under it: its drafts, the composer. */
function RowWith({
  path,
  lines,
  index,
  l,
  lang,
  picked,
  drafts,
  composing,
}: {
  path: string;
  lines: DiffLine[];
  index: number;
  l: DiffLine;
  lang: ReturnType<typeof langOf>;
  picked: boolean;
  drafts: ReviewDraft[] | undefined;
  composing: Pick | null;
}) {
  const comments = useContext(CommentContext);
  return (
    <>
      <Row
        path={path}
        l={l}
        lang={lang}
        picked={picked}
        drafted={!!drafts}
        onPick={comments ? (e) => comments.pick(path, lines, index, e.shiftKey) : undefined}
      />
      {drafts?.map((d) => (
        <DraftNote key={d.id} draft={d} />
      ))}
      {composing && comments && <Composer key={composing.anchor} lines={lines} pick={composing} />}
    </>
  );
}

function Row({
  path,
  l,
  lang,
  picked = false,
  drafted = false,
  onPick,
}: {
  path: string;
  l: DiffLine;
  lang: ReturnType<typeof langOf>;
  picked?: boolean;
  drafted?: boolean;
  onPick?: (e: MouseEvent) => void;
}) {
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
      data-picked={picked || undefined}
      data-drafted={drafted || undefined}
    >
      {onPick ? (
        <button
          type="button"
          className="prdiff-pick"
          onClick={onPick}
          title="Comment on this line · shift-click for a range"
          aria-label={`Comment on ${path} line ${at!.line}`}
        >
          <span className="prdiff-n">{l.t === 'add' ? '' : l.oldN}</span>
          <span className="prdiff-n">{l.t === 'del' ? '' : l.newN}</span>
        </button>
      ) : (
        <>
          <span className="prdiff-n">{l.t === 'add' ? '' : l.oldN}</span>
          <span className="prdiff-n">{l.t === 'del' ? '' : l.newN}</span>
        </>
      )}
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

/** Ctrl/Cmd+Enter saves; Esc cancels, ahead of PR focus's own Esc, which would close it. */
function noteKeys(e: KeyboardEvent, save: () => void, cancel: () => void) {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    cancel();
  } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    save();
  }
}

/** Writing a comment on the picked lines. */
function Composer({ lines, pick }: { lines: DiffLine[]; pick: Pick }) {
  const comments = useContext(CommentContext)!;
  const [body, setBody] = useState('');
  const start = lineRef(pick.path, lines[pick.from]!);
  const end = lineRef(pick.path, lines[pick.to]!);
  const where =
    start && end
      ? spotLabel({
          path: pick.path,
          side: end.side,
          line: end.line,
          start: pick.from === pick.to ? null : start,
        })
      : pick.path;
  const save = () => {
    if (body.trim()) comments.save(body);
  };
  const id = `prnote-${pick.path}-${pick.to}`;
  return (
    <div className="prnote prnote-new" role="group" aria-label={`Comment on ${where}`}>
      <label className="label prnote-where" htmlFor={id}>
        comment on {where}
        {pick.from === pick.to && (
          <span className="prnote-hint"> · shift-click another line for a range</span>
        )}
      </label>
      <textarea
        id={id}
        rows={3}
        autoFocus
        value={body}
        placeholder="What should change here, and why."
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => noteKeys(e, save, comments.cancel)}
      />
      <div className="prnote-do">
        <button type="button" className="chip prnote-save" disabled={!body.trim()} onClick={save}>
          Add to review <kbd>ctrl</kbd> <kbd>enter</kbd>
        </button>
        <button type="button" className="chip" onClick={comments.cancel}>
          <span>
            cancel<span className="key-hint"> · esc</span>
          </span>
        </button>
      </div>
    </div>
  );
}

/** A comment drafted and not yet sent: edited in place, or dropped. */
function DraftNote({ draft }: { draft: ReviewDraft }) {
  const comments = useContext(CommentContext)!;
  const [editing, setEditing] = useState<string | null>(null);
  const save = () => {
    if (editing?.trim()) comments.edit(draft.id, editing);
    setEditing(null);
  };
  return (
    <div className="prnote" data-draft>
      <div className="label prnote-where">
        <span className="prnote-mark" aria-hidden="true">
          ◆
        </span>{' '}
        draft · {spotLabel(draft)}
      </div>
      {editing === null ? (
        <p className="prnote-body">{draft.body}</p>
      ) : (
        <textarea
          rows={3}
          autoFocus
          value={editing}
          aria-label={`Edit the comment on ${spotLabel(draft)}`}
          onChange={(e) => setEditing(e.target.value)}
          onKeyDown={(e) => noteKeys(e, save, () => setEditing(null))}
        />
      )}
      <div className="prnote-do">
        {editing === null ? (
          <button type="button" className="chip" onClick={() => setEditing(draft.body)}>
            edit
          </button>
        ) : (
          <button type="button" className="chip prnote-save" onClick={save}>
            save
          </button>
        )}
        <button type="button" className="chip" onClick={() => comments.remove(draft.id)}>
          drop
        </button>
      </div>
    </div>
  );
}

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');
const baseOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);
