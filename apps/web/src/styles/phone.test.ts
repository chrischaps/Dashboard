import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(fileURLToPath(new URL('./phone.css', import.meta.url)), 'utf8');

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
});
