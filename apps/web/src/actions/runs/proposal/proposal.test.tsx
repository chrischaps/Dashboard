import { createHash } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  PROPOSAL_SCHEMA,
  checkProposal,
  proposalBasis,
  type Issue,
  type ProposedTicket,
  type RequestFiling,
  type RequestProposal,
  type Run,
} from '@signal/shared';
import { skillPanelFor } from '../../seams';
import { kindOf } from './act';
import { ProposalPanel, ProposalView } from './ProposalPanel';
import {
  bodyOfWorkLine,
  droppedDeps,
  editTicket,
  fileLabel,
  filingsOf,
  graphOf,
  hashProposal,
  mergeDraft,
  ordered,
  problemsOf,
  removeDep,
  startDraft,
  toFile,
  topLikelihood,
  uploadIdsOf,
} from './model';

const ticket = (key: string, over: Partial<ProposedTicket> = {}): ProposedTicket => ({
  key,
  title: `Ticket ${key}`,
  kind: 'feature',
  why: `Why ${key}.`,
  scope: [`scope ${key}`],
  doneWhen: [`done ${key}`],
  impact: { level: 'medium', reason: `impact ${key}` },
  complexity: { level: 'low', reason: `complexity ${key}` },
  labels: ['ui'],
  dependsOn: [],
  risks: [],
  images: [],
  duplicateOf: null,
  ...over,
});

/** Four tickets: one likely duplicate of #30, and a chain #98 → a → b → c. */
const four: RequestProposal = {
  schema: PROPOSAL_SCHEMA,
  request: { text: 'Pin projects to the front of the Field.', images: [], project: 'me/repo' },
  summary: 'A pin per project, kept by the daemon, honoured by the Field and the phone list.',
  kind: 'feature',
  bodyOfWork: { new: { title: 'Pinned projects', why: 'Some projects matter while quiet.' } },
  tickets: [
    ticket('a', { title: 'Store a pin', dependsOn: ['#98'], labels: ['daemon'] }),
    ticket('b', {
      title: 'Pinned panes lead the Field',
      dependsOn: ['a'],
      impact: { level: 'high', reason: 'every morning' },
      risks: [
        { risk: 'Too many pins', likelihood: 'medium', mitigation: 'cap at three' },
        { risk: 'Layout jumps', likelihood: 'high', mitigation: 'animate' },
      ],
    }),
    ticket('c', { title: 'Pins first on the phone', dependsOn: ['b'] }),
    ticket('d', { title: 'A key that shows pins', duplicateOf: '#30', dependsOn: ['a'] }),
  ],
};

const run = (over: Partial<Run> = {}): Run =>
  ({
    id: 'run-1',
    kind: 'skill',
    skillId: 'global:request-work',
    projectId: 'me/repo',
    args: ['-p', '/request-work request="Pin projects"'],
    status: 'done',
    startedAt: '2026-10-29T18:00:00Z',
    endedAt: '2026-10-29T18:01:30Z',
    result: four,
    ...over,
  }) as Run;

const issue = (n: number, title: string, state: Issue['state'] = 'open'): Issue => ({
  projectId: 'me/repo',
  n,
  title,
  state,
  labels: [],
  updatedAt: '2026-10-29T00:00:00Z',
  claimedBy: null,
  claimedAt: null,
});
const issues: Record<number, Issue> = {
  30: issue(30, 'Keyboard map and help overlay'),
  98: issue(98, 'Skill runs keep going', 'closed'),
};

describe('the proposal draft', () => {
  it('starts with every ticket checked but the likely duplicate, which comes first', () => {
    const d = startDraft(four);
    expect([...d.checked].sort()).toEqual(['a', 'b', 'c']);
    expect(ordered(four).map((t) => t.key)).toEqual(['d', 'a', 'b', 'c']);
  });

  it('files the checked tickets only, and drops a wait on one left out', () => {
    const d = { ...startDraft(four), checked: new Set(['a', 'c']) };
    const p = toFile(d);
    expect(p.tickets.map((t) => t.key)).toEqual(['a', 'c']);
    expect(p.tickets[1]!.dependsOn).toEqual([]);
    expect(p.tickets[0]!.dependsOn).toEqual(['#98']);
    expect(droppedDeps(d)).toEqual([{ key: 'c', dep: 'b' }]);
    expect(checkProposal(p)).toEqual([]);
  });

  it('says why it cannot file: nothing checked, an empty title', () => {
    expect(problemsOf({ ...startDraft(four), checked: new Set() })).toEqual(['nothing is checked']);
    const blank = { ...startDraft(four), proposal: editTicket(four, 'b', { title: ' ' }) };
    expect(problemsOf(blank)).toEqual(['tickets[1].title: b has no title']);
  });

  it('edits a ticket and removes a dependency without touching the others', () => {
    const p = removeDep(editTicket(four, 'b', { title: 'Pins lead' }), 'c', 'b');
    expect(p.tickets[1]!.title).toBe('Pins lead');
    expect(p.tickets[2]!.dependsOn).toEqual([]);
    expect(p.tickets[0]).toBe(four.tickets[0]);
  });

  it('merges two tickets into one, re-keying what waited on the one that went', () => {
    const d = mergeDraft(startDraft(four), 'a', 'b');
    const p = d.proposal;
    expect(p.tickets.map((t) => t.key)).toEqual(['a', 'c', 'd']);
    const a = p.tickets[0]!;
    expect(a.title).toBe('Store a pin');
    expect(a.why).toBe('Why a.\n\nWhy b.');
    expect(a.scope).toEqual(['scope a', 'scope b']);
    expect(a.impact.level).toBe('high');
    expect(a.labels).toEqual(['daemon', 'ui']);
    expect(a.dependsOn).toEqual(['#98']);
    expect(a.risks).toHaveLength(2);
    expect(p.tickets[1]!.dependsOn).toEqual(['a']);
    expect([...d.checked].sort()).toEqual(['a', 'c']);
    expect(checkProposal(toFile(d))).toEqual([]);
  });

  it('says the body of work and the button the way the panel reads them', () => {
    expect(bodyOfWorkLine(four.bodyOfWork)).toBe('new epic: Pinned projects');
    expect(bodyOfWorkLine({ existing: 'm7-review' })).toBe('joins m7-review');
    expect(bodyOfWorkLine('none')).toBe('standalone');
    expect(fileLabel(toFile(startDraft(four)))).toBe('File epic + 3');
    expect(fileLabel({ ...four, bodyOfWork: 'none', tickets: [four.tickets[0]!] })).toBe(
      'File 1 issue',
    );
    expect(topLikelihood(four.tickets[1]!)).toBe('high');
  });

  it('hashes as signald does: sha256 over proposalBasis', async () => {
    const p = toFile(startDraft(four));
    const want = `sha256:${createHash('sha256').update(proposalBasis(p), 'utf8').digest('hex')}`;
    expect(await hashProposal(p)).toBe(want);
    expect(await hashProposal(toFile({ ...startDraft(four), checked: new Set(['a']) }))).not.toBe(
      want,
    );
  });

  it('reads back the uploads a run was sent', () => {
    const sha = 'ab'.repeat(32);
    const r = run({
      args: ['-p', `/request-work images=["C:/Users/x/.signal/uploads/${sha}.png"]`],
    });
    expect(uploadIdsOf(r)).toEqual([`${sha}.png`]);
  });
});

describe('asking again', () => {
  it('sends the kind the pane sent (#107), read back from the run', () => {
    expect(kindOf(run({ args: ['-p', '/request-work request="x" kind=bug'] }))).toBe('bug');
    expect(kindOf(run({ args: ['-p', '/request-work request="kind=bug is text"'] }))).toBeNull();
    expect(kindOf(run())).toBeNull();
  });
});

describe('the order of work', () => {
  it('lays tickets out after what they wait on, existing issues hollow at the left', () => {
    const g = graphOf(startDraft(four))!;
    const col = Object.fromEntries(g.nodes.map((n) => [n.id, n.col]));
    expect(col).toEqual({ '#98': 0, a: 1, b: 2, c: 3, d: 2 });
    expect(g.nodes.find((n) => n.id === '#98')!.existing).toBe(true);
    expect(g.nodes.find((n) => n.id === 'd')!.checked).toBe(false);
    expect(g.edges.find((e) => e.from === 'a' && e.to === 'd')!.dropped).toBe(true);
    expect(g.edges.find((e) => e.from === 'a' && e.to === 'b')!.dropped).toBe(false);
    expect(g.cols).toBe(4);
  });

  it('draws nothing for one ticket that waits on nothing', () => {
    expect(graphOf(startDraft({ ...four, tickets: [ticket('a')] }))).toBeNull();
    expect(
      graphOf(startDraft({ ...four, tickets: [ticket('a', { dependsOn: ['#9'] })] })),
    ).not.toBeNull();
  });
});

describe('the panel', () => {
  const view = (over: Partial<Parameters<typeof ProposalView>[0]> = {}) =>
    renderToStaticMarkup(
      <ProposalView
        run={run()}
        proposal={four}
        runs={{}}
        issueOf={(n) => issues[n] ?? null}
        onOpenIssue={() => {}}
        onFile={async () => {}}
        onAskAgain={async () => {}}
        initialHash={`sha256:${'1'.repeat(64)}`}
        {...over}
      />,
    );

  it('is the panel registered for request-work', () => {
    expect(skillPanelFor('request-work')).toBe(ProposalPanel);
  });

  it('heads with the reading, puts the duplicate first and unchecked, and offers to file', () => {
    const html = view();
    expect(html).toContain('A pin per project');
    expect(html).toContain('new epic: Pinned projects');
    expect(html.indexOf('A key that shows pins')).toBeLessThan(html.indexOf('Store a pin'));
    expect(html).toContain('#30 Keyboard map and help overlay');
    expect(html).toMatch(/aria-label="File D: A key that shows pins"/);
    expect(html).not.toMatch(/aria-label="File D[^"]*" checked/);
    expect(html).toMatch(/aria-label="File A: Store a pin" checked=""/);
    expect(html).toContain('File epic + 3');
    expect(html).toContain('proposal 11111111');
    expect(html).toContain('2 risks · high');
    expect(html).toContain('title="every morning"');
    expect(html).toContain('aria-label="The order of work"');
    expect(html).toContain('Ask again');
  });

  it('turns filed tickets into links and stops editing once filing is done', () => {
    const hash = `sha256:${'1'.repeat(64)}`;
    const filed: RequestFiling = {
      repo: 'me/repo',
      hash,
      done: true,
      epic: { key: 'epic', n: 200, title: 'Pinned projects', url: 'https://x/200' },
      tickets: ['a', 'b', 'c'].map((k, i) => ({
        key: k,
        n: 201 + i,
        title: four.tickets[i]!.title,
        url: `https://x/${201 + i}`,
      })),
      links: { subIssues: 3, blockedBy: 2 },
      assets: null,
      createdLabels: [],
      warnings: [],
    };
    const filing = run({
      id: 'run-2',
      kind: 'action',
      skillId: null,
      args: ['request-work', 'file', 'me/repo', hash],
      result: filed,
    } as Partial<Run>);
    expect(filingsOf({ 'run-2': filing }, 'me/repo', hash)).toEqual([filing]);
    // signald names the run by Signal's lowercase id; the proposal spells the repo as gh does.
    expect(filingsOf({ 'run-2': filing }, 'Me/Repo', hash)).toEqual([filing]);
    const html = view({ runs: { 'run-2': filing } });
    expect(html).toContain('href="https://x/201"');
    expect(html).toContain('<b>#203</b> Pins first on the phone');
    expect(html).toContain('Filed.');
    expect(html).toContain('4 issues in me/repo, linked: 3 sub-issues, 2 blocked-by');
    expect(html).not.toContain('File epic + 3');
    expect(html).not.toContain('Ask again');
  });

  it('locks while filing, and offers the rest when signald restarted under it (#327)', () => {
    const hash = `sha256:${'1'.repeat(64)}`;
    const soFar = {
      repo: 'me/repo',
      hash,
      done: false,
      epic: { key: 'epic', n: 200, title: 'Pinned projects', url: 'https://x/200' },
      tickets: [{ key: 'a', n: 201, title: four.tickets[0]!.title, url: 'https://x/201' }],
      links: { subIssues: 0, blockedBy: 0 },
      assets: null,
      createdLabels: [],
      warnings: [],
    };
    const filing = (over: Partial<Run>) =>
      view({
        runs: {
          'run-2': run({
            id: 'run-2',
            kind: 'action',
            skillId: null,
            args: ['request-work', 'file', 'me/repo', hash],
            result: soFar,
            ...over,
          } as Partial<Run>),
        },
      });
    expect(filing({ status: 'running' })).not.toContain('File the rest');
    const error = 'signald restarted while it was being filed';
    const html = filing({ status: 'failed', result: { ...soFar, error } });
    expect(html).toContain(`Filing stopped after 2 of 4: ${error}. Filing again`);
    expect(html).toContain('File the rest');
  });
});
