import { useState, type KeyboardEvent } from 'react';
import { NODE_H, NODE_W, stepFocus, type EpicLayout, type LaidNode } from './model';
import './epic.css';

const MARK: Record<LaidNode['look'], string> = {
  ready: '●',
  running: '◆',
  waiting: '◌',
  done: '✓',
};

/**
 * An epic's sub-issues as a graph (#166), drawn before anything starts: blockers on the left,
 * an edge for each `Depends on` line or blocked-by relation (dotted when only a body says so),
 * ready ones solid, waiting ones dashed with what they wait on. The graph is one Tab stop; arrow
 * keys walk it (`stepFocus`), and each node reads out its number, title and caption.
 */
export function EpicGraph({ layout, label }: { layout: EpicLayout; label: string }) {
  const [focus, setFocus] = useState<number | null>(null);
  const current = focus ?? layout.nodes.find((n) => n.look !== 'done')?.n ?? layout.nodes[0]?.n;

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (current === undefined) return;
    const next = stepFocus(layout, current, e.key);
    if (next === null) return;
    e.preventDefault();
    setFocus(next);
    e.currentTarget.querySelector<HTMLElement>(`[data-n="${next}"]`)?.focus();
  };

  return (
    <div className="lf-graph-scroll">
      <div
        className="lf-graph"
        role="group"
        aria-label={label}
        style={{ width: layout.width, height: layout.height }}
        onKeyDown={onKey}
      >
        <svg
          className="lf-graph-edges"
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          aria-hidden="true"
        >
          {layout.edges.map((e) => (
            <path
              key={`${e.from}-${e.to}`}
              d={e.d}
              className="lf-edge"
              data-source={e.source}
              data-holds={e.holds}
            />
          ))}
        </svg>
        {layout.nodes.map((n) => (
          <div
            key={n.n}
            className="lf-node"
            data-n={n.n}
            data-look={n.look}
            data-nodeps={n.noDeps && n.look === 'ready' ? true : undefined}
            tabIndex={n.n === current ? 0 : -1}
            aria-label={`#${n.n} ${n.title}: ${n.noDeps && n.look === 'ready' ? `ready, ${n.caption}` : n.caption}`}
            onFocus={() => setFocus(n.n)}
            style={{ left: n.x, top: n.y, width: NODE_W, height: NODE_H }}
          >
            <span className="lf-node-head">
              <span className="lf-node-mark" aria-hidden="true">
                {MARK[n.look]}
              </span>
              <span className="lf-node-n">#{n.n}</span>
              <span className="lf-node-title">{n.title}</span>
            </span>
            <span className="lf-node-caption">{n.caption}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** What the marks and lines mean, in one quiet row. */
export function EpicLegend() {
  return (
    <p className="lf-legend label" aria-hidden="true">
      <span data-look="ready">● ready, starts now</span>
      <span data-look="waiting">◌ waits on a merge</span>
      <span data-look="done">✓ closed</span>
      <span className="lf-legend-edge" data-source="both">
        relation
      </span>
      <span className="lf-legend-edge" data-source="body">
        Depends on line only
      </span>
    </p>
  );
}
