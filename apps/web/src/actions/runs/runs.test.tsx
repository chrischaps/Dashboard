import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptySnapshot, type Run, type Skill } from '@signal/shared';
import { commandsFor, skillPanelFor, type CommandContext } from '../seams';
import { JsonPanel } from '../JsonPanel';
import { HaikuPanel } from './HaikuPanel';
import { SweepPanel } from './sweep/SweepPanel';
import { RunFailure } from './SkillRunSlot';
import { skillRunCommands } from './commands';
import { useSignal } from '../../store/signal';
import {
  openSkillRun,
  resumeRun,
  runTime,
  runsAsPanel,
  runsOf,
  skillAsksFirst,
  skillRunMark,
  trayOf,
  useSkillRunStore,
  type Seen,
} from './skillRun';

const haiku: Skill = {
  id: 'repo:chrischaps/dashboard:status-haiku',
  name: 'status-haiku',
  source: 'repo',
  projectId: 'chrischaps/dashboard',
  path: '/dev/Dashboard/.claude/skills/status-haiku/SKILL.md',
  description: 'Write one haiku.',
  dashboard: {
    label: 'Status haiku',
    scope: 'project',
    icon: 'feather',
    inputs: [{ name: 'subject', label: 'Subject', type: 'string', required: false }],
    result: 'json',
    schema: '/dev/Dashboard/.claude/skills/status-haiku/result.schema.json',
  },
};
const plain: Skill = {
  ...haiku,
  id: 'global:plain',
  name: 'plain',
  source: 'global',
  projectId: null,
  dashboard: null,
};

const run = (over: Partial<Run>): Run => ({
  id: 'r1',
  kind: 'skill',
  args: ['-p', '/status-haiku', '--model', 'haiku'],
  status: 'done',
  startedAt: '2026-10-28T20:00:00.000Z',
  endedAt: '2026-10-28T20:00:07.250Z',
  sessionId: null,
  result: null,
  target: null,
  url: null,
  projectId: 'chrischaps/dashboard',
  issueN: null,
  skillId: haiku.id,
  ...over,
});

const ctx = (runs: Run[] = []): CommandContext => ({
  state: {
    ...emptySnapshot(),
    skills: { [haiku.id]: haiku, [plain.id]: plain },
    runs: Object.fromEntries(runs.map((r) => [r.id, r])),
  },
  projectId: 'chrischaps/dashboard',
  navigate: () => {},
});

afterEach(() => useSkillRunStore.getState().close());

describe('skill runs (#26)', () => {
  it('runs only skills with a JSON result and a schema as panels', () => {
    expect(runsAsPanel(haiku)).toBe(true);
    expect(runsAsPanel(plain)).toBe(false);
    expect(runsAsPanel({ ...haiku, dashboard: { ...haiku.dashboard!, schema: null } })).toBe(false);
  });

  it('says a skill asks first unless a click runs it at once (#73)', () => {
    expect(skillAsksFirst(haiku)).toBe(true); // its inputs form
    expect(skillAsksFirst(plain)).toBe(true); // the launch form
    expect(skillAsksFirst({ ...haiku, dashboard: { ...haiku.dashboard!, inputs: [] } })).toBe(
      false,
    );
  });

  it('offers "run <skill>", and its last result once it has one', () => {
    expect(skillRunCommands(ctx()).map((c) => c.label)).toEqual(['run Status haiku']);
    const cmds = skillRunCommands(
      ctx([run({ id: 'old', startedAt: '2026-10-27T00:00:00Z' }), run({})]),
    );
    expect(cmds.map((c) => c.label)).toEqual(['run Status haiku', 'last Status haiku result']);
    cmds[1]!.run(ctx());
    expect(useSkillRunStore.getState().open).toEqual({
      skillId: haiku.id,
      projectId: 'chrischaps/dashboard',
      runId: 'r1',
    });
    expect(commandsFor(ctx()).map((c) => c.id)).toContain(`skill-run:${haiku.id}`);
  });

  it('keeps a skill’s runs newest first and says how long each took', () => {
    const runs = [
      run({ id: 'a', startedAt: '2026-10-28T19:00:00Z' }),
      run({ id: 'b' }),
      run({ id: 'c', skillId: 'x' }),
    ];
    expect(
      runsOf(Object.fromEntries(runs.map((r) => [r.id, r])), haiku.id).map((r) => r.id),
    ).toEqual(['b', 'a']);
    expect(runTime(run({}))).toBe('7.3 s');
    expect(runTime(run({ endedAt: '2026-10-28T20:01:05.000Z' }))).toBe('1 m 05 s');
  });

  it('says what a denied run tried and what to do, in plain words (#90, #195)', () => {
    const result = {
      error: "the agent tried something this skill isn't allowed to do, so the run stopped",
      denials: [{ tool: 'Bash', input: 'powershell -File "C:\\x\\inventory.ps1" -Json' }],
      said: 'INVENTORY DID NOT RUN',
    };
    const html = renderToStaticMarkup(
      <RunFailure
        run={run({ status: 'failed', result })}
        skill={haiku}
        again="edit and try again…"
      />,
    );
    const headline = html.slice(0, html.indexOf('</p>'));
    expect(headline).toContain('Stopped');
    expect(headline).toContain('isn’t allowed to');
    expect(headline).not.toMatch(/allowed-tools|prompt/);
    expect(html).toContain('<code>Bash</code>');
    expect(html).toContain('inventory.ps1&quot; -Json');
    expect(html).toContain('INVENTORY DID NOT RUN');
    expect(html).toContain('<b>edit and try again…</b>');
    expect(html).toContain('report /status-haiku, with the command above');
    // The author's detail is still there, folded away.
    expect(html).toMatch(/<details[^>]*><summary>for the skill’s author<\/summary>.*allowed-tools/);
    // A run from before #195 reads the same: the words come from the denials, not the error.
    const old = renderToStaticMarkup(
      <RunFailure
        run={run({
          status: 'failed',
          result: { ...result, error: 'claude denied a tool call: … allowed-tools must grant it' },
        })}
        skill={haiku}
      />,
    );
    expect(old).not.toContain('claude denied');
    expect(old).toContain('Run it again');
    // A plain failure stays as it was.
    const plainHtml = renderToStaticMarkup(
      <RunFailure run={run({ status: 'failed', result: { error: 'boom' } })} skill={haiku} />,
    );
    expect(plainHtml).toContain('Failed');
    expect(plainHtml).not.toContain('run-denials');
  });

  it('draws status-haiku in its own panel, and anything else as JSON', () => {
    expect(skillPanelFor('status-haiku')).toBe(HaikuPanel);
    expect(skillPanelFor('sweep')).toBe(SweepPanel);
    expect(skillPanelFor('engineering:debug')).toBe(JsonPanel);
    const result = {
      title: 'Night build',
      lines: [
        { text: 'green checks in the dark', syllables: 5 },
        { text: 'a branch waits for <b>light</b>', syllables: 8 },
        { text: 'first frost on the glass', syllables: 5 },
      ],
      kigo: 'first frost',
      mood: 'hushed',
    };
    const html = renderToStaticMarkup(
      <HaikuPanel run={run({ result })} skill={haiku} result={result} />,
    );
    expect(html).toContain('data-mood="hushed"');
    expect(html).toContain('<mark class="haiku-kigo">first frost</mark>');
    // Text, never markup; and the long line says so.
    expect(html).toContain('&lt;b&gt;light&lt;/b&gt;');
    expect(html).toContain('data-off="true"');
    expect(html.match(/data-kind="over"/g)).toHaveLength(1);
    // Not a haiku: the JSON fallback.
    expect(renderToStaticMarkup(<HaikuPanel run={run({})} skill={haiku} result={[1]} />)).toContain(
      'raw result',
    );
  });
});

describe('runs that go on without you (#98)', () => {
  const byId = (...rs: Run[]) => Object.fromEntries(rs.map((r) => [r.id, r]));
  const seen = (...ids: string[]): Seen => ({ since: '2026-10-28T00:00:00Z', ids: new Set(ids) });
  const going = run({
    id: 'going',
    status: 'running',
    endedAt: null,
    startedAt: '2026-10-28T21:00:00Z',
  });
  const unread = run({ id: 'unread' });
  const old = run({
    id: 'old',
    startedAt: '2026-10-27T00:00:00Z',
    endedAt: '2026-10-27T00:10:00Z',
  });

  it('finds the run still going first, then an answer you have not seen, else none', () => {
    expect(resumeRun(byId(unread, going), haiku.id, seen())?.id).toBe('going');
    expect(resumeRun(byId(unread, old), haiku.id, seen())?.id).toBe('unread');
    expect(resumeRun(byId(unread, old), haiku.id, seen('unread'))).toBeNull();
    // Ended before this browser began counting: not news.
    expect(resumeRun(byId(old), haiku.id, seen())).toBeNull();
  });

  it('marks a skill running, ready or failed, and fills the tray running first', () => {
    expect(skillRunMark(byId(going), haiku.id, seen())?.mark).toBe('running');
    expect(skillRunMark(byId(unread), haiku.id, seen())?.mark).toBe('ready');
    const broke = run({
      id: 'broke',
      skillId: 'global:sweep',
      status: 'failed',
      result: { error: 'x' },
    });
    expect(skillRunMark(byId(broke), 'global:sweep', seen())?.mark).toBe('failed');
    expect(trayOf(byId(broke, going, old), seen()).map((t) => t.run.id)).toEqual([
      'going',
      'broke',
    ]);
    expect(trayOf(byId(old), seen())).toEqual([]);
  });

  it('reopens the run going instead of starting another, and starts one when there is none', () => {
    useSkillRunStore.setState({ seen: seen() });
    useSignal.setState({ state: { ...emptySnapshot(), runs: byId(going) } });
    openSkillRun({ skillId: haiku.id, projectId: null, runId: null });
    expect(useSkillRunStore.getState().open?.runId).toBe('going');

    useSignal.setState({ state: { ...emptySnapshot(), runs: byId(old) } });
    openSkillRun({ skillId: haiku.id, projectId: null, runId: null });
    expect(useSkillRunStore.getState().open?.runId).toBeNull();
  });

  it('reads what you had seen back as the page loads', async () => {
    const saved = JSON.stringify({ since: '2026-10-28T00:00:00Z', ids: ['unread'] });
    vi.stubGlobal('localStorage', { getItem: () => saved, setItem: () => {} });
    vi.resetModules();
    try {
      const fresh = await import('./skillRun');
      const { seen } = fresh.useSkillRunStore.getState();
      expect(seen.since).toBe('2026-10-28T00:00:00Z');
      expect([...seen.ids]).toEqual(['unread']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('remembers what you have read', () => {
    useSkillRunStore.setState({ seen: seen() });
    useSkillRunStore.getState().markSeen('unread');
    expect(resumeRun(byId(unread), haiku.id, useSkillRunStore.getState().seen)).toBeNull();
  });
});
