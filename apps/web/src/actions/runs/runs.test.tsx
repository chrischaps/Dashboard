import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { emptySnapshot, type Run, type Skill } from '@signal/shared';
import { commandsFor, skillPanelFor, type CommandContext } from '../seams';
import { JsonPanel } from '../JsonPanel';
import { HaikuPanel } from './HaikuPanel';
import { SweepPanel } from './sweep/SweepPanel';
import { RunFailure } from './SkillRunSlot';
import { skillRunCommands } from './commands';
import { runTime, runsAsPanel, runsOf, skillAsksFirst, useSkillRunStore } from './skillRun';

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

  it('lists the tool calls a failed run had denied, and what the skill said (#90)', () => {
    const result = {
      error:
        "claude denied a tool call: nobody can approve a prompt in a skill run, so the skill's allowed-tools must grant it",
      denials: [{ tool: 'Bash', input: 'powershell -File "C:\\x\\inventory.ps1" -Json' }],
      said: 'INVENTORY DID NOT RUN',
    };
    const html = renderToStaticMarkup(
      <RunFailure run={run({ status: 'failed', result })} skill={haiku} />,
    );
    expect(html).toContain('Tools denied');
    expect(html).toContain('<code>Bash</code>');
    expect(html).toContain('inventory.ps1&quot; -Json');
    expect(html).toContain('<p class="run-said">INVENTORY DID NOT RUN</p>');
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
