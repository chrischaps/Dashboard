// --- Decision memos (#68) ------------------------------------------------------------------
//
// A memo is a comment on the issue it decides, posted by the `decision-memo` skill (Chris
// chose the issue over the Vault: every machine and agent sees it, beside the talk it settles).
// The first line of the comment is a marker, so it can be told from every other comment
// without trusting its wording. Issue focus shows the newest; the Board's Decide lane links it.

import type { Skill } from './actions.ts';

/** The skill's name, in every source: `global:decision-memo`, `repo:<id>:decision-memo`. */
export const DECISION_MEMO_SKILL = 'decision-memo';

/** The comment's first line. An HTML comment, so GitHub shows nothing of it. */
export const DECISION_MEMO_MARKER = '<!-- signal:decision-memo -->';

/** The newest memo on an issue, as `IssueDetail.memo` carries it. */
export interface DecisionMemo {
  /** The comment's markdown without the marker; render it, never inject it. */
  body: string;
  /** The comment on GitHub. */
  url: string;
  createdAt: string;
  /** How many memos the issue has had, this one included: a redraft says so. */
  drafts: number;
}

/**
 * The newest comment that starts with the marker, or null. A quoted marker deeper in a reply
 * doesn't count: only one the skill wrote, on the first line.
 */
export function findMemo(
  comments: readonly { body: string; url: string; createdAt: string }[],
): DecisionMemo | null {
  const memos = comments
    .filter((c) => c.body.trimStart().startsWith(DECISION_MEMO_MARKER))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const last = memos.at(-1);
  if (!last) return null;
  return {
    body: last.body.trimStart().slice(DECISION_MEMO_MARKER.length).trim(),
    url: last.url,
    createdAt: last.createdAt,
    drafts: memos.length,
  };
}

/**
 * The decision-memo skill a project would run: its own repo copy first, then the global one,
 * then a plugin's. Null when none is installed.
 */
export function decisionMemoSkill(
  skills: Record<string, Skill>,
  projectId: string | null,
): Skill | null {
  const all = Object.values(skills).filter(
    (s) => s.name === DECISION_MEMO_SKILL || s.name.endsWith(`:${DECISION_MEMO_SKILL}`),
  );
  const rank = (s: Skill) =>
    s.source === 'repo' ? (s.projectId === projectId ? 0 : 9) : s.source === 'global' ? 1 : 2;
  return all.filter((s) => rank(s) < 9).sort((a, b) => rank(a) - rank(b))[0] ?? null;
}
