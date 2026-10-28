/**
 * GitHub issue markdown, parsed into a small tree that React renders (#17). There is no HTML
 * string anywhere: every piece of text ends up a React text node, so nothing in a body can
 * become markup. Raw HTML in a body is shown as text, except a few harmless wrappers
 * (`<details>`, `<sub>`, `<br>`…) whose tags are dropped and an HTML comment, which is dropped
 * whole (issue templates are full of them). Links keep only http(s) and mailto targets, and
 * images become links: a body can't make the page fetch anything.
 *
 * Covered: ATX and setext headings, paragraphs (a single newline is a line break, as on
 * GitHub), fenced and indented code, block quotes, nested bullet and numbered lists, task
 * items, GFM tables, rules; inline code, strong, emphasis, strikethrough, links, autolinks,
 * `#N` issue references and, for Vault notes (#20), Obsidian `[[wiki links]]`.
 */

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'strong' | 'em' | 'del'; c: Inline[] }
  | { t: 'link'; href: string; c: Inline[] }
  | { t: 'issue'; n: number }
  | WikiLink
  | { t: 'br' };

/**
 * An Obsidian `[[Target]]`, `[[Target|label]]`, `[[Target#heading]]` or `![[embed]]` (#20).
 * GitHub has no such thing, so the issue view shows `raw` as written; the Vault preview
 * resolves `target` (the same ref the daemon's index keeps) to a note and links it.
 */
export interface WikiLink {
  t: 'wiki';
  /** The note it names: no `|label`, no `#heading`, no `.md`. */
  target: string;
  heading: string;
  /** What to show: the `|label`, else the target (and heading). */
  label: string;
  embed: boolean;
  raw: string;
}

export type Align = 'left' | 'center' | 'right' | null;

export type Block =
  | { t: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; c: Inline[] }
  | { t: 'para'; c: Inline[] }
  | { t: 'code'; lang: string; v: string }
  | { t: 'quote'; c: Block[] }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { t: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { t: 'rule' };

export interface ListItem {
  /** null for a plain item; true or false for `- [x]` / `- [ ]`. */
  task: boolean | null;
  c: Block[];
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(\s+|$)/;
const TABLE_DELIM = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

export function parseMarkdown(source: string): Block[] {
  const text = source.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?(-->|$)/g, '');
  return blocks(text.split('\n'));
}

function blocks(lines: string[]): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1]!;
      const body: string[] = [];
      i++;
      while (
        i < lines.length &&
        !new RegExp(`^ {0,3}${mark[0]}{${mark.length},}\\s*$`).test(lines[i]!)
      )
        body.push(lines[i++]!);
      i++; // the closing fence (or the end)
      out.push({ t: 'code', lang: fence[2] ?? '', v: body.join('\n') });
      continue;
    }

    if (/^( {4}|\t)/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && (/^( {4}|\t)/.test(lines[i]!) || !lines[i]!.trim()))
        body.push(lines[i++]!.replace(/^( {4}|\t)/, ''));
      while (body.length && !body[body.length - 1]!.trim()) body.pop();
      out.push({ t: 'code', lang: '', v: body.join('\n') });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6;
      out.push({ t: 'heading', level, c: inlines(heading[2] ?? '') });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      out.push({ t: 'rule' });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && lines[i]!.trim() && (QUOTE.test(lines[i]!) || body.length))
        body.push(lines[i++]!.replace(QUOTE, ''));
      out.push({ t: 'quote', c: blocks(body) });
      continue;
    }

    if (ITEM.test(line)) {
      const [list, next] = parseList(lines, i);
      out.push(list);
      i = next;
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && TABLE_DELIM.test(lines[i + 1]!)) {
      const head = cells(line);
      const align = cells(lines[i + 1]!).map(alignOf);
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes('|')) {
        const row = cells(lines[i++]!);
        rows.push(head.map((_, k) => inlines(row[k] ?? '')));
      }
      out.push({ t: 'table', align, head: head.map((h) => inlines(h)), rows });
      continue;
    }

    // A paragraph runs until a blank line or the start of another block.
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim()) {
      const l = lines[i]!;
      if (para.length) {
        if (/^ {0,3}=+\s*$/.test(l) || /^ {0,3}-+\s*$/.test(l)) {
          out.push({
            t: 'heading',
            level: l.trim()[0] === '=' ? 1 : 2,
            c: inlines(para.join('\n')),
          });
          para.length = 0;
          i++;
          break;
        }
        if (FENCE.test(l) || HEADING.test(l) || RULE.test(l) || QUOTE.test(l) || ITEM.test(l))
          break;
      }
      para.push(l.trim());
      i++;
    }
    if (para.length) out.push({ t: 'para', c: inlines(para.join('\n')) });
  }
  return out;
}

/** A list starting at `lines[from]`; returns it and the index of the first line after it. */
function parseList(lines: string[], from: number): [Block, number] {
  const first = ITEM.exec(lines[from]!)!;
  const ordered = /\d/.test(first[2]!);
  const start = ordered ? parseInt(first[2]!, 10) : 1;
  const items: ListItem[] = [];
  let i = from;
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]!);
    if (!m || /\d/.test(m[2]!) !== ordered) break;
    const indent = m[0].length;
    const body = [lines[i]!.slice(indent)];
    i++;
    // The item's own lines: indented past its marker, lazy continuations, or blanks between.
    while (i < lines.length) {
      const l = lines[i]!;
      if (!l.trim()) {
        const next = lines[i + 1];
        if (next !== undefined && next.trim() && leading(next) >= indent) {
          body.push('');
          i++;
          continue;
        }
        break;
      }
      if (leading(l) >= indent) body.push(l.slice(indent));
      else if (ITEM.test(l) || FENCE.test(l) || HEADING.test(l) || QUOTE.test(l) || RULE.test(l))
        break;
      else body.push(l.trim());
      i++;
    }
    let task: boolean | null = null;
    const box = /^\[([ xX])\]\s+/.exec(body[0]!);
    if (box) {
      task = box[1] !== ' ';
      body[0] = body[0]!.slice(box[0].length);
    }
    items.push({ task, c: blocks(body) });
    // A blank line between items keeps the list going.
    if (i < lines.length && !lines[i]!.trim() && ITEM.test(lines[i + 1] ?? '')) i++;
  }
  return [{ t: 'list', ordered, start, items }, i];
}

const leading = (s: string) => s.length - s.trimStart().length;

function cells(row: string): string[] {
  const trimmed = row
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '');
  return trimmed.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

function alignOf(delim: string): Align {
  const l = delim.startsWith(':');
  const r = delim.endsWith(':');
  return l && r ? 'center' : r ? 'right' : l ? 'left' : null;
}

// --- Inline -----------------------------------------------------------------------------

/** Tags dropped (their text kept): wrappers that change nothing worth drawing here. */
const DROPPED_TAG =
  /^<\/?(details|summary|sub|sup|kbd|b|i|u|em|strong|p|div|span|ins|small|picture|source)\b[^>]*>/i;
const BR_TAG = /^<br\s*\/?>/i;
const ESCAPABLE = /^\\([!-/:-@[-`{-~])/;
const URL = /^https?:\/\/[^\s<]+/;

/** A link target the page may follow: web and mail only, never javascript:, data: or files. */
export function safeHref(raw: string): string | null {
  const href = raw.trim().replace(/^<|>$/g, '');
  return /^(https?:\/\/|mailto:)/i.test(href) ? href : null;
}

export function inlines(src: string): Inline[] {
  const out: Inline[] = [];
  let text = '';
  const flush = () => {
    if (text) out.push({ t: 'text', v: text });
    text = '';
  };
  const push = (node: Inline) => {
    flush();
    out.push(node);
  };

  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    const ch = src[i]!;
    const prev = i > 0 ? src[i - 1]! : ' ';

    const esc = ESCAPABLE.exec(rest);
    if (esc) {
      text += esc[1];
      i += 2;
      continue;
    }

    if (ch === '\n') {
      push({ t: 'br' });
      i++;
      continue;
    }

    if (ch === '`') {
      const run = /^`+/.exec(rest)![0];
      const close = src.indexOf(run, i + run.length);
      if (close > 0) {
        push({
          t: 'code',
          v:
            src
              .slice(i + run.length, close)
              .replace(/\n/g, ' ')
              .trim() || ' ',
        });
        i = close + run.length;
        continue;
      }
      text += run;
      i += run.length;
      continue;
    }

    if (ch === '<') {
      const br = BR_TAG.exec(rest);
      if (br) {
        push({ t: 'br' });
        i += br[0].length;
        continue;
      }
      const tag = DROPPED_TAG.exec(rest);
      if (tag) {
        i += tag[0].length;
        continue;
      }
      const auto = /^<((?:https?:\/\/|mailto:)[^\s>]+)>/i.exec(rest);
      if (auto) {
        push({
          t: 'link',
          href: auto[1]!,
          c: [{ t: 'text', v: auto[1]!.replace(/^mailto:/i, '') }],
        });
        i += auto[0].length;
        continue;
      }
    }

    // [[wiki]] and ![[embed]] (Obsidian); an embed is shown as a link, never loaded.
    if ((ch === '[' && src[i + 1] === '[') || (ch === '!' && src.startsWith('[[', i + 1))) {
      const wiki = wikiAt(rest);
      if (wiki) {
        push(wiki);
        i += wiki.raw.length;
        continue;
      }
    }

    // [text](url) and ![alt](url); an image is shown as a link to it, never loaded.
    if (ch === '[' || (ch === '!' && src[i + 1] === '[')) {
      const image = ch === '!';
      const link = linkAt(src, image ? i + 1 : i);
      if (link) {
        const href = safeHref(link.href);
        const label = image
          ? [{ t: 'text' as const, v: `image: ${link.label || 'untitled'}` }]
          : inlines(link.label);
        if (href) push({ t: 'link', href, c: label });
        else out.push(...(flush(), label));
        i = link.end;
        continue;
      }
    }

    if (ch === 'h' && !/\w/.test(prev)) {
      const url = URL.exec(rest);
      if (url) {
        const href = url[0].replace(/[.,:;!?'")\]]+$/, '');
        push({ t: 'link', href, c: [{ t: 'text', v: href }] });
        i += href.length;
        continue;
      }
    }

    if (ch === '#' && !/[\w&/]/.test(prev)) {
      const ref = /^#(\d+)(?![\w-])/.exec(rest);
      if (ref) {
        push({ t: 'issue', n: Number(ref[1]) });
        i += ref[0].length;
        continue;
      }
    }

    // Emphasis: **strong**, __strong__, *em*, _em_, ~~del~~. The opener must touch a word and
    // `_` must sit at a word edge, so snake_case and 2 * 3 * 4 stay as written.
    const emph = emphasisAt(src, i, prev);
    if (emph) {
      push({ t: emph.kind, c: inlines(emph.inner) });
      i = emph.end;
      continue;
    }

    text += ch;
    i++;
  }
  flush();
  return out;
}

function wikiAt(rest: string): WikiLink | null {
  const m = /^(!?)\[\[([^\]\n]+?)\]\]/.exec(rest);
  if (!m) return null;
  const inner = m[2]!;
  const bar = inner.indexOf('|');
  const ref = bar < 0 ? inner : inner.slice(0, bar);
  const hash = ref.indexOf('#');
  const target = (hash < 0 ? ref : ref.slice(0, hash)).trim().replace(/\.md$/i, '');
  const heading = hash < 0 ? '' : ref.slice(hash + 1).trim();
  if (!target) return null;
  const alias = bar < 0 ? '' : inner.slice(bar + 1).trim();
  return {
    t: 'wiki',
    target,
    heading,
    label: alias || (heading ? `${target} › ${heading}` : target),
    embed: m[1] === '!',
    raw: m[0],
  };
}

function linkAt(src: string, at: number): { label: string; href: string; end: number } | null {
  let depth = 0;
  let k = at;
  for (; k < src.length; k++) {
    if (src[k] === '\\') k++;
    else if (src[k] === '[') depth++;
    else if (src[k] === ']' && --depth === 0) break;
  }
  if (k >= src.length || src[k + 1] !== '(') return null;
  const m = /^\(\s*(<[^>]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+"[^"]*")?\s*\)/.exec(
    src.slice(k + 1),
  );
  if (!m) return null;
  return { label: src.slice(at + 1, k), href: m[1]!, end: k + 1 + m[0].length };
}

function emphasisAt(
  src: string,
  i: number,
  prev: string,
): { kind: 'strong' | 'em' | 'del'; inner: string; end: number } | null {
  const rest = src.slice(i);
  const delim = /^(\*\*|__|~~|\*|_)/.exec(rest)?.[1];
  if (!delim) return null;
  const after = src[i + delim.length];
  if (!after || /\s/.test(after)) return null;
  if (delim[0] === '_' && /\w/.test(prev)) return null;
  let from = i + delim.length + 1;
  for (;;) {
    const close = src.indexOf(delim, from);
    if (close < 0) return null;
    const before: string = src[close - 1]!;
    const next: string = src[close + delim.length] ?? ' ';
    const doubled = delim.length === 1 && next === delim; // `*` that's half of a `**`
    if (!/\s/.test(before) && !doubled && !(delim[0] === '_' && /\w/.test(next))) {
      const kind = delim === '~~' ? 'del' : delim.length === 2 ? 'strong' : 'em';
      return { kind, inner: src.slice(i + delim.length, close), end: close + delim.length };
    }
    from = close + (doubled ? 2 : 1);
  }
}
