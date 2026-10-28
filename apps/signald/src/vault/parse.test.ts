import { describe, expect, it } from 'vitest';
import type { Project } from '@signal/shared';
import { fromFilename, mentionsIn, parseNote, wikiLinksIn } from './parse.js';
import { prefixesOf, projectOf } from './projects.js';

describe('fromFilename', () => {
  // One of each form the Vault uses (see parse.ts for the counts).
  it.each([
    [
      'Signal - M2 pull a project closer - 2026-10-28.md',
      'Signal - M2 pull a project closer',
      '2026-10-28',
    ],
    ['Flint Phase 3 - 2026-02-11.md', 'Flint Phase 3', '2026-02-11'],
    ['Soba checkpoint 2026-03-04.md', 'Soba checkpoint', '2026-03-04'],
    ['2026-02-05 - Flint Documentation Review.md', 'Flint Documentation Review', '2026-02-05'],
    ['2026-02-05 Flint Audio System.md', 'Flint Audio System', '2026-02-05'],
    ['About Chris.md', 'About Chris', null],
    ['Flint ProcGen Phase 2 - Noise Functions.md', 'Flint ProcGen Phase 2 - Noise Functions', null],
    // Not a real day, so it stays in the title.
    ['Odd - 2026-13-40.md', 'Odd - 2026-13-40', null],
  ])('%s', (file, title, date) => {
    expect(fromFilename(`C:/Vault/${file}`)).toMatchObject({ title, date });
  });

  it('takes (#N) from the title, so a cloud-only note still links', () => {
    const facts = fromFilename('Terrarium - a worm turning round (#57) - 2026-09-01.md');
    expect(facts.mentions).toEqual([{ repo: '', n: 57, inTitle: true, paren: true }]);
  });
});

describe('parseNote', () => {
  const text = [
    '---',
    'date: 2026-01-02',
    'tags: [vault, "signal"]',
    'aliases:',
    '  - The Field',
    'draft: false',
    '---',
    '# The Field',
    '',
    'Closes #18, see (#19) and chrischaps/soba#12. Not #fff or &#39; or a.com/x#3.',
    'Links: [[Signal - M1 - 2026-10-27|M1]], [[Session Log#Today]], ![[shot.png]], ![[Embedded]].',
    '```',
    'git log #99 [[Not A Link]]',
    '```',
    'and `#77` inline.',
  ].join('\n');

  it('reads frontmatter, wiki links and mentions, and keeps code out', () => {
    const note = parseNote('C:/Vault/Field notes.md', text);
    expect(note.title).toBe('Field notes');
    expect(note.date).toBe('2026-01-02'); // from frontmatter, since the filename has none
    expect(note.frontmatter).toEqual({
      date: '2026-01-02',
      tags: ['vault', 'signal'],
      aliases: ['The Field'],
      draft: false,
    });
    expect(note.body.startsWith('# The Field')).toBe(true);
    expect(note.wikiLinks).toEqual(['Signal - M1 - 2026-10-27', 'Session Log', 'Embedded']);
    expect(note.mentions).toEqual([
      { repo: '', n: 18, inTitle: false, paren: false },
      { repo: '', n: 19, inTitle: false, paren: true },
      { repo: 'chrischaps/soba', n: 12, inTitle: false, paren: false },
    ]);
  });

  it('treats an unclosed --- as body', () => {
    const note = parseNote('x.md', '---\nnot frontmatter');
    expect(note.frontmatter).toBeNull();
    expect(note.body).toBe('---\nnot frontmatter');
  });

  it('merges repeats of one mention, remembering if any was (#N)', () => {
    expect(mentionsIn('#5 then (#5) then #5', false)).toEqual([
      { repo: '', n: 5, inTitle: false, paren: true },
    ]);
    expect(wikiLinksIn('[[A]] [[A|again]]')).toEqual(['A']);
  });
});

describe('projectOf', () => {
  const project = (id: string, name: string, aliases: string[], hidden = false): Project => ({
    id,
    name,
    path: `C:/dev/${name}`,
    remote: null,
    aliases,
    hidden,
    links: [],
  });
  // As the registry builds them from signal.config.json: aliases are vaultPrefixes, or [name].
  const prefixes = prefixesOf([
    project('chrischaps/thecapitol', 'The Capitol', ['The Capitol', 'Capitol ']),
    project('chrischaps/flint', 'Flint', ['Flint']),
    project('chrischaps/flintkart', 'FlintKart', ['FlintKart']),
    project('chrischaps/dashboard', 'Signal', ['Signal ', 'Dashboard ', 'Sweep ']),
    project('chrischaps/seoul', 'Seoul', ['Seoul']),
    project('ardour/ardour', 'ardour', ['ardour'], true),
  ]);

  it.each([
    ['The Capitol - a day of bugs', 'chrischaps/thecapitol'],
    ['Capitol fountain', 'chrischaps/thecapitol'],
    ['Flint Audio System', 'chrischaps/flint'],
    // The longest prefix wins.
    ['FlintKart Ghosts', 'chrischaps/flintkart'],
    ['Signal - M2 pull a project closer', 'chrischaps/dashboard'],
    // The display name, guessed: it must end at a word boundary.
    ['Signal: the Field', 'chrischaps/dashboard'],
    ['Seoul - transit', 'chrischaps/seoul'],
    ['Seoulful mornings', null],
    // A hidden repo gets no guess.
    ['ardour build', null],
    ['About Chris', null],
  ])('%s → %s', (title, id) => {
    expect(projectOf(title, prefixes)).toBe(id);
  });
});
