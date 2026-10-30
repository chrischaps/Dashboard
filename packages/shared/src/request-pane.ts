// --- Request Work: the pane in the project shell (#107) -----------------------------------
//
// Where a request starts: one text field, the screenshots, an optional kind, and a run of the
// `request-work` skill (#105). The pane needs two things the snapshot doesn't carry, whether
// `gh` is signed in (the skill reads issues through it) and whether Signal can install the
// skill, so signald answers them here. request-work.ts stays import-free for the skill's copy;
// this file is the UI's half.

import type { Skill } from './actions.ts';
import type { CarriedSkillStatus } from './carried-skills.ts';

/** The skill's name, in every source: `global:request-work`, `repo:<id>:request-work`. */
export const REQUEST_WORK_SKILL = 'request-work';

/** `GET ?projectId=` → `RequestWorkStatus`. Token required: it asks `gh` about the sign-in. */
export const REQUEST_WORK_STATUS_PATH = '/api/request-work/status';

/**
 * The pane's two questions: is `gh` signed in, and how the skill stands in `~/.claude/skills`
 * (#101). Every project but Signal runs the global copy, so one left behind proposes and files
 * as an older Request Work did. The install is `carriedSkillInstallPath('request-work')` (#156).
 */
export interface RequestWorkStatus extends Omit<CarriedSkillStatus, 'name'> {
  /** `ok`: signed in; `signed-out`: `gh auth status` says no; `missing`: there's no `gh`. */
  gh: 'ok' | 'signed-out' | 'missing';
  /** What `gh` said when it isn't `ok`, first line. */
  ghSaid: string | null;
}

/** What the requester says it is; `decide` sends no `kind` and lets the agent judge. */
export type RequestPaneKind = 'decide' | 'feature' | 'bug';

/**
 * The request-work skill a project would run: its own repo copy first, then the global one,
 * then a plugin's. Null when none is installed.
 */
export function requestWorkSkill(
  skills: Record<string, Skill>,
  projectId: string | null,
): Skill | null {
  const all = Object.values(skills).filter(
    (s) => s.name === REQUEST_WORK_SKILL || s.name.endsWith(`:${REQUEST_WORK_SKILL}`),
  );
  const rank = (s: Skill) =>
    s.source === 'repo' ? (s.projectId === projectId ? 0 : 9) : s.source === 'global' ? 1 : 2;
  const best = all.filter((s) => rank(s) < 9).sort((a, b) => rank(a) - rank(b))[0];
  return best ?? null;
}

/** True for the request-work skill in any source: its runs open the Request Work pane. */
export const isRequestWork = (skill: Pick<Skill, 'name'> | null | undefined): boolean =>
  !!skill && (skill.name === REQUEST_WORK_SKILL || skill.name.endsWith(`:${REQUEST_WORK_SKILL}`));
