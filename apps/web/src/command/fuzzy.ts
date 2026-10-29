/**
 * The command bar's search (#25): forgiving, fast, and explainable. Every word typed must be
 * found in the label (or, worth less, in the keywords and hint), either whole or as letters in
 * order from the start of a word; words that name a number (`#557`) must appear whole. A few
 * filler words ("open", "go", "run") count when they match and are ignored when they don't, so
 * "open thecapitol vault" and "capitol vault" find the same thing, and "run sweep" finds Sweep.
 */

/** Where a word was found and how well: `at` are indices into the text that matched. */
export interface FuzzyHit {
  score: number;
  at: number[];
}

const FILLER = new Set([
  'open',
  'go',
  'to',
  'the',
  'a',
  'an',
  'on',
  'in',
  'show',
  'jump',
  'for',
  'run',
  'do',
]);

const BOUNDARY = /[\s/·:#_\-.()[\]]/;

/** The start of a word: after a separator, or a capital after a lowercase letter. */
const isBoundary = (text: string, i: number): boolean => {
  if (i === 0) return true;
  const prev = text[i - 1]!;
  if (BOUNDARY.test(prev)) return true;
  const ch = text[i]!;
  return prev === prev.toLowerCase() && ch !== ch.toLowerCase() && ch === ch.toUpperCase();
};

const span = (from: number, n: number): number[] => Array.from({ length: n }, (_, k) => from + k);

/** True when `t` (lowercase) is a subsequence of `s` from `from` on. */
const follows = (t: string, s: string, from: number): boolean => {
  let j = from;
  for (const ch of t) {
    j = s.indexOf(ch, j);
    if (j < 0) return false;
    j += 1;
  }
  return true;
};

/** One word against one text; null when it isn't there. Case is ignored. */
export function fuzzy(word: string, text: string): FuzzyHit | null {
  const t = word.toLowerCase();
  if (!t) return { score: 0, at: [] };
  const s = text.toLowerCase();

  // Whole: best at the start of a word, better still at the start of the text.
  let first = s.indexOf(t);
  if (first >= 0) {
    for (let i = first; i >= 0; i = s.indexOf(t, i + 1)) {
      if (isBoundary(text, i)) {
        first = i;
        break;
      }
    }
    const score = 10 * t.length + (isBoundary(text, first) ? 8 : 0) + (first === 0 ? 4 : 0);
    return { score, at: span(first, t.length) };
  }
  // Numbers are names (`#557`), not letters to scatter.
  if (/\d/.test(t)) return null;

  // Letters in order, preferring runs and word starts.
  const at: number[] = [];
  let score = 0;
  let prev = -2;
  for (let k = 0; k < t.length; k++) {
    const ch = t[k]!;
    let i = s.indexOf(ch, prev + 1);
    if (i < 0) return null;
    if (i !== prev + 1) {
      // Jump to a word start for this letter when the rest still fits after it.
      for (let j = i; j >= 0; j = s.indexOf(ch, j + 1)) {
        if (isBoundary(text, j)) {
          if (follows(t.slice(k + 1), s, j + 1)) i = j;
          break;
        }
      }
    }
    score += i === prev + 1 ? 5 : isBoundary(text, i) ? 4 : 1;
    at.push(i);
    prev = i;
  }
  // Too scattered to mean anything ("an" in every long title): a scattered match starts a word.
  // and stays close together ("vault" isn't the v, a, u, l, t of a long sentence).
  const spread = at[at.length - 1]! - at[0]! + 1;
  if (!isBoundary(text, at[0]!) || score < t.length * 2.5 || spread > t.length * 2 + 6) return null;
  return { score, at };
}

/** What the ranker reads off an item. */
export interface Searchable {
  label: string;
  /** Matched for score only, worth less than the label: keywords, the hint. */
  more?: readonly (string | undefined)[];
}

export interface Ranked<T> {
  item: T;
  score: number;
  /** Indices into the label to mark. */
  at: number[];
}

/** Splits what was typed into words. */
export const words = (query: string): string[] => query.trim().split(/\s+/).filter(Boolean);

/**
 * The items every word matches, best first. `boost` adds to an item's score (recent, here);
 * ties keep the order the items came in.
 */
export function rank<T>(
  items: readonly T[],
  query: string,
  read: (item: T) => Searchable,
  boost: (item: T) => number = () => 0,
): Ranked<T>[] {
  const ws = words(query);
  if (ws.length === 0) return items.map((item) => ({ item, score: boost(item), at: [] }));
  const required = ws.filter((w) => !FILLER.has(w.toLowerCase()));
  const optional = ws.filter((w) => FILLER.has(w.toLowerCase()));
  // A query of only filler words ("open") still has to match something.
  const must = required.length > 0 ? required : optional;
  const may = required.length > 0 ? optional : [];

  const out: { r: Ranked<T>; i: number }[] = [];
  items.forEach((item, i) => {
    const { label, more = [] } = read(item);
    let score = 0;
    const at = new Set<number>();
    const one = (w: string): boolean => {
      const hit = fuzzy(w, label);
      if (hit) {
        score += hit.score;
        hit.at.forEach((x) => at.add(x));
        return true;
      }
      let best = 0;
      for (const m of more) {
        const h = m ? fuzzy(w, m) : null;
        if (h && h.score > best) best = h.score;
      }
      score += best * 0.6;
      return best > 0;
    };
    for (const w of must) if (!one(w)) return;
    for (const w of may) one(w);
    // Shorter labels win ties: "Open Soba" over "Open Soba · Worktrees" for "soba".
    score += boost(item) - label.length * 0.01;
    out.push({ r: { item, score, at: [...at].sort((a, b) => a - b) }, i });
  });
  return out.sort((a, b) => b.r.score - a.r.score || a.i - b.i).map((x) => x.r);
}

/** A label cut at the matched indices: `[{ text, hit }]`, for drawing marks. */
export function marks(label: string, at: readonly number[]): { text: string; hit: boolean }[] {
  const on = new Set(at);
  const out: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < label.length; i++) {
    const hit = on.has(i);
    const last = out[out.length - 1];
    if (last && last.hit === hit) last.text += label[i];
    else out.push({ text: label[i]!, hit });
  }
  return out;
}
