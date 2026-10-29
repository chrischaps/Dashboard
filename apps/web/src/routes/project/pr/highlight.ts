/**
 * Syntax colour for one diff line (#79), in the Glass code tokens (`--code-*`). A line at a
 * time, with no state carried between lines: a diff shows fragments, so a block comment or a
 * template string that opened in a hunk above is drawn as code. Good enough to read by, and
 * cheap enough to run on every line that scrolls into view.
 */

export type Tone = 'kw' | 'str' | 'com' | 'num' | 'fn' | null;
export type Token = [tone: Tone, text: string];

interface Lang {
  keywords: Set<string>;
  /** Line comment openers. */
  comment: string[];
}

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));

const C_LIKE: Lang = {
  keywords: words(`
    import export from as default const let var function return if else for while do switch
    case break continue new class extends implements interface type enum public private
    protected static readonly async await yield try catch finally throw typeof instanceof in
    of void null undefined true false this super satisfies keyof declare namespace module
    fn pub mut impl struct trait use mod match loop where self Self crate move ref dyn unsafe
    package func go defer chan map range select struct int string bool`),
  comment: ['//'],
};

const HASH: Lang = {
  keywords: words(`
    def class return if elif else for while in not and or is import from as with try except
    finally raise pass break continue lambda yield None True False self func var const extends
    signal export onready tool static match enum await preload class_name null true false
    then fi do done case esac function local`),
  comment: ['#'],
};

const DATA: Lang = { keywords: words('true false null yes no'), comment: ['#'] };
const PLAIN: Lang = { keywords: new Set(), comment: [] };

const BY_EXT: Record<string, Lang> = {
  ts: C_LIKE,
  tsx: C_LIKE,
  js: C_LIKE,
  jsx: C_LIKE,
  mjs: C_LIKE,
  cjs: C_LIKE,
  rs: C_LIKE,
  go: C_LIKE,
  c: C_LIKE,
  h: C_LIKE,
  cc: C_LIKE,
  cpp: C_LIKE,
  cs: C_LIKE,
  java: C_LIKE,
  kt: C_LIKE,
  swift: C_LIKE,
  css: { keywords: new Set(), comment: [] },
  json: DATA,
  py: HASH,
  gd: HASH,
  sh: HASH,
  bash: HASH,
  rb: HASH,
  yaml: DATA,
  yml: DATA,
  toml: DATA,
  conf: DATA,
  ini: DATA,
};

export function langOf(path: string): Lang {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return BY_EXT[ext] ?? PLAIN;
}

const WORD = /[A-Za-z_$][\w$]*/y;
const NUMBER = /(?:0x[\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)\b/y;

/** One line as coloured runs; joined, they're the line exactly. */
export function tokenize(line: string, lang: Lang): Token[] {
  if (lang === PLAIN || line.length > 400) return [[null, line]];
  const out: Token[] = [];
  let plain = '';
  const flush = () => {
    if (plain) out.push([null, plain]);
    plain = '';
  };
  let i = 0;
  while (i < line.length) {
    const ch = line[i]!;
    if (lang.comment.some((c) => line.startsWith(c, i))) {
      flush();
      out.push(['com', line.slice(i)]);
      return out;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < line.length && line[j] !== ch) j += line[j] === '\\' ? 2 : 1;
      flush();
      out.push(['str', line.slice(i, j + 1)]);
      i = j + 1;
      continue;
    }
    WORD.lastIndex = i;
    const w = WORD.exec(line);
    if (w) {
      const text = w[0];
      const end = i + text.length;
      if (lang.keywords.has(text)) {
        flush();
        out.push(['kw', text]);
      } else if (line[end] === '(') {
        flush();
        out.push(['fn', text]);
      } else plain += text;
      i = end;
      continue;
    }
    NUMBER.lastIndex = i;
    const n = /[\w$]/.test(line[i - 1] ?? '') ? null : NUMBER.exec(line);
    if (n) {
      flush();
      out.push(['num', n[0]]);
      i += n[0].length;
      continue;
    }
    plain += ch;
    i++;
  }
  flush();
  return out;
}
