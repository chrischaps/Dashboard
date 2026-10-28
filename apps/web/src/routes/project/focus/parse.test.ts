import { describe, expect, it } from 'vitest';
import { inlines, parseMarkdown, safeHref, type Block, type Inline } from './parse';

/** The text of a tree, for checks that don't care about shape. */
const plain = (c: Inline[]): string =>
  c
    .map((n) =>
      n.t === 'text' || n.t === 'code'
        ? n.v
        : n.t === 'br'
          ? '\n'
          : n.t === 'issue'
            ? `#${n.n}`
            : n.t === 'wiki'
              ? n.raw
              : plain(n.c),
    )
    .join('');

describe('inlines', () => {
  it('reads Obsidian wiki links: targets, labels, headings and embeds (#20)', () => {
    expect(inlines('See [[About Chris|me]], [[Plan.md#Goals]] and ![[Sketch]].')).toEqual([
      { t: 'text', v: 'See ' },
      {
        t: 'wiki',
        target: 'About Chris',
        heading: '',
        label: 'me',
        embed: false,
        raw: '[[About Chris|me]]',
      },
      { t: 'text', v: ', ' },
      {
        t: 'wiki',
        target: 'Plan',
        heading: 'Goals',
        label: 'Plan › Goals',
        embed: false,
        raw: '[[Plan.md#Goals]]',
      },
      { t: 'text', v: ' and ' },
      {
        t: 'wiki',
        target: 'Sketch',
        heading: '',
        label: 'Sketch',
        embed: true,
        raw: '![[Sketch]]',
      },
      { t: 'text', v: '.' },
    ]);
    // Not a wiki link: empty, a heading alone, split over lines, or inside code.
    const not = '[[]] [[#Top]] [[a\nb]] `[[x]]`';
    expect(inlines(not).some((n) => n.t === 'wiki')).toBe(false);
    expect(plain(inlines(not))).toBe('[[]] [[#Top]] [[a\nb]] [[x]]');
    expect(inlines('[[#Top]]').some((n) => n.t === 'wiki')).toBe(false);
    expect(inlines('**[[Bold link]]**')).toEqual([
      {
        t: 'strong',
        c: [
          {
            t: 'wiki',
            target: 'Bold link',
            heading: '',
            label: 'Bold link',
            embed: false,
            raw: '[[Bold link]]',
          },
        ],
      },
    ]);
  });

  it('reads strong, emphasis, strikethrough and code', () => {
    expect(inlines('**The limit.** is *grass*, ~~not~~ `fiber`')).toEqual([
      { t: 'strong', c: [{ t: 'text', v: 'The limit.' }] },
      { t: 'text', v: ' is ' },
      { t: 'em', c: [{ t: 'text', v: 'grass' }] },
      { t: 'text', v: ', ' },
      { t: 'del', c: [{ t: 'text', v: 'not' }] },
      { t: 'text', v: ' ' },
      { t: 'code', v: 'fiber' },
    ]);
  });

  it('leaves snake_case, lone stars and arithmetic alone', () => {
    expect(plain(inlines('a_steering_player 2 * 3 * 4'))).toBe('a_steering_player 2 * 3 * 4');
    expect(inlines('a_steering_player')).toEqual([{ t: 'text', v: 'a_steering_player' }]);
  });

  it('turns #N into an issue reference, but not inside words or anchors', () => {
    expect(inlines('From #542, (#555 question 2)')).toEqual([
      { t: 'text', v: 'From ' },
      { t: 'issue', n: 542 },
      { t: 'text', v: ', (' },
      { t: 'issue', n: 555 },
      { t: 'text', v: ' question 2)' },
    ]);
    expect(inlines('a#1 and #12abc and &#39;')).toEqual([
      { t: 'text', v: 'a#1 and #12abc and &#39;' },
    ]);
  });

  it('keeps only web and mail links', () => {
    expect(inlines('[docs](https://x.dev/a_(b)) [bad](javascript:alert(1))')).toEqual([
      { t: 'link', href: 'https://x.dev/a_(b)', c: [{ t: 'text', v: 'docs' }] },
      { t: 'text', v: ' ' },
      { t: 'text', v: 'bad' },
    ]);
    expect(safeHref('JaVaScRiPt:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,<b>')).toBeNull();
    expect(safeHref('mailto:a@b.c')).toBe('mailto:a@b.c');
  });

  it('autolinks bare URLs without their trailing punctuation', () => {
    expect(inlines('see https://github.com/a/b/pull/3.')).toEqual([
      { t: 'text', v: 'see ' },
      {
        t: 'link',
        href: 'https://github.com/a/b/pull/3',
        c: [{ t: 'text', v: 'https://github.com/a/b/pull/3' }],
      },
      { t: 'text', v: '.' },
    ]);
  });

  it('shows an image as a link to it, never as an image', () => {
    expect(inlines('![the grass](https://u/x.png)')).toEqual([
      { t: 'link', href: 'https://u/x.png', c: [{ t: 'text', v: 'image: the grass' }] },
    ]);
  });

  it('shows raw HTML as text, dropping only harmless wrappers', () => {
    expect(inlines('<script>alert(1)</script> <img src=x onerror=y> <sub>tiny</sub><br>')).toEqual([
      { t: 'text', v: '<script>alert(1)</script> <img src=x onerror=y> tiny' },
      { t: 'br' },
    ]);
  });

  it('takes a backslash escape literally', () => {
    expect(inlines('\\*not em\\* \\#5')).toEqual([{ t: 'text', v: '*not em* #5' }]);
  });
});

describe('parseMarkdown', () => {
  it('reads headings, paragraphs with GitHub line breaks, rules and quotes', () => {
    const out = parseMarkdown(
      '# Title\n\nline one\nline two\n\n---\n\n> quoted\n> more\n\nSetext\n===',
    );
    expect(out.map((b) => b.t)).toEqual(['heading', 'para', 'rule', 'quote', 'heading']);
    expect(out[1]).toEqual({
      t: 'para',
      c: [{ t: 'text', v: 'line one' }, { t: 'br' }, { t: 'text', v: 'line two' }],
    });
    expect((out[3] as Extract<Block, { t: 'quote' }>).c).toHaveLength(1);
  });

  it('keeps code fences verbatim, markdown and all', () => {
    expect(parseMarkdown('```rust\nlet a = **b**;\n<script>\n```\nafter')).toEqual([
      { t: 'code', lang: 'rust', v: 'let a = **b**;\n<script>' },
      { t: 'para', c: [{ t: 'text', v: 'after' }] },
    ]);
  });

  it('reads nested lists and task items', () => {
    const [list] = parseMarkdown('- [x] done\n- [ ] todo\n  - nested\n  - again\n- plain');
    expect(list).toMatchObject({ t: 'list', ordered: false });
    const items = (list as Extract<Block, { t: 'list' }>).items;
    expect(items.map((i) => i.task)).toEqual([true, false, null]);
    expect(items[1]!.c[1]).toMatchObject({ t: 'list', items: [{}, {}] });
  });

  it('reads numbered lists from their first number', () => {
    expect(parseMarkdown('3. three\n4. four')[0]).toMatchObject({
      t: 'list',
      ordered: true,
      start: 3,
    });
  });

  it('reads GFM tables with alignment', () => {
    const [table] = parseMarkdown('| a | b |\n|:--|--:|\n| 1 | `x\\|y` |\n| 2 |');
    expect(table).toMatchObject({ t: 'table', align: ['left', 'right'] });
    const t = table as Extract<Block, { t: 'table' }>;
    expect(t.rows).toHaveLength(2);
    expect(t.rows[0]![1]).toEqual([{ t: 'code', v: 'x|y' }]);
    expect(t.rows[1]![1]).toEqual([]);
  });

  it('drops HTML comments, as an issue template leaves them', () => {
    expect(parseMarkdown('<!-- fill this in -->\nReal text')).toEqual([
      { t: 'para', c: [{ t: 'text', v: 'Real text' }] },
    ]);
  });

  it("reads #557's body: lead, sections, bullets", () => {
    const body = [
      "From K4.1's town of 200 (#542, #555 question 2).",
      '',
      '**The limit.** The faucet is fiber deposits and nothing else. In that run (`docs/t200.soak.md` on `issue-542`):',
      '- 16,362 gathers hit "This Wild Grass is spent; it will grow back";',
      '- 4,737 hit "Someone else is already gathering this Wild Grass".',
      '',
      '**What removing it involves** (a design choice, so `needs-decision`):',
      "- **Density.** Raise grass's spawn density (`backend/content/` spawn tables; regrowth 600 s).",
      '- **Scale with the town.** Grass on claimed lots belongs to the lot (#102).',
    ].join('\n');
    const out = parseMarkdown(body);
    expect(out.map((b) => b.t)).toEqual(['para', 'para', 'list', 'para', 'list']);
    const second = out[1] as Extract<Block, { t: 'para' }>;
    expect(second.c[0]).toEqual({ t: 'strong', c: [{ t: 'text', v: 'The limit.' }] });
    expect(second.c).toContainEqual({ t: 'code', v: 'issue-542' });
    const options = (out[4] as Extract<Block, { t: 'list' }>).items;
    const first = options[0]!.c[0] as Extract<Block, { t: 'para' }>;
    expect(first.c[0]).toEqual({ t: 'strong', c: [{ t: 'text', v: 'Density.' }] });
    expect((options[1]!.c[0] as Extract<Block, { t: 'para' }>).c).toContainEqual({
      t: 'issue',
      n: 102,
    });
  });
});
