import { BuildNotice } from '../ui/BuildNotice';
import type { SkillPanelProps } from './seams';

/**
 * The result panel for a skill that has none of its own (#24's fallback for #26): the JSON,
 * indented, as text. It never renders the result as markup.
 */
export function JsonPanel({ run, skill, result }: SkillPanelProps) {
  const name = skill?.name ?? run.skillId ?? 'this skill';
  return (
    <section className="act-json" aria-label={`Result of ${name}`}>
      <p className="label">raw result · {name} has no panel of its own</p>
      {/* #126: a missing panel is often a stale build; say so when it is. */}
      <BuildNotice where="panel" />
      <pre>{result === undefined ? 'no result' : JSON.stringify(result, null, 2)}</pre>
    </section>
  );
}
