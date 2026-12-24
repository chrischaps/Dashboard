import { describe, expect, it } from 'vitest';
import type { Snapshot } from '@signal/shared';
import { contextFor } from './collector.js';
import {
  diffSessions,
  issueIn,
  parseAgents,
  projectFor,
  sessionsCollector,
  statusOf,
  type CliSession,
} from './sessions.js';
import { Store } from '../store/store.js';

const MB = 1024 * 1024;
const NOW = new Date('2026-10-28T12:00:00Z');

// The shape `claude agents --json` printed on 2026-10-28 (Claude Code 2.1.309).
const CLI: CliSession[] = [
  {
    pid: 48180,
    cwd: 'C:\\Users\\chris\\dev\\TheCapitol',
    kind: 'interactive',
    startedAt: 1793188765813,
    sessionId: 'b1d1cc4a',
    name: '#552 Swarm plank bots stuck on the kiln',
    status: 'idle',
  },
  {
    pid: 57556,
    cwd: 'C:\\Users\\chris\\dev\\Dashboard\\.claude\\worktrees\\m1-9-sessions-7a9f36',
    kind: 'interactive',
    startedAt: 1793206151605,
    sessionId: '4124beac',
    name: 'M1 #9 · Sessions collector',
    status: 'busy',
  },
  {
    pid: 50104,
    cwd: 'C:\\Users\\chris\\dev',
    kind: 'interactive',
    sessionId: '7f00aa11',
    name: 'Development dashboard planning',
    status: 'idle',
  },
];

/** A store that knows the Capitol and Signal, as the registry would have left it. */
function seeded(): Store {
  const store = Store.open({ path: ':memory:' });
  store.publishAll([
    {
      kind: 'project.upserted',
      project: {
        id: 'chrischaps/thecapitol',
        name: 'The Capitol',
        path: 'C:/Users/chris/dev/TheCapitol',
        remote: null,
        aliases: [],
        hidden: false,
        links: [],
      },
    },
    {
      kind: 'project.upserted',
      project: {
        id: 'chrischaps/dashboard',
        name: 'Signal',
        path: 'C:/Users/chris/dev/Dashboard',
        remote: null,
        aliases: [],
        hidden: false,
        links: [],
      },
    },
    {
      // A worktree registered somewhere else on disk still maps to its project.
      kind: 'worktree.upserted',
      worktree: {
        path: 'C:/Users/chris/dev/Capitol-480',
        projectId: 'chrischaps/thecapitol',
        branch: 'issue-480',
        issueN: 480,
        dirtyCount: 0,
        unmergedCount: 0,
        onDefault: false,
        sizeBytes: null,
        mtime: null,
      },
    },
  ]);
  return store;
}

function state(): Snapshot {
  const store = seeded();
  const snapshot = store.snapshot();
  store.close();
  return snapshot;
}

const rss = new Map([
  [48180, 280 * MB],
  [57556, 310 * MB],
  [50104, 190 * MB],
]);

describe('parseAgents', () => {
  it('keeps every row the CLI prints, in order', () => {
    expect(parseAgents(JSON.stringify(CLI))?.map((s) => s.pid)).toEqual([48180, 57556, 50104]);
  });

  it('returns null for output that is not a list, so a hiccup never ends every session', () => {
    expect(parseAgents('')).toBeNull();
    expect(parseAgents('Error: not logged in')).toBeNull();
    expect(parseAgents('{"pid":1}')).toBeNull();
  });

  it('drops rows without a pid or session id', () => {
    expect(parseAgents('[{"cwd":"x"},{"pid":1,"sessionId":"a","cwd":"x"}]')).toEqual([
      { pid: 1, sessionId: 'a', cwd: 'x', kind: 'interactive', name: 'a' },
    ]);
  });

  it('keeps a background session that is still starting (no pid yet), working, as pid 0', () => {
    // As `claude agents --json` printed #22's probe 0.4 s after `claude --bg` returned.
    const starting = {
      id: '60131a81',
      cwd: 'C:\\Users\\chris\\dev\\Dashboard',
      kind: 'background',
      startedAt: 1793240743500,
      sessionId: '60131a81-0000-0000-0000-000000000000',
      name: '#22 probe nopid',
      state: 'working',
    };
    const stopped = { ...starting, sessionId: 'b', state: 'stopped' };
    const [row, ...rest] = parseAgents(JSON.stringify([starting, stopped]))!;
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ pid: 0, status: 'working', name: '#22 probe nopid' });
    expect(statusOf(row!.status)).toBe('working');
  });
});

describe('linking', () => {
  it('finds the issue from #N anywhere in the name', () => {
    expect(issueIn('#552 Swarm plank bots stuck on the kiln')).toBe(552);
    expect(issueIn('M1 #9 · Sessions collector')).toBe(9);
    expect(issueIn('Project state')).toBeNull();
  });

  it('maps a cwd to the deepest project or worktree that holds it', () => {
    const s = state();
    expect(projectFor('C:\\Users\\chris\\dev\\TheCapitol', s)).toBe('chrischaps/thecapitol');
    // Windows gives one folder in any case; elsewhere case tells two folders apart.
    if (process.platform === 'win32')
      expect(projectFor('c:\\users\\chris\\dev\\TheCapitol\\server\\src', s)).toBe(
        'chrischaps/thecapitol',
      );
    expect(projectFor('C:\\Users\\chris\\dev\\Capitol-480', s)).toBe('chrischaps/thecapitol');
    expect(
      projectFor('C:\\Users\\chris\\dev\\Dashboard\\.claude\\worktrees\\m1-9-sessions-7a9f36', s),
    ).toBe('chrischaps/dashboard');
    expect(projectFor('C:\\Users\\chris\\dev', s)).toBeNull();
    // A sibling whose name only starts the same isn't inside.
    expect(projectFor('C:\\Users\\chris\\dev\\TheCapitolOld', s)).toBeNull();
  });

  it('turns busy into working and idle into idle', () => {
    expect(statusOf('busy')).toBe('working');
    expect(statusOf('idle')).toBe('idle');
    expect(statusOf(undefined)).toBe('done');
  });
});

describe('diffSessions', () => {
  it('publishes one session.status per CLI row, with memory, project and issue', () => {
    const events = diffSessions(state(), CLI, rss, NOW);
    expect(events.map((e) => e.kind)).toEqual(Array(3).fill('session.status'));
    const mine = events[1]!;
    expect(mine.kind === 'session.status' && mine.session).toMatchObject({
      sessionId: '4124beac',
      pid: 57556,
      projectId: 'chrischaps/dashboard',
      status: 'working',
      issueN: 9,
      rssBytes: 310 * MB,
      startedAt: new Date(1793206151605).toISOString(),
      seenAt: NOW.toISOString(),
    });
  });

  it('is quiet when nothing changed and memory moved less than a tenth', () => {
    const store = seeded();
    store.publishAll(diffSessions(store.snapshot(), CLI, rss, NOW));
    const drift = new Map([...rss].map(([pid, b]) => [pid, b + 12 * MB]));
    expect(diffSessions(store.snapshot(), CLI, drift, NOW)).toEqual([]);
    store.close();
  });

  it('reports a busy→idle flip, a memory jump and a session that ended', () => {
    const store = seeded();
    store.publishAll(diffSessions(store.snapshot(), CLI, rss, NOW));
    const next = [
      { ...CLI[0]!, status: 'busy' },
      { ...CLI[1]!, status: 'idle' },
    ];
    const grown = new Map(rss).set(48180, 400 * MB);
    const events = diffSessions(store.snapshot(), next, grown, NOW);
    expect(events).toMatchObject([
      { kind: 'session.status', session: { pid: 48180, status: 'working', rssBytes: 400 * MB } },
      { kind: 'session.status', session: { pid: 57556, status: 'idle' } },
      { kind: 'session.ended', sessionId: '7f00aa11' },
    ]);
    store.close();
  });

  it('keeps when a status began through memory moves, and through the store (#271)', () => {
    const store = seeded();
    store.publishAll(diffSessions(store.snapshot(), CLI, rss, NOW));
    const since = (id: string) => store.snapshot().sessions[id]!.statusSince;
    expect(since('4124beac')).toBe(NOW.toISOString());
    // An hour on, memory jumps but the status holds: it has been working since NOW.
    const later = new Date(NOW.getTime() + 3_600_000);
    const grown = new Map([...rss].map(([pid, b]) => [pid, b * 2]));
    store.publishAll(diffSessions(store.snapshot(), CLI, grown, later));
    expect(store.snapshot().sessions['4124beac']!.seenAt).toBe(later.toISOString());
    expect(since('4124beac')).toBe(NOW.toISOString());
    // Then it goes idle: idle since then.
    const idle = CLI.map((r) => (r.sessionId === '4124beac' ? { ...r, status: 'idle' } : r));
    store.publishAll(diffSessions(store.snapshot(), idle, grown, later));
    expect(since('4124beac')).toBe(later.toISOString());
    store.close();
  });
});

describe('sessionsCollector', () => {
  it('fills the store from the CLI and leaves it alone when the CLI fails', async () => {
    const store = Store.open({ path: ':memory:' });
    let answer: CliSession[] | null = CLI;
    const stop = await sessionsCollector({
      intervalMs: 20,
      watchDir: '/nonexistent',
      list: async () => answer,
      memory: async () => rss,
      log: () => {},
    }).start(contextFor(store, 'sessions'));
    expect(Object.keys(store.snapshot().sessions).sort()).toEqual([
      '4124beac',
      '7f00aa11',
      'b1d1cc4a',
    ]);
    answer = null;
    await new Promise((r) => setTimeout(r, 60));
    expect(Object.keys(store.snapshot().sessions)).toHaveLength(3);
    answer = [CLI[0]!];
    await new Promise((r) => setTimeout(r, 60));
    expect(Object.keys(store.snapshot().sessions)).toEqual(['b1d1cc4a']);
    await stop();
    store.close();
  });
});
