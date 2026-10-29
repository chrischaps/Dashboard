import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TOKEN_HEADER, issueThreadsPath, type IssueThreads, type Note } from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { Store } from '../store/store.js';
import { VaultIndex } from './index.js';
import type { Mention } from './parse.js';
import { vaultQuery } from './query.js';
import { KEYWORD_CAP, MAX_TERMS, issueThreads, titleTerms } from './threads.js';

// Fixture notes written straight into the index and the store, never the real Vault.
const CAPITOL = 'chrischaps/thecapitol';
const ISSUE = 'chrischaps/TheCapitol'; // the issue's id keeps GitHub's case; notes' is lower

let store: Store;
let index: VaultIndex;

interface Fixture {
  title: string;
  body?: string;
  project?: string | null;
  mentions?: Mention[];
  cloudOnly?: boolean;
}

function notes(...fixtures: Fixture[]) {
  const rows: Note[] = fixtures.map((f) => ({
    path: `V:/${f.title}.md`,
    title: f.title,
    date: '2026-10-28',
    projectId: f.project === undefined ? CAPITOL : f.project,
    cloudOnly: f.cloudOnly ?? false,
    mtime: '2026-10-28T00:00:00.000Z',
  }));
  store.publish({ kind: 'notes.synced', upserted: rows, removed: [] });
  index.write(
    fixtures.map((f) => ({
      path: `V:/${f.title}.md`,
      title: f.title,
      body: f.cloudOnly ? '' : (f.body ?? ''),
      bodyIndexed: !f.cloudOnly,
      cloudOnly: f.cloudOnly ?? false,
      size: 1,
      mtimeMs: 0,
      frontmatter: null,
      wikiLinks: [],
      mentions: f.mentions ?? [],
    })),
  );
}

const body = (n: number, repo = ''): Mention => ({ repo, n, inTitle: false, paren: false });
const title = (n: number, paren: boolean): Mention => ({ repo: '', n, inTitle: true, paren });

function threads(n: number, issueTitle: string | null = null) {
  return issueThreads(store.db, vaultQuery(store.db, { hydrate: false }), {
    projectId: ISSUE,
    n,
    title: issueTitle,
  });
}
const summary = (r: IssueThreads) =>
  r.threads.map((t) => `${t.kind}:${t.note.title}${t.via ? `@${t.via}` : ''}`);

beforeEach(() => {
  store = Store.open({ path: ':memory:' });
  index = new VaultIndex(store.db);
});
afterEach(() => store.close());

describe('direct links', () => {
  it('counts (#N) in a title and #N in a body, for a note in the issue’s project', () => {
    notes(
      { title: 'The Capitol - the faucet (#557)', mentions: [title(557, true)] },
      { title: 'The Capitol - questions worked through', mentions: [body(557)] },
    );
    expect(summary(threads(557)).sort()).toEqual([
      'direct:The Capitol - questions worked through@body',
      'direct:The Capitol - the faucet (#557)@title',
    ]);
  });

  it('ignores #N from a note in another project, or in none', () => {
    notes(
      { title: 'Signal - design', project: 'chrischaps/dashboard', mentions: [body(557)] },
      { title: 'Loose thoughts', project: null, mentions: [body(557)] },
    );
    expect(threads(557).threads).toEqual([]);
  });

  it('counts owner/repo#N from any note, since it names the repo', () => {
    notes(
      {
        title: 'Signal - design',
        project: 'chrischaps/dashboard',
        mentions: [body(557, 'chrischaps/TheCapitol')],
      },
      { title: 'The Capitol - elsewhere', mentions: [body(557, 'chrischaps/soba')] },
    );
    expect(summary(threads(557))).toEqual(['direct:Signal - design@body']);
  });

  it('needs the (#N) form in a title; a bare #N there is not a link', () => {
    notes({ title: 'The Capitol - #557 aside', mentions: [title(557, false)] });
    expect(threads(557).threads).toEqual([]);
  });

  it('lists a note once, by its title, when it names the issue in both places', () => {
    notes({ title: 'The Capitol - faucet (#557)', mentions: [body(557), title(557, true)] });
    expect(summary(threads(557))).toEqual(['direct:The Capitol - faucet (#557)@title']);
  });

  it('only matches the issue’s own number', () => {
    notes({ title: 'The Capitol - other', mentions: [body(555)] });
    expect(threads(557).threads).toEqual([]);
  });
});

describe('presentations', () => {
  it('carries the pages a direct note links, and none from a keyword note', () => {
    notes(
      {
        title: 'The Capitol - the faucet (#557)',
        body: 'Presentation: https://claude.ai/artifact/Faucet557 (the cap, before and after)',
        mentions: [title(557, true)],
      },
      { title: 'The Capitol - questions', body: 'faucet https://claude.ai/artifact/Other1' },
    );
    const got = threads(557, 'Grass caps the faucet').threads;
    expect(got.map((t) => [t.kind, t.presentations])).toEqual([
      [
        'direct',
        [
          {
            url: 'https://claude.ai/artifact/Faucet557',
            label: 'Presentation (the cap, before and after)',
          },
        ],
      ],
      ['keyword', undefined],
    ]);
  });

  it('leaves out the pages of a note whose title names another issue, and labels by title', () => {
    notes(
      {
        title: 'The Capitol - the command bar (#558)',
        body: 'Built after #557. https://claude.ai/artifact/Bar558',
        mentions: [title(558, true), body(557)],
      },
      {
        title: 'The Capitol - M4 at once - 2026-10-28',
        body: 'Did #557 and #558. Overview: https://claude.ai/artifact/M4all',
        mentions: [body(557)],
      },
    );
    const got = threads(557).threads.filter((t) => t.presentations);
    expect(got.map((t) => t.presentations)).toEqual([
      [{ url: 'https://claude.ai/artifact/M4all', label: 'M4 at once' }],
    ]);
  });
});

describe('keyword links', () => {
  it('drops stop words, issue verbs, short words and numbers from the title', () => {
    expect(
      titleTerms('Fix: the faucet should not mint 12 Strands at 200 citizens, not 75'),
    ).toEqual(['faucet', 'mint', 'strands', 'citizens']);
    expect(titleTerms('Add a way to make it work')).toEqual([]);
  });

  it('searches the rarest words and skips ones too common to say anything', () => {
    // "grass" is in every note; "faucet" in one. 2% of 30 notes is 0.6, so two notes at most.
    notes(
      { title: 'The Capitol - faucet halved', body: 'The faucet halved. Grass everywhere.' },
      ...Array.from({ length: 29 }, (_, i) => ({
        title: `The Capitol - lawn ${i}`,
        body: 'grass',
      })),
    );
    const r = threads(557, 'Grass caps the faucet');
    expect(r.terms).toEqual(['faucet']);
    expect(summary(r)).toEqual(['keyword:The Capitol - faucet halved']);
    expect(r.threads[0]!.terms).toEqual(['faucet']);
  });

  it(`caps keyword threads at ${KEYWORD_CAP} and never repeats a direct one`, () => {
    notes(
      { title: 'The Capitol - faucet (#557)', body: 'faucet', mentions: [title(557, true)] },
      ...Array.from({ length: 7 }, (_, i) => ({
        title: `The Capitol - faucet note ${i}`,
        body: 'the faucet runs',
      })),
      ...Array.from({ length: 400 }, (_, i) => ({ title: `The Capitol - other ${i}` })),
    );
    const r = threads(557, 'Faucet');
    expect(r.threads.filter((t) => t.kind === 'direct')).toHaveLength(1);
    const keyword = r.threads.filter((t) => t.kind === 'keyword');
    expect(keyword).toHaveLength(KEYWORD_CAP);
    expect(keyword.map((t) => t.note.title)).not.toContain('The Capitol - faucet (#557)');
  });

  it(`searches at most ${MAX_TERMS} words, and ranks a note sharing two above one sharing one`, () => {
    notes(
      // Titles stay neutral: a title match weighs five times a body one.
      { title: 'The Capitol - one', body: 'the town mints coin' },
      { title: 'The Capitol - both', body: 'the faucet mints coin' },
      { title: 'The Capitol - two', body: 'a faucet drips' },
      // Commoner, but still under 2% of 205: strands in 3 notes, citizen in 4.
      ...Array.from({ length: 3 }, (_, i) => ({ title: `The Capitol - s${i}`, body: 'strands' })),
      ...Array.from({ length: 4 }, (_, i) => ({ title: `The Capitol - c${i}`, body: 'citizen' })),
      ...Array.from({ length: 195 }, (_, i) => ({ title: `The Capitol - other ${i}` })),
    );
    const r = threads(557, 'faucet mints strands citizen');
    expect(r.terms).toEqual(['faucet', 'mints', 'strands']);
    expect(r.terms).toHaveLength(MAX_TERMS);
    expect(r.threads[0]!.note.title).toBe('The Capitol - both');
    expect(r.threads[0]!.terms).toEqual(expect.arrayContaining(['faucet', 'mints']));
  });

  it('stays inside the issue’s project', () => {
    notes({ title: 'Signal - faucet example', project: 'chrischaps/dashboard', body: 'faucet' });
    expect(threads(557, 'faucet').threads).toEqual([]);
  });

  it('has no keyword threads when the issue’s title is unknown', () => {
    notes({ title: 'The Capitol - faucet', body: 'faucet' });
    expect(threads(557, null)).toMatchObject({ threads: [], terms: [] });
  });
});

describe('cloud-only notes', () => {
  it('link by title alone, and are counted so the UI can say so', () => {
    notes(
      {
        title: 'The Capitol - faucet archive (#557)',
        cloudOnly: true,
        mentions: [title(557, true)],
      },
      { title: 'The Capitol - old faucet plan', cloudOnly: true },
      { title: 'The Capitol - body says faucet', cloudOnly: true, body: 'faucet' },
      { title: 'The Capitol - unread', cloudOnly: true, body: 'faucet' },
      ...Array.from({ length: 200 }, (_, i) => ({ title: `The Capitol - other ${i}` })),
    );
    const r = threads(557, 'faucet');
    expect(summary(r)[0]).toBe('direct:The Capitol - faucet archive (#557)@title');
    // The third note's body would match, but it was never read: only titles can.
    expect(summary(r).slice(1).sort()).toEqual([
      'keyword:The Capitol - body says faucet',
      'keyword:The Capitol - old faucet plan',
    ]);
    expect(r.cloudOnly).toBe(4);
    expect(r.threads.every((t) => t.note.cloudOnly)).toBe(true);
    expect(summary(r)).not.toContain('keyword:The Capitol - unread');
  });
});

describe('GET /api/issue-notes', () => {
  const at = (path: string) => `http://127.0.0.1:4317${path}`;

  it('needs the token, then answers with the threads', async () => {
    const config = loadConfig(['--dev']);
    const app = createApp(config, { store, vault: vaultQuery(store.db, { hydrate: false }) });
    notes({ title: 'The Capitol - faucet (#557)', mentions: [title(557, true)] });
    const path = issueThreadsPath(ISSUE, 557);
    expect((await app.request(at(path))).status).toBe(403);
    const res = await app.request(at(path), { headers: { [TOKEN_HEADER]: config.token } });
    expect(res.status).toBe(200);
    expect(summary((await res.json()) as IssueThreads)).toEqual([
      'direct:The Capitol - faucet (#557)@title',
    ]);
  });
});
