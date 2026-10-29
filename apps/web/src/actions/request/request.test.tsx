import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  emptySnapshot,
  requestWorkSkill,
  type Project,
  type RequestWorkStatus,
  type Run,
  type Skill,
} from '@signal/shared';
import { useSignal } from '../../store/signal';
import { commandsFor, type CommandContext } from '../seams';
import { openSkillRun, useSkillRunStore } from '../runs/skillRun';
import { dockFor } from '../skills/model';
import { Readiness, RequestSlot } from './RequestPane';
import { requestCommands } from './commands';
import { EMPTY_DRAFT, inputsFor, paneRun, useRequestStore } from './request';

const P = 'chrischaps/the-capitol';

const skill: Skill = {
  id: 'global:request-work',
  name: 'request-work',
  source: 'global',
  projectId: null,
  path: '/home/.claude/skills/request-work/SKILL.md',
  description: 'Turn a described feature or bug into proposed tickets.',
  dashboard: {
    label: 'Request work',
    scope: 'project',
    icon: 'inbox',
    inputs: [
      { name: 'request', label: 'What should change?', type: 'text', required: true },
      { name: 'images', label: 'Screenshots', type: 'images', required: false, max: 6 },
      { name: 'kind', label: 'Kind', type: 'choice', required: false, options: ['feature', 'bug'] },
    ],
    result: 'json',
    schema: '/home/.claude/skills/request-work/result.schema.json',
  },
};
/** An install from before #107: no `kind` input. */
const older: Skill = {
  ...skill,
  dashboard: { ...skill.dashboard!, inputs: skill.dashboard!.inputs.slice(0, 2) },
};

const project = { id: P, name: 'The Capitol', aliases: [], remote: null } as unknown as Project;

const run = (over: Partial<Run>): Run => ({
  id: 'r1',
  kind: 'skill',
  args: [],
  status: 'running',
  startedAt: '2026-10-29T18:00:00.000Z',
  endedAt: null,
  sessionId: null,
  result: null,
  target: null,
  url: null,
  projectId: P,
  issueN: null,
  skillId: skill.id,
  ...over,
});

const byId = (...runs: Run[]) => Object.fromEntries(runs.map((r) => [r.id, r]));

const state = (runs: Run[] = [], skills: Skill[] = [skill]) => ({
  ...emptySnapshot(),
  projects: { [P]: project },
  skills: Object.fromEntries(skills.map((s) => [s.id, s])),
  runs: byId(...runs),
});

const EXAMPLE = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL('../../../../../skills/request-work/examples/pin-projects.json', import.meta.url),
    ),
    'utf8',
  ),
) as { tickets: { title: string }[] };

beforeEach(() => {
  useRequestStore.setState({ open: null, drafts: {}, error: null, busy: false });
  useSignal.setState({ state: state() });
});
afterEach(() => {
  vi.unstubAllGlobals();
  useSkillRunStore.getState().close();
});

describe('which request-work skill a project runs', () => {
  it('takes the project’s own copy, then the global one, never another project’s', () => {
    const mine: Skill = { ...skill, id: `repo:${P}:request-work`, source: 'repo', projectId: P };
    const theirs: Skill = { ...mine, id: 'repo:x/y:request-work', projectId: 'x/y' };
    const all = Object.fromEntries([skill, mine, theirs].map((s) => [s.id, s]));
    expect(requestWorkSkill(all, P)?.id).toBe(mine.id);
    expect(requestWorkSkill(all, 'other/repo')?.id).toBe(skill.id);
    expect(requestWorkSkill({ [theirs.id]: theirs }, P)).toBeNull();
  });
});

describe('the draft (#107)', () => {
  it('sends the text, the images’ ids, and a said kind only to a skill that takes one', () => {
    const draft = {
      ...EMPTY_DRAFT,
      text: 'The hall label\noverlaps the minimap.',
      kind: 'bug' as const,
      images: [{ id: 'a'.repeat(64), name: 'shot.png', size: '1366 × 768' }],
    };
    expect(inputsFor(skill, draft)).toEqual({
      request: draft.text,
      images: ['a'.repeat(64)],
      kind: 'bug',
    });
    expect(inputsFor(older, draft)).not.toHaveProperty('kind');
    expect(inputsFor(skill, { ...draft, kind: 'decide', images: [] })).toEqual({
      request: draft.text,
    });
  });

  it('is kept per project, and a half-typed one survives a reload', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    });
    vi.resetModules();
    const first = await import('./request');
    first.useRequestStore.getState().edit(P, { text: 'Walkers should go round by the bri' });
    first.useRequestStore.getState().edit('other/repo', { text: 'something else' });

    vi.resetModules(); // the reload
    const again = await import('./request');
    const drafts = again.useRequestStore.getState().drafts;
    expect(drafts[P]?.text).toBe('Walkers should go round by the bri');
    expect(drafts['other/repo']?.text).toBe('something else');
  });

  it('records the run it started, and keeps every word when the start is refused', async () => {
    const posts: unknown[] = [];
    const answer = { status: 202, body: { run: run({ id: 'fresh' }) } as object };
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      posts.push(JSON.parse(String(init.body)));
      return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
    });
    const { edit, submit } = useRequestStore.getState();
    edit(P, { text: 'Two lines\nof request' });
    await submit(P, skill);
    expect(posts).toEqual([
      { skillId: skill.id, projectId: P, inputs: { request: 'Two lines\nof request' } },
    ]);
    expect(useRequestStore.getState().drafts[P]).toMatchObject({
      text: 'Two lines\nof request',
      runId: 'fresh',
    });

    edit(P, { runId: null });
    answer.status = 400;
    answer.body = { error: 'Screenshots: no upload abc' };
    await submit(P, skill);
    expect(useRequestStore.getState().error).toBe('Screenshots: no upload abc');
    expect(useRequestStore.getState().drafts[P]).toMatchObject({
      text: 'Two lines\nof request',
      runId: null,
    });
  });
});

describe('reopening shows the run, never a second one (#98)', () => {
  it('shows the draft’s run, else one going in this project, else the form', () => {
    const mine = run({ id: 'mine', status: 'done', endedAt: '2026-10-29T18:02:00Z' });
    const going = run({ id: 'going', startedAt: '2026-10-29T18:05:00Z' });
    const elsewhere = run({ id: 'elsewhere', projectId: 'x/y' });
    const runs = byId(mine, going, elsewhere);
    expect(paneRun(runs, skill.id, P, { ...EMPTY_DRAFT, runId: 'mine' })?.id).toBe('mine');
    expect(paneRun(runs, skill.id, P, EMPTY_DRAFT)?.id).toBe('going');
    expect(paneRun(byId(mine, elsewhere), skill.id, P, EMPTY_DRAFT)).toBeNull();
  });

  it('opens request-work runs from the tray in this pane, not the generic overlay', () => {
    openSkillRun({ skillId: skill.id, projectId: P, runId: 'r1' });
    expect(useRequestStore.getState().open).toEqual({ projectId: P });
    expect(useRequestStore.getState().drafts[P]?.runId).toBe('r1');
    expect(useSkillRunStore.getState().open).toBeNull();
  });
});

describe('the ways in', () => {
  const ctx = (projectId: string | null): CommandContext => ({
    state: state(),
    projectId,
    navigate: () => {},
  });

  it('has its own button, so the dock and the generic verbs leave the skill out', () => {
    expect(dockFor(state().skills, P).featured).toEqual([]);
    const labels = commandsFor(ctx(P)).map((c) => c.label);
    expect(labels).not.toContain('Request work');
    expect(labels).not.toContain('run Request work');
    expect(labels).toEqual(
      expect.arrayContaining(['request work in The Capitol', 'report a bug in The Capitol']),
    );
  });

  it('“report a bug in …” opens the same pane with the kind set', () => {
    requestCommands(ctx(null))
      .find((c) => c.label === 'report a bug in The Capitol')!
      .run(ctx(null));
    expect(useRequestStore.getState().open).toEqual({ projectId: P });
    expect(useRequestStore.getState().drafts[P]?.kind).toBe('bug');
  });
});

describe('the pane', () => {
  // A server render reads each store's initial state; point that at the state the test set.
  const render = () => {
    for (const store of [useRequestStore, useSignal, useSkillRunStore] as const)
      Object.assign(store.getInitialState(), store.getState());
    // The proposal panel (#108) navigates to Issue focus, so it wants a router.
    return renderToStaticMarkup(
      <MemoryRouter>
        <RequestSlot />
      </MemoryRouter>,
    );
  };

  it('is one field with a quiet placeholder, the pictures, and the kind', () => {
    useRequestStore.getState().show(P);
    const html = render();
    expect(html).toContain('Request work in The Capitol');
    expect(html).toContain(
      'placeholder="What should change? A feature, a bug, an idea; as rough as you like."',
    );
    expect(html).toContain('paste a screenshot');
    expect(html).toContain('Let the agent decide');
    expect(html).toContain('ctrl ↵');
    // An empty field can't be sent.
    expect(html).toMatch(/<button[^>]*disabled[^>]*>request/);
  });

  it('says when the skill isn’t installed, and still lets you write', () => {
    useSignal.setState({ state: state([], []) });
    useRequestStore.getState().show(P);
    const html = render();
    expect(html).toContain('The request-work skill isn’t installed');
    expect(html).toContain('<textarea');
  });

  it('while it runs: the request as sent, a live trace, and a close that keeps it going', () => {
    useSignal.setState({ state: state([run({ id: 'r1' })]) });
    useRequestStore
      .getState()
      .edit(P, { text: 'Walkers should go round by the bridge', runId: 'r1' });
    useRequestStore.getState().show(P);
    const html = render();
    expect(html).toContain('Reading The Capitol…');
    expect(html).toContain('<blockquote class="req-quote">Walkers should go round by the bridge');
    expect(html).toContain('data-live="true"');
    expect(html).toContain('keep running in background');
    expect(html).not.toContain('<textarea');
  });

  it('when it’s back: the proposal panel, ticket by ticket, to review and file (#108)', () => {
    const done = run({
      id: 'r1',
      status: 'done',
      endedAt: '2026-10-29T18:01:52Z',
      result: EXAMPLE,
    });
    useSignal.setState({ state: state([done]) });
    useRequestStore.getState().show(P, { runId: 'r1' });
    const html = render();
    expect(html).toContain('A proposal for The Capitol');
    for (const t of EXAMPLE.tickets) expect(html).toContain(t.title.replace(/'/g, '&#x27;'));
    expect(html).toContain('aria-label="Proposed tickets"');
    expect(html).toContain('Nothing is filed until you press it');
    expect(html).toContain('Ask again');
    expect(html).toContain('took 1 m 52 s');
  });

  it('when it failed: why, and the draft to try again with', () => {
    const failed = run({
      id: 'r1',
      status: 'failed',
      endedAt: '2026-10-29T18:00:30Z',
      result: { error: 'gh: not logged in' },
    });
    useSignal.setState({ state: state([failed]) });
    useRequestStore.getState().edit(P, { text: 'keep me', runId: 'r1' });
    useRequestStore.getState().show(P);
    const html = render();
    expect(html).toContain('gh: not logged in');
    expect(html).toContain('your draft is kept');
    expect(html).toContain('edit and try again…');
  });
});

describe('an installed copy behind Signal’s (#101)', () => {
  const status = (over: Partial<RequestWorkStatus>): RequestWorkStatus => ({
    gh: 'ok',
    ghSaid: null,
    installable: false,
    installed: 'current',
    behind: [],
    ...over,
  });
  const ready = (s: Skill, st: RequestWorkStatus) =>
    renderToStaticMarkup(<Readiness skill={s} status={st} onInstalled={() => {}} />);

  it('says which files differ and offers the update, without blocking the send', () => {
    const html = ready(
      skill,
      status({ installed: 'behind', behind: ['SKILL.md', 'scripts/file.mjs'] }),
    );
    expect(html).toContain('behind Signal’s');
    expect(html).toContain('2 files differ');
    expect(html).toContain('scripts/file.mjs');
    expect(html).toContain('update from Signal’s copy');
  });

  it('says nothing when current, or when the project runs its own copy', () => {
    expect(ready(skill, status({}))).toBe('');
    const own: Skill = { ...skill, id: `repo:${P}:request-work`, source: 'repo', projectId: P };
    expect(ready(own, status({ installed: 'behind', behind: ['SKILL.md'] }))).toBe('');
  });
});
