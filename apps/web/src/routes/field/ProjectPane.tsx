import type { ReactNode } from 'react';
import { Pane } from '../../ui/Pane';
import { Sparkline } from '../../ui/primitives';
import { FreshnessTag } from '../../ui/Freshness';

const PANE_SOURCES = ['git', 'github'] as const;
import { age, ciLabel, type FieldProject } from './model';
import { usePanePulse } from './pulse';
import { projectPath } from '../project/route';
import { PaneTraces } from './seams';

/**
 * One project on the Field (DESIGN.md §3, Pane anatomy): name, branch · CI · age, the open
 * count, the traces slot, the last commit, then the sparkline, ◆ count and notes. The smallest
 * panes keep only the name and the age. Without `fill` the pane takes its size from its work.
 */
export function ProjectPane({
  project: p,
  tilt = 0,
  fill = false,
}: {
  project: FieldProject;
  tilt?: number;
  fill?: boolean;
}) {
  const size = fill ? undefined : p.size;
  const tiny = size === 'xs';
  const ci = ciLabel(p.ci);
  const when = age(p.days);
  const pulse = usePanePulse(p.id);

  // PRs ready for review (#78): a small amber badge, kept even on the smallest pane.
  const badge = p.review > 0 && (
    <span
      className="field-review"
      title={`${p.review} ${p.review === 1 ? 'PR' : 'PRs'} ready for review`}
    >
      ⤴ {p.review}
    </span>
  );

  // #31: the pane's commits and counts are only as current as git and GitHub. The Field's
  // header says when a source is behind; the pane marks itself too, so it can't pass as current.
  const stale = <FreshnessTag sources={PANE_SOURCES} quiet bare={tiny} />;

  const meta: ReactNode = tiny ? (
    <span className="field-meta">
      {badge}
      <span>{when}</span>
      {stale}
    </span>
  ) : (
    <span className="field-meta">
      {p.branch && size !== 's' && <span className="field-branch">{p.branch}</span>}
      {ci && <span data-tone={ci.tone}>{ci.text}</span>}
      <span>{when}</span>
      {badge}
      {stale}
    </span>
  );

  const footer: ReactNode = tiny ? undefined : (
    <>
      {p.weekly.length > 0 && <Sparkline values={p.weekly} />}
      {p.needs > 0 && size !== 's' && <span className="field-needs">◆ {p.needs} need you</span>}
      {p.notes > 0 && size !== 's' && <span>{p.notes} notes</span>}
    </>
  );

  // The traces slot also draws the last commit, so it can give the subject's room to agents.
  const body = tiny ? undefined : (
    <PaneTraces projectId={p.id} size={size} subject={p.lastSubject} />
  );

  const common = {
    title: p.name,
    meta,
    count: tiny ? undefined : p.open,
    size,
    depth: p.depth,
    tilt,
    footer,
    children: body,
    className: ['field-pane', pulse.className].filter(Boolean).join(' '),
    style: pulse.style,
  };
  // Clicking pulls the pane forward into its project shell (#13).
  return <Pane {...common} to={projectPath(p.id)} />;
}
