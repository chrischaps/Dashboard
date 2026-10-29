import type { ComponentType } from 'react';
import { SkillDock } from '../../actions/skills/SkillDock';
import { NeedsYou } from './NeedsYou';
import { StreamPane } from './StreamPane';
import { Traces } from './Traces';
import { WorkingPane } from './WorkingPane';

// The places later work plugs into the Field without touching its layout.

/**
 * Inside each project pane, between its heading and its last commit: a lime trace per
 * working session and a cyan tick per claim (#11). Renders nothing when there are none,
 * and the pane looks as it would without it.
 */
export function PaneTraces(props: { projectId: string }) {
  return <Traces projectId={props.projectId} />;
}

/**
 * The column beside the Field, top to bottom: the sessions at work (#89), decisions waiting
 * on you (#12), the skills dock (#24), then the Stream of recent activity (#11). Each renders
 * a full-width `<Pane>` (no `size`). While the list is empty the column isn't drawn and the
 * Field takes the full width.
 */
export const FIELD_SIDE: { key: string; Pane: ComponentType }[] = [
  /** #89: the sessions at work across every project, the longest-running first. */
  { key: 'working', Pane: WorkingPane },
  { key: 'needs-you', Pane: NeedsYou },
  /** #24: the global skills dock; a click opens the launch slot (actions/seams.tsx). */
  { key: 'skills', Pane: FieldSkills },
  { key: 'stream', Pane: StreamPane },
];

function FieldSkills() {
  return <SkillDock projectId={null} />;
}
