import type { ReactNode } from 'react';
import { Pane } from '../../ui/Pane';
import { Sparkline } from '../../ui/primitives';
import type { PaneSize } from '../../ui/encodings';
import { FreshnessTagView, shortText, useFreshness, type View } from '../../ui/Freshness';

const PANE_SOURCES = ['git', 'github'] as const;
import { age, ciLabel, type FieldProject } from './model';
import { fitMeta } from './fit';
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
  const pulse = usePanePulse(p.id);

  // #31: the pane's commits and counts are only as current as git and GitHub. The Field's
  // header says when a source is behind; the pane marks itself too, so it can't pass as current.
  // It stays quiet while all is well.
  const view = useFreshness(PANE_SOURCES);
  const behind = view.kind !== 'fresh' && view.kind !== 'waiting';

  const meta = (
    <ProjectMeta
      branch={tiny || size === 's' ? null : p.branch}
      ci={tiny ? null : ciLabel(p.ci)}
      when={age(p.days)}
      review={p.review}
      view={behind ? view : null}
      size={size}
      open={tiny ? undefined : p.open}
    />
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

/**
 * The line under a project's name: branch · CI · age · review badge · freshness, fitted beside
 * the open count so it never runs under it (#141). What gives way, and in what order, is
 * `fitMeta`'s; the whole line stays in the tooltip.
 */
export function ProjectMeta({
  branch,
  ci,
  when,
  review,
  view,
  size,
  open,
}: {
  branch: string | null;
  ci: ReturnType<typeof ciLabel>;
  when: string;
  review: number;
  /** How far behind the pane's sources are; null while they're current. */
  view: View | null;
  size: PaneSize | undefined;
  open: number | undefined;
}) {
  const stale = view && shortText(view);
  const fit = fitMeta({ branch, ci: ci?.text ?? null, age: when, review, stale, open }, size);
  const reviews = `${review} ${review === 1 ? 'PR' : 'PRs'} ready for review`;
  const whole = [branch, ci?.text, when, review > 0 && reviews, stale].filter(Boolean).join(' · ');

  // PRs ready for review (#78): a small amber badge, kept even on the smallest pane.
  const badge = review > 0 && (
    <span className="field-review" title={reviews}>
      ⤴ {review}
    </span>
  );
  const tag = fit.stale && view && (
    <FreshnessTagView view={view} sources={PANE_SOURCES} bare={fit.stale === 'glyph'} />
  );

  if (size === 'xs')
    return (
      <span className="field-meta" title={whole}>
        {badge}
        {fit.age && <span>{fit.age}</span>}
        {tag}
      </span>
    );
  return (
    <span className="field-meta" title={whole}>
      {fit.branch && <span className="field-branch">{branch}</span>}
      {fit.ci && ci && <span data-tone={ci.tone}>{fit.ci}</span>}
      {fit.age && <span>{fit.age}</span>}
      {badge}
      {tag}
    </span>
  );
}
