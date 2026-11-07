import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const css = read('./phone.css');

/**
 * The declarations a selector gets inside `@media (max-width: 760px)` blocks of `source`, later
 * rules winning, as a browser would read one file. Flat rules only, which is all phone.css has.
 */
function phoneRule(source: string, selector: string): Record<string, string> {
  const flat = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Record<string, string> = {};
  for (const block of flat.matchAll(/@media \(max-width: 760px\) \{([\s\S]*?)\n\}/g)) {
    for (const [, sel, body] of block[1]!.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const names = sel!.split(',').map((s) => s.trim().replace(/\s+/g, ' '));
      if (!names.includes(selector)) continue;
      for (const decl of body!.split(';')) {
        const at = decl.indexOf(':');
        if (at > 0) out[decl.slice(0, at).trim()] = decl.slice(at + 1).trim();
      }
    }
  }
  return out;
}

describe('phone.css (#249)', () => {
  it('holds nothing outside a media query, so desktop layouts cannot change', () => {
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    let depth = 0;
    for (const m of withoutComments.matchAll(/@media[^{]*\{|\{|\}/g)) {
      if (m[0] === '}') depth -= 1;
      else {
        if (depth === 0) expect(m[0]).toMatch(/^@media \((max-width: 760px|hover: none)\)/);
        depth += 1;
      }
    }
    expect(depth).toBe(0);
  });

  // #296: on a phone the PR pane scrolled as a whole, so .prfocus-scroll grew to its content and
  // never scrolled, and its overscroll-behavior: contain stopped every swipe short of the pane.
  it('scrolls PR focus inside .prfocus-scroll, the box that keeps a swipe to itself', () => {
    const pr = read('../routes/project/pr/pr.css');
    expect(pr).toMatch(/\.prfocus-scroll \{[^}]*overscroll-behavior: contain/);
    // The pane holds still…
    expect(phoneRule(css, '.pshell-focus > .pane.prfocus').overflow).toBe('hidden');
    // …and the room passes down to the scroller: each box between them may shrink to fit.
    for (const box of ['.pane.prfocus .pane-body', '.pane.prfocus .pane-content']) {
      expect(phoneRule(css, box)).toMatchObject({ flex: '1', 'min-height': '0' });
    }
  });
});
