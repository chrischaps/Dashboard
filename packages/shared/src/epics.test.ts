import { describe, expect, it } from 'vitest';
import {
  cycleHolding,
  cycleText,
  dependsOnIssues,
  EPIC_FULL_TEXT,
  epicFull,
  epicGraph,
  epicStage,
  isEpic,
  partlyRead,
  saysDependsOn,
  subIssueProgress,
} from './epics.ts';
import type { Issue, IssueRef, SubIssueLink } from './model.ts';
import { issueKey } from './model.ts';

const issue = (over: Partial<Issue> = {}): Pick<Issue, 'state' | 'labels' | 'subIssues'> => ({
  state: 'open',
  labels: [],
  ...over,
});

describe('epics (#134)', () => {
  it('counts an issue as an epic by its label or by having sub-issues', () => {
    expect(isEpic(issue())).toBe(false);
    expect(isEpic(issue({ labels: ['epic'] }))).toBe(true);
    expect(isEpic(issue({ subIssues: { total: 2, completed: 0 } }))).toBe(true);
    expect(isEpic(issue({ subIssues: { total: 0, completed: 0 } }))).toBe(false);
  });

  it('is ready to close out only when every sub-issue is closed and it is still open', () => {
    // #101 as it stood: seven of seven closed, the epic open, filing still broken end to end.
    expect(epicStage(issue({ labels: ['epic'], subIssues: { total: 7, completed: 7 } }))).toBe(
      'closeout',
    );
    expect(epicStage(issue({ labels: ['epic'], subIssues: { total: 7, completed: 6 } }))).toBe(
      'tracking',
    );
    // No label needed: the sub-issues make it an epic.
    expect(epicStage(issue({ subIssues: { total: 1, completed: 1 } }))).toBe('closeout');
  });

  it('keeps an epic with nothing linked yet as tracking, never as ready', () => {
    expect(epicStage(issue({ labels: ['epic'] }))).toBe('tracking');
    expect(epicStage(issue({ labels: ['epic'], subIssues: { total: 0, completed: 0 } }))).toBe(
      'tracking',
    );
  });

  it('has nothing to say about a closed epic or an ordinary issue', () => {
    expect(
      epicStage(
        issue({ state: 'closed', labels: ['epic'], subIssues: { total: 7, completed: 7 } }),
      ),
    ).toBeNull();
    expect(epicStage(issue({ labels: ['bug'] }))).toBeNull();
  });

  it('says how far along the sub-issues are', () => {
    expect(subIssueProgress(issue({ subIssues: { total: 7, completed: 3 } }))).toBe(
      '3/7 sub-issues closed',
    );
    expect(subIssueProgress(issue({ subIssues: { total: 1, completed: 1 } }))).toBe(
      '1/1 sub-issue closed',
    );
    expect(subIssueProgress(issue())).toBeNull();
  });

  it("says when an epic is at GitHub's cap of 100 sub-issues (#298)", () => {
    expect(epicFull(issue({ subIssues: { total: 99, completed: 0 } }))).toBe(false);
    expect(epicFull(issue({ subIssues: { total: 100, completed: 48 } }))).toBe(true);
    expect(epicFull(issue())).toBe(false);
    expect(EPIC_FULL_TEXT).toMatch(/^full: .*new follow-ups can't be linked here$/);
  });

  it('says why an epic read in part is not to be trusted, and nothing for one read whole (#298)', () => {
    expect(partlyRead({ n: 260 })).toBeNull();
    expect(partlyRead({ n: 260, subIssuesUnread: 0 })).toBeNull();
    expect(partlyRead({ n: 260, subIssuesUnread: 50 })).toBe(
      "Signal couldn't read 50 of #260's sub-issues, so it won't run or close out the epic on part of it",
    );
  });
});

// #164: A is #11, B #12, C #13, the epic #10, as in Request Work's three-ticket chain.
const P = 'me/repo';
const link = (
  n: number,
  over: {
    state?: 'open' | 'closed';
    blockedBy?: IssueRef[] | null;
    dependsOn?: number[];
    saysDeps?: boolean;
  } = {},
): SubIssueLink => ({
  n,
  title: `ticket ${n}`,
  state: over.state ?? 'open',
  blockedBy: over.blockedBy === undefined ? [] : over.blockedBy,
  dependsOn: over.dependsOn ?? [],
  ...(over.saysDeps === undefined ? {} : { saysDeps: over.saysDeps }),
});
const by = (...ns: number[]): IssueRef[] => ns.map((n) => ({ n, state: 'open' }));
const epic = (...links: SubIssueLink[]) => ({ projectId: P, n: 10, subIssueLinks: links });
const snapshot = (states: Record<number, 'open' | 'closed'>) =>
  Object.fromEntries(Object.entries(states).map(([n, state]) => [issueKey(P, +n), { state }]));
/** Each node's state, or what it waits on. */
const states = (g: ReturnType<typeof epicGraph>) =>
  Object.fromEntries(g.nodes.map((n) => [n.n, n.waitingOn.length ? n.waitingOn : n.state]));

describe('epicGraph (#164)', () => {
  const chain = epic(link(11), link(12, { blockedBy: by(11) }), link(13, { blockedBy: by(11) }));

  it('marks A ready and B and C waiting on A in the chain A; B, C after A', () => {
    const g = epicGraph(chain, snapshot({ 11: 'open', 12: 'open', 13: 'open' }));
    expect(g.ok).toBe(true);
    expect(g.nodes).toEqual([
      { n: 11, title: 'ticket 11', state: 'ready', waitingOn: [], saysDeps: false },
      { n: 12, title: 'ticket 12', state: 'waiting', waitingOn: ['#11'], saysDeps: false },
      { n: 13, title: 'ticket 13', state: 'waiting', waitingOn: ['#11'], saysDeps: false },
    ]);
    expect(g.edges).toEqual([
      { from: '#11', to: 12, source: 'github', external: false },
      { from: '#11', to: 13, source: 'github', external: false },
    ]);
  });

  it('passes on whether each body answers what it depends on, a link stored before #183 as not', () => {
    const g = epicGraph(
      epic(link(11, { saysDeps: true }), link(12, { saysDeps: false }), link(13)),
      snapshot({ 11: 'closed', 12: 'open', 13: 'open' }),
    );
    expect(g.nodes.map((n) => [n.n, n.state, n.saysDeps])).toEqual([
      [11, 'done', true],
      [12, 'ready', false],
      [13, 'ready', false],
    ]);
  });

  it('frees B and C, and changes nothing else, once the snapshot has A closed', () => {
    const before = epicGraph(chain, snapshot({ 11: 'open', 12: 'open', 13: 'open' }));
    const after = epicGraph(chain, snapshot({ 11: 'closed', 12: 'open', 13: 'open' }));
    expect(states(after)).toEqual({ 11: 'done', 12: 'ready', 13: 'ready' });
    expect(after.edges).toEqual(before.edges);
    expect(after.nodes.map((n) => n.n)).toEqual(before.nodes.map((n) => n.n));
  });

  it('waits on both sides of a diamond, and frees the bottom only when both close', () => {
    const diamond = epic(
      link(14, { blockedBy: by(12, 13) }),
      link(13, { blockedBy: by(11) }),
      link(12, { blockedBy: by(11) }),
      link(11),
    );
    expect(states(epicGraph(diamond, snapshot({ 11: 'closed', 12: 'open' })))).toEqual({
      11: 'done',
      12: 'ready',
      13: 'ready',
      14: ['#12', '#13'],
    });
    expect(states(epicGraph(diamond, snapshot({ 11: 'closed', 12: 'closed' })))).toMatchObject({
      14: ['#13'],
    });
    // Blockers come first, whatever order GitHub listed them in.
    expect(epicGraph(diamond, {}).nodes.map((n) => n.n)).toEqual([11, 12, 13, 14]);
  });

  it('rejects a cycle, naming the issues in it, and still comes back', () => {
    const g = epicGraph(
      epic(
        link(11),
        link(12, { blockedBy: by(11, 14) }),
        link(13, { blockedBy: by(12) }),
        link(14, { blockedBy: by(13) }),
        link(15, { blockedBy: by(14) }),
      ),
      {},
    );
    expect(g.ok).toBe(false);
    if (g.ok) return;
    expect(g.cycle).toEqual([12, 13, 14]);
    expect(g.error).toBe('Dependency cycle: #12 → #13 → #14 → #12');
    expect(g.nodes.map((n) => n.n)).toEqual([11, 12, 13, 14, 15]);
    // An issue that names itself isn't a cycle: it's ignored.
    expect(epicGraph(epic(link(11, { dependsOn: [11] })), {}).ok).toBe(true);
  });

  it('finds the cycle that holds a sub-issue: one it is in or behind, among open ones (#288)', () => {
    // 11 → 12 → 13 → 14 → 12, and 15 behind the cycle; 16 waits only on 11.
    const links = [
      link(11),
      link(12, { blockedBy: by(11, 14) }),
      link(13, { blockedBy: by(12) }),
      link(14, { blockedBy: by(13) }),
      link(15, { blockedBy: by(14) }),
      link(16, { blockedBy: by(11) }),
    ];
    const g = epicGraph(epic(...links), {});
    expect(cycleHolding(g, 13)).toEqual([12, 13, 14]); // in it
    expect(cycleHolding(g, 15)).toEqual([12, 13, 14]); // behind it
    expect(cycleHolding(g, 11)).toBeNull(); // before it
    expect(cycleHolding(g, 16)).toBeNull(); // beside it
    expect(cycleHolding(g)).toEqual([12, 13, 14]); // the close-out: any
    // A closed sub-issue waits on nothing, so the cycle through it is broken.
    const broken = epicGraph(epic(...links), snapshot({ 13: 'closed' }));
    expect(broken.ok).toBe(false);
    expect(cycleHolding(broken, 15)).toBeNull();
    expect(cycleHolding(broken)).toBeNull();
    // An ok graph holds nothing.
    expect(cycleHolding(epicGraph(epic(link(11), link(12, { blockedBy: by(11) })), {}))).toBeNull();
  });

  it('names a cycle as the issues that depend on each other (#288)', () => {
    expect(cycleText([313, 317])).toBe('#313 ↔ #317 depend on each other');
    expect(cycleText([12, 13, 14])).toBe('#12 → #13 → #14 → #12 depend on each other');
  });

  it('finds a relation the repo would not give from the Depends on line', () => {
    // blockedBy null: the repo answered 404 for relations, so the bodies are all there is.
    const g = epicGraph(
      epic(link(11, { blockedBy: null }), link(12, { blockedBy: null, dependsOn: [11] })),
      snapshot({ 11: 'open' }),
    );
    expect(states(g)).toEqual({ 11: 'ready', 12: ['#11'] });
    expect(g.edges).toEqual([{ from: '#11', to: 12, source: 'body', external: false }]);
  });

  it('takes the union of both sources and says where each edge came from', () => {
    const g = epicGraph(
      epic(link(11), link(12), link(13, { blockedBy: by(11), dependsOn: [11, 12] })),
      {},
    );
    expect(g.edges).toEqual([
      { from: '#11', to: 13, source: 'both', external: false },
      { from: '#12', to: 13, source: 'body', external: false },
    ]);
  });

  it('shows a blocker outside the epic as external, open until it is known closed', () => {
    const g = epicGraph(
      epic(
        link(11, { dependsOn: [5] }),
        link(12, { blockedBy: [{ n: 7, state: 'closed' }] }),
        link(13, { blockedBy: [{ n: 3, state: 'open', repo: 'them/lib' }] }),
        link(14, { dependsOn: [99] }),
      ),
      snapshot({ 5: 'open' }),
    );
    expect(states(g)).toEqual({ 11: ['#5'], 12: 'ready', 13: ['them/lib#3'], 14: ['#99'] });
    expect(g.external).toEqual([
      { ref: '#5', n: 5, state: 'open' },
      { ref: '#7', n: 7, state: 'closed' },
      { ref: 'them/lib#3', n: 3, repo: 'them/lib', state: 'open' },
      { ref: '#99', n: 99, state: 'unknown' },
    ]);
    expect(g.edges.every((e) => e.external)).toBe(true);
  });

  it('has an empty graph for an epic whose links are not read yet', () => {
    expect(epicGraph({ projectId: P, n: 10 }, {})).toEqual({
      ok: true,
      epic: 10,
      nodes: [],
      edges: [],
      external: [],
    });
  });
});

describe('dependsOnIssues (#164)', () => {
  it("reads Request Work's Depends on section, and none of its other relations", () => {
    expect(
      dependsOnIssues(
        '### Scope\n- see #3\n\n### Depends on\n#164, #165. Part of #163. Blocks #166.\n\n### Risks\n#9',
      ),
    ).toEqual([164, 165]);
    expect(dependsOnIssues('### Depends on\nNothing. Part of #163. Blocks #165, #166.')).toEqual(
      [],
    );
    expect(dependsOnIssues('### Depends on\r\n#4.\r\n\r\n---\r\n> Depends on #8')).toEqual([4]);
  });

  it('stops at a Relates to, Related to or See also, which are not dependencies (#289)', () => {
    // chrischaps/flint#313 as an agent first filed it: read as depending on #317 too, and #317
    // said the same of #313, a cycle that froze epic flint#260 (#288).
    expect(
      dependsOnIssues(
        '### Depends on\n#265. Relates to #270 and #317 (its per-cell target is what a text ' +
          'readback needs). Part of #260.\n\n### Sizing\n**Impact: low.**',
      ),
    ).toEqual([265]);
    expect(dependsOnIssues('### Depends on\n#4, #5. Related to #6.')).toEqual([4, 5]);
    expect(dependsOnIssues('### Depends on\nNothing. See also #7.')).toEqual([]);
    expect(dependsOnIssues('**Depends on:** #3; relates to #9')).toEqual([3]);
    // As #313 reads now, and as Request Work writes it: the relations under their own heading.
    expect(
      dependsOnIssues(
        '### Depends on\n#265. Part of #260.\n\n### Related\nRelates to #270 and #317.',
      ),
    ).toEqual([265]);
  });

  it('skips a ticket named by its title, and a ref into another repo', () => {
    expect(dependsOnIssues('### Depends on\n"Add the thing", #12, other/repo#4.')).toEqual([12]);
  });

  it('reads a hand-written Depends on line when there is no section', () => {
    expect(dependsOnIssues('Some text.\n\n**Depends on:** #12 and #14\n')).toEqual([12, 14]);
    expect(dependsOnIssues('- Depends on #3. Blocks #4.')).toEqual([3]);
    expect(dependsOnIssues('This depends on nothing; see #3.')).toEqual([]);
  });
});

describe('saysDependsOn (#183)', () => {
  it("hears Request Work's Nothing. as an answer, as much as a list of issues", () => {
    // chrischaps/signal-epic-sandbox#2, the first ticket of an epic Request Work filed.
    expect(
      saysDependsOn('### Why\nA.\n\n### Depends on\nNothing. Part of #1. Blocks #3, #4.'),
    ).toBe(true);
    expect(saysDependsOn('### Depends on\r\nNone.\r\n\r\n### Risks\r\nlow')).toBe(true);
    expect(saysDependsOn('### Depends on\n#164, #165. Part of #163.')).toBe(true);
    expect(saysDependsOn('**Depends on:** nothing, it starts the epic.')).toBe(true);
    expect(saysDependsOn('- Depends on #3.')).toBe(true);
  });

  it('hears nothing in a body without the section, or one Signal cannot read', () => {
    expect(saysDependsOn('')).toBe(false);
    expect(saysDependsOn('### Scope\n- the thing\n\n### Done when\n- [ ] done')).toBe(false);
    // Not a line of its own: prose, not an answer.
    expect(saysDependsOn('This depends on nothing; see #3.')).toBe(false);
    // Says something, but nothing that names an issue here: the warning should stand.
    expect(saysDependsOn('### Depends on\n"Add the thing", other/repo#4.')).toBe(false);
    // Other relations are not dependencies.
    expect(saysDependsOn('### Depends on\nPart of #163. Blocks #165.')).toBe(false);
    expect(saysDependsOn('### Depends on\nRelates to #270. See also #317.')).toBe(false);
  });
});
