import { useEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { skillCommand, skillLabel, type CarriedSkillName, type Skill } from '@signal/shared';
import { useSignal } from '../../store/signal';
import { Pane } from '../../ui/Pane';
import { LAUNCH_LIVE, openLaunch } from '../launch';
import {
  openSkillRun,
  runsAsPanel,
  skillAsksFirst,
  skillRunMark,
  useSkillRunStore,
  type SkillRunMark,
} from '../runs/skillRun';
import { CarriedSkillNote } from './InstallSkill';
import { dockFor, skillGist, skillGlyph, skillOrigin } from './model';
import '../actions.css';

const SOON = 'running arrives with #22 · results as panels with #26';

/**
 * The skills Signal carries whose button is the Field's (#156). Request Work has its own
 * button, and the decision memo acts on an issue, so each says so where it's used instead.
 */
const FIELD_CARRIED: CarriedSkillName[] = ['sweep'];

/**
 * The skills dock (DESIGN.md §4, §8, #24): the skills Claude Code would offer here, one click
 * away. On the Field it's a pane in the side column with the global and plugin skills; in a
 * project it's a strip on the tab bar that adds the project's own. Skills with a `dashboard:`
 * block, and global and repo skills, are buttons; plugin skills wait behind "more".
 *
 * A click opens the launch slot with the skill picked (actions/seams.tsx). Until #22 that slot
 * says so, and the dock says it too.
 */
export function SkillDock({ projectId }: { projectId: string | null }) {
  const skills = useSignal((s) => s.state.skills);
  const dock = useMemo(() => dockFor(skills, projectId), [skills, projectId]);
  const [open, setOpen] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const total = dock.featured.length + dock.more.length;
  const launch = (skill: Skill) =>
    runsAsPanel(skill) // #26: a JSON result runs here and comes back as its panel.
      ? openSkillRun({ skillId: skill.id, projectId, runId: null })
      : openLaunch({ projectId, issues: [], skillId: skill.id, from: 'dock' });

  const buttons = (
    <>
      <ul className="act-dock-row" aria-label="Skills">
        {dock.featured.map((s) => (
          <li key={s.id}>
            <SkillButton skill={s} onClick={() => launch(s)} />
          </li>
        ))}
        {dock.more.length > 0 && (
          <li>
            <button
              type="button"
              className="act-more"
              aria-expanded={open}
              aria-controls={`act-more-${projectId ?? 'field'}`}
              onClick={() => setOpen((o) => !o)}
            >
              {open ? 'fewer' : `+${dock.more.length} more`}
            </button>
          </li>
        )}
      </ul>
      {open && (
        <div className="act-dock-more" id={`act-more-${projectId ?? 'field'}`}>
          {byPlugin(dock.more).map(([plugin, skills]) => (
            <section key={plugin} className="act-plugin" aria-label={`From the ${plugin} plugin`}>
              <h4 className="label act-plugin-name">{plugin}</h4>
              <ul className="act-dock-row">
                {skills.map((s) => (
                  <li key={s.id}>
                    <SkillButton skill={s} small onClick={() => launch(s)} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );

  if (projectId === null) {
    return (
      <Pane
        title="Skills"
        meta={LAUNCH_LIVE ? 'global · one click' : SOON}
        count={total}
        countLabel="skills"
        className="act-dock act-dock-field"
      >
        {total === 0 ? <p className="label">no skills found in ~/.claude/skills yet</p> : buttons}
        {/* #156: Sweep lives here; on a fresh machine it isn't installed yet, so say so. */}
        {FIELD_CARRIED.map((name) => (
          <CarriedSkillNote
            key={name}
            name={name}
            skill={dock.featured.find((s) => s.name === name) ?? null}
            compact
          />
        ))}
      </Pane>
    );
  }
  if (total === 0) return null;
  return (
    <div
      className="act-dock act-dock-bar"
      ref={bar}
      role="group"
      aria-label="Skills for this project"
    >
      {open && <Dismiss within={bar} onDismiss={() => setOpen(false)} />}
      <span className="label act-dock-label" title={LAUNCH_LIVE ? undefined : SOON}>
        skills
      </span>
      {buttons}
    </div>
  );
}

function SkillButton({
  skill,
  small,
  onClick,
}: {
  skill: Skill;
  small?: boolean;
  onClick: () => void;
}) {
  const { glyph, monogram } = skillGlyph(skill);
  const gist = skillGist(skill);
  const mark = useRunMark(skill);
  const title = [
    `${skillCommand(skill)} · ${skillOrigin(skill)}`,
    mark && MARK_SAYS[mark],
    gist,
    skill.problem && `note: ${skill.problem}`,
    !LAUNCH_LIVE && SOON,
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <button
      type="button"
      className="act-skill"
      data-small={small || undefined}
      data-source={skill.source}
      data-dashboard={skill.dashboard ? true : undefined}
      data-problem={skill.problem ? true : undefined}
      data-run={mark ?? undefined}
      title={title}
      onClick={onClick}
    >
      <span className="act-glyph" data-monogram={monogram || undefined} aria-hidden="true">
        {glyph}
      </span>
      <span className="act-skill-label">
        {/* Under its plugin's heading, a plugin skill needs only its own name. */}
        {small && !skill.dashboard ? skill.name.split(':').pop() : skillLabel(skill)}
        {/* A form follows this click, or the skill runs straight away (#73). */}
        {skillAsksFirst(skill) && '…'}
      </span>
      {skill.source === 'repo' && <span className="act-skill-tag">repo</span>}
      {mark && <span className="act-run-mark" aria-label={MARK_SAYS[mark]} />}
    </button>
  );
}

const MARK_SAYS: Record<SkillRunMark, string> = {
  running: 'running now: a click shows it, it won’t start another',
  ready: 'finished while you were away: a click shows the answer',
  failed: 'failed while you were away: a click shows why',
};

/** Whether a panel skill is running, or has an answer waiting (#98). */
function useRunMark(skill: Skill): SkillRunMark | null {
  const runs = useSignal((s) => s.state.runs);
  const seen = useSkillRunStore((s) => s.seen);
  return runsAsPanel(skill) ? (skillRunMark(runs, skill.id, seen)?.mark ?? null) : null;
}

/** Plugin skills under their plugin's name, plugins in the order their skills came. */
function byPlugin(skills: Skill[]): [string, Skill[]][] {
  const groups = new Map<string, Skill[]>();
  for (const s of skills) {
    const plugin = s.name.split(':')[0]!;
    groups.set(plugin, [...(groups.get(plugin) ?? []), s]);
  }
  return [...groups];
}

/**
 * While the project dock's dropdown is open: Esc closes it (caught before the shell's own Esc,
 * which would close the project), and so does a press outside it.
 */
function Dismiss({
  within,
  onDismiss,
}: {
  within: RefObject<HTMLElement | null>;
  onDismiss: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      onDismiss();
    };
    const onPointer = (e: PointerEvent) => {
      if (!within.current?.contains(e.target as Node)) onDismiss();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  }, [within, onDismiss]);
  return null;
}
