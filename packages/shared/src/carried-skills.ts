// --- Skills Signal carries (#156) ----------------------------------------------------------
//
// Some of Signal's features run a skill that lives in this repo's `skills/`: Request Work,
// Sweep, the decision memo. Every project but Signal runs the copy in `~/.claude/skills`, so a
// fresh machine has none of them until they're copied there. signald copies them, one folder
// from a fixed list, and each feature offers the copy where it would otherwise find nothing.
//
// `skills/setup-claims` isn't here: `install.sh` vendors it into each repo, not into
// `~/.claude/skills`.

/** The folders under `skills/` Signal installs, by name. Nothing outside this list is copied. */
export const CARRIED_SKILLS = ['request-work', 'sweep', 'decision-memo'] as const;

export type CarriedSkillName = (typeof CARRIED_SKILLS)[number];

/** True only for a name on the list, exactly: never a path, never another folder. */
export const isCarriedSkill = (name: unknown): name is CarriedSkillName =>
  typeof name === 'string' && (CARRIED_SKILLS as readonly string[]).includes(name);

/** What each one does, for the line that says it isn't installed. */
export const CARRIED_SKILL_GIST: Record<CarriedSkillName, string> = {
  'request-work': 'It reads your request against the project and proposes tickets.',
  sweep: 'It finds stale sessions, worktrees and caches, and removes only what is provably safe.',
  'decision-memo':
    'It drafts the question, the options and a recommendation, and posts them on the issue.',
};

/** `GET` → `CarriedSkillStatus[]`, one per name in `CARRIED_SKILLS`. Token required. */
export const CARRIED_SKILLS_PATH = '/api/skills/carried';

/**
 * `POST` → 201 `CarriedSkillInstalled`: copies `skills/<name>` (not its `eval/`) to
 * `~/.claude/skills/<name>`. 409 if a copy is there, unless the body says `{ "update": true }`
 * and that copy is `behind`: then the old one moves to `~/.claude/skill-backups/` first.
 * 400 for a name not in `CARRIED_SKILLS`.
 */
export const carriedSkillInstallPath = (name: CarriedSkillName): string =>
  `${CARRIED_SKILLS_PATH}/${name}/install`;

export interface CarriedSkillStatus {
  name: CarriedSkillName;
  /** True when Signal has its own copy of the skill and none is installed globally yet. */
  installable: boolean;
  /**
   * The global copy against Signal's (#101): `none` installed, `current`, or `behind` when a
   * file Signal carries is missing from it or differs. `unknown` when this Signal has no copy
   * of its own to compare with. A checkout older than the installed copy also reads `behind`,
   * so an update is offered, never made, and the old copy is kept.
   */
  installed: 'none' | 'current' | 'behind' | 'unknown';
  /** For `behind`: the files that differ, as paths inside the skill with `/`. */
  behind: string[];
}

export interface CarriedSkillInstalled {
  /** Where it went, with `/`. The skills collector picks it up from there. */
  path: string;
  /** On an update, where the copy it replaced was kept, with `/`; otherwise null. */
  keptAt: string | null;
}

/**
 * Run this where Signal isn't: in a checkout of chrischaps/Dashboard, it copies the folder
 * the way the button does (its `eval/` included, which does no harm).
 */
export const carriedSkillCommand = (name: CarriedSkillName): string =>
  `cp -r skills/${name} ~/.claude/skills/${name}`;
