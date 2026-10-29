import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOKEN_HEADER, dockedSkills, type SkillDoc } from '@signal/shared';
import { createApp } from '../app.js';
import { contextFor } from '../collectors/collector.js';
import { diffSkills, skillsCollector } from '../collectors/skills.js';
import { loadConfig } from '../config.js';
import { Store } from '../store/store.js';
import { parseSkill, scanSkills, type SkillDir } from './read.js';

let root: string;
let claudeHome: string;
let capitol: string;
let dashboard: string;

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

const SWEEP = `---
name: sweep
description: Find stale work and what it costs.
dashboard:
  label: Sweep
  scope: global
  icon: broom
  inputs: []
  result: json
  schema: ./result.schema.json
---

# Sweep
`;

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'signal-skills-'))).replaceAll('\\', '/');
  claudeHome = `${root}/.claude`;
  capitol = `${root}/TheCapitol`;
  dashboard = `${root}/Dashboard`;
  write(`${claudeHome}/skills/sweep/SKILL.md`, SWEEP);
  write(`${claudeHome}/skills/sweep/result.schema.json`, '{}');
  // The app's synced skills sit one level deeper and aren't skills of their own.
  write(`${claudeHome}/skills/synced/bucket/docx/SKILL.md`, '---\nname: docx\n---\n');
  write(
    `${capitol}/.claude/skills/next-issue/SKILL.md`,
    '---\nname: next-issue\ndescription: Pick up the next issue.\n---\n\n# next-issue\n',
  );
  mkdirSync(`${dashboard}/.claude`, { recursive: true });
  // One enabled plugin with a skill, one disabled, one synced by the app.
  write(
    `${claudeHome}/settings.json`,
    JSON.stringify({ enabledPlugins: { 'eng@market': true, 'off@market': false } }),
  );
  write(
    `${claudeHome}/plugins/installed_plugins.json`,
    JSON.stringify({
      version: 2,
      plugins: {
        'eng@market': [{ installPath: `${root}/plugins/eng` }],
        'off@market': [{ installPath: `${root}/plugins/off` }],
      },
    }),
  );
  write(
    `${root}/plugins/eng/skills/debug/SKILL.md`,
    '---\nname: debug\ndescription: Debug.\n---\n',
  );
  write(`${root}/plugins/off/skills/nope/SKILL.md`, '---\nname: nope\n---\n');
  const bucket = `${claudeHome}/plugins/synced/b1`;
  write(`${bucket}/manifest.json`, JSON.stringify({ plugins: [{ name: 'engineering' }] }));
  write(
    `${bucket}/engineering~g2/.claude-plugin/plugin.json`,
    JSON.stringify({ name: 'engineering' }),
  );
  write(`${bucket}/engineering~g2/skills/standup/SKILL.md`, '---\nname: standup\n---\n');
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const projects = () => [
  { id: 'chrischaps/TheCapitol', path: capitol },
  { id: 'chrischaps/Dashboard', path: dashboard },
];

describe('scanSkills', () => {
  it('finds global, repo and enabled plugin skills, and nothing else', async () => {
    const skills = await scanSkills({ claudeHome, projects: projects() });
    expect(skills.map((s) => s.id).sort()).toEqual([
      'global:sweep',
      'plugin:eng:debug',
      'plugin:engineering:standup',
      'repo:chrischaps/TheCapitol:next-issue',
    ]);
    const sweep = skills.find((s) => s.id === 'global:sweep')!;
    expect(sweep).toMatchObject({
      name: 'sweep',
      source: 'global',
      projectId: null,
      description: 'Find stale work and what it costs.',
      dashboard: {
        label: 'Sweep',
        scope: 'global',
        icon: 'broom',
        inputs: [],
        result: 'json',
        schema: `${claudeHome}/skills/sweep/result.schema.json`,
      },
    });
    expect(sweep.problem).toBeUndefined();
    expect(skills.find((s) => s.id === 'plugin:eng:debug')!.name).toBe('eng:debug');
  });

  it('docks next-issue on The Capitol only, and global skills everywhere', async () => {
    const skills = Object.fromEntries(
      (await scanSkills({ claudeHome, projects: projects() })).map((s) => [s.id, s]),
    );
    const names = (projectId: string | null) => dockedSkills(skills, projectId).map((s) => s.name);
    expect(names('chrischaps/TheCapitol')).toContain('next-issue');
    expect(names('chrischaps/Dashboard')).not.toContain('next-issue');
    expect(names(null)).not.toContain('next-issue');
    for (const where of [null, 'chrischaps/TheCapitol', 'chrischaps/Dashboard'])
      expect(names(where)[0]).toBe('sweep');
  });
});

describe('parseSkill', () => {
  const at: SkillDir = { dir: '/x', source: 'global', projectId: null, plugin: null };

  it('keeps a skill whose frontmatter is broken, saying why', () => {
    const s = parseSkill('/x/a/SKILL.md', '---\nname: [unclosed\n---\n', at, 'a');
    expect(s).toMatchObject({ id: 'global:a', name: 'a', dashboard: null });
    expect(s.problem).toMatch(/frontmatter/);
  });

  it('fills dashboard defaults and checks the block', () => {
    const text = `---
name: memo
dashboard:
  scope: issue
  inputs:
    - issue
    - { name: tone, type: choice, options: [short, long], default: short }
    - { name: bad, type: colour }
  result: json
---
`;
    const s = parseSkill('/x/memo/SKILL.md', text, at, 'memo');
    expect(s.dashboard).toEqual({
      label: 'memo',
      scope: 'issue',
      icon: null,
      inputs: [
        { name: 'issue', label: 'issue', type: 'string', required: false },
        {
          name: 'tone',
          label: 'tone',
          type: 'choice',
          required: false,
          default: 'short',
          options: ['short', 'long'],
        },
      ],
      result: 'json',
      schema: null,
    });
    expect(s.problem).toContain('type "colour" is unknown');
    expect(s.problem).toContain('result is json but has no schema');
  });

  it('reads resultFile for a json result only (#120)', () => {
    const block = (extra: string) =>
      parseSkill('/x/s/SKILL.md', `---\nname: s\ndashboard:\n${extra}\n---\n`, at, 's');
    expect(block('  result: json\n  resultFile: true').dashboard?.resultFile).toBe(true);
    expect(block('  result: json').dashboard).not.toHaveProperty('resultFile');
    const session = block('  resultFile: true');
    expect(session.dashboard).not.toHaveProperty('resultFile');
    expect(session.problem).toContain('dashboard.resultFile needs result: json');
    expect(block('  result: json\n  resultFile: yes please').problem).toContain(
      'dashboard.resultFile is not true or false',
    );
  });

  it('reads text and images inputs and their limits (#104)', () => {
    const text = `---
name: request
dashboard:
  inputs:
    - { name: body, label: What you want, type: text, required: true, maxLength: 8000 }
    - { name: shots, label: Screenshots, type: images, max: 2, maxBytes: 1048576 }
    - { name: notes, type: text }
---
`;
    const s = parseSkill('/x/request/SKILL.md', text, at, 'request');
    expect(s.problem).toBeUndefined();
    expect(s.dashboard?.inputs).toEqual([
      { name: 'body', label: 'What you want', type: 'text', required: true, maxLength: 8000 },
      {
        name: 'shots',
        label: 'Screenshots',
        type: 'images',
        required: false,
        max: 2,
        maxBytes: 1048576,
      },
      { name: 'notes', label: 'notes', type: 'text', required: false },
    ]);
  });

  it('refuses a limit on the wrong type, out of range, or an images default', () => {
    const text = `---
dashboard:
  inputs:
    - { name: a, type: string, maxLength: 10 }
    - { name: b, type: text, maxLength: 0 }
    - { name: c, type: images, maxBytes: 99999999 }
    - { name: d, type: images, max: 2.5 }
    - { name: e, type: images, default: x.png }
    - { name: f, type: text, max: 3 }
---
`;
    const s = parseSkill('/x/r/SKILL.md', text, at, 'r');
    expect(s.dashboard?.inputs).toEqual([]);
    expect(s.problem).toContain('dashboard.inputs.a: maxLength is for text inputs');
    expect(s.problem).toContain(
      'dashboard.inputs.b: maxLength must be a whole number from 1 to 100000',
    );
    expect(s.problem).toContain(
      'dashboard.inputs.c: maxBytes must be a whole number from 1 to 5242880',
    );
    expect(s.problem).toContain('dashboard.inputs.d: max must be a whole number from 1 to 20');
    expect(s.problem).toContain("dashboard.inputs.e: images can't have a default");
    expect(s.problem).toContain('dashboard.inputs.f: max is for images inputs');
  });

  it('keeps project- and issue-scoped skills off the Field', () => {
    const scoped = parseSkill('/x/m/SKILL.md', '---\ndashboard:\n  scope: project\n---\n', at, 'm');
    expect(dockedSkills({ [scoped.id]: scoped }, null)).toEqual([]);
    expect(dockedSkills({ [scoped.id]: scoped }, 'me/a')).toHaveLength(1);
  });
});

describe('the skills collector', () => {
  it('publishes the registry, and a rescan of the same files changes nothing', async () => {
    const store = Store.open({ path: ':memory:' });
    store.publishAll(
      projects().map((p) => ({
        kind: 'project.upserted' as const,
        project: { ...p, name: p.id, remote: null, aliases: [], hidden: false, links: [] },
      })),
    );
    const stop = await skillsCollector({ claudeHome, log: () => {} }).start(
      contextFor(store, 'skills'),
    );
    await waitFor(() => Object.keys(store.snapshot().skills).length === 4);
    await stop();

    const scan = await scanSkills({ claudeHome, projects: projects() });
    // The store round-trips every skill exactly.
    expect(diffSkills(store.snapshot(), scan)).toEqual([]);
    const withoutPlugins = scan.filter((s) => s.source !== 'plugin');
    expect(diffSkills(store.snapshot(), withoutPlugins)).toEqual([
      {
        kind: 'skills.synced',
        upserted: [],
        removed: ['plugin:eng:debug', 'plugin:engineering:standup'],
      },
    ]);
    store.close();
  });
});

describe('the skills collector, watching', () => {
  it('sees a skill appear in a project and go again', async () => {
    const store = Store.open({ path: ':memory:' });
    store.publish({
      kind: 'project.upserted',
      project: {
        id: 'chrischaps/Dashboard',
        name: 'Signal',
        path: dashboard,
        remote: null,
        aliases: [],
        hidden: false,
        links: [],
      },
    });
    const stop = await skillsCollector({
      claudeHome,
      debounceMs: 20,
      rescanMs: 60_000,
      log: () => {},
    }).start(contextFor(store, 'skills'));
    const id = 'repo:chrischaps/Dashboard:release';
    try {
      await waitFor(() => 'global:sweep' in store.snapshot().skills);
      write(`${dashboard}/.claude/skills/release/SKILL.md`, '---\nname: release\n---\n');
      await waitFor(() => id in store.snapshot().skills);
      rmSync(`${dashboard}/.claude/skills`, { recursive: true, force: true });
      await waitFor(() => !(id in store.snapshot().skills));
    } finally {
      await stop();
      store.close();
    }
  });
});

describe('GET /api/skills/doc', () => {
  it('serves a registered SKILL.md behind the token, and nothing else', async () => {
    const home = mkdtempSync(join(tmpdir(), 'signal-home-'));
    const config = loadConfig(['--dev'], { SIGNAL_HOME: home });
    const store = Store.open({ path: ':memory:' });
    const sweep = (await scanSkills({ claudeHome, projects: [] })).find(
      (s) => s.id === 'global:sweep',
    )!;
    store.publish({ kind: 'skills.synced', upserted: [sweep], removed: [] });
    const app = createApp(config, { store });
    const url = (id: string) =>
      `http://127.0.0.1:${config.port}/api/skills/doc?id=${encodeURIComponent(id)}`;
    const auth = { headers: { [TOKEN_HEADER]: config.token } };

    expect((await app.request(url('global:sweep'))).status).toBe(403);
    const ok = await app.request(url('global:sweep'), auth);
    expect(ok.status).toBe(200);
    const doc = (await ok.json()) as SkillDoc;
    expect(doc.skill.id).toBe('global:sweep');
    expect(doc.body.trim()).toBe('# Sweep');
    expect((await app.request(url(sweep.path), auth)).status).toBe(404);
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
});

async function waitFor(ok: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}
