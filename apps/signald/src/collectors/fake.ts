import {
  issueKey,
  type Issue,
  type Session,
  type SignalEvent,
  type UsageReading,
} from '@signal/shared';
import type { Collector, CollectorContext } from './collector.js';

const PROJECT = 'demo';
const ISSUES = [
  'Thread the faucet through the courtyard',
  'Lantern glow follows the cursor',
  'Quiet hours for the bell tower',
  'Index the map room',
  'Teach the gate to remember faces',
  'Moss on the north wall',
];
const SESSIONS = ['lantern-glow #2', 'map-room #4', 'bell-tower #3'];
const STATUSES: Session['status'][] = ['working', 'waiting', 'working', 'idle'];
const NOTES = [
  'Lantern glow - a first pass',
  'What the courtyard taught me',
  'Map room index, measured',
  'On quiet hours',
];

/**
 * A stand-in collector for development and demos (`--fake`): a small imaginary project whose
 * issues, claims, sessions and notes change once per interval. It seeds itself only when the
 * store doesn't know the project yet, so a restart carries on from what SQLite remembers.
 */
export function fakeCollector(intervalMs = 1000): Collector {
  return {
    name: 'fake',
    start(ctx) {
      if (!ctx.snapshot().projects[PROJECT]) ctx.publish(...seed(new Date()));
      let tick = ctx.snapshot().cursor;
      const timer = setInterval(() => ctx.publish(step(ctx, ++tick, new Date())), intervalMs);
      // Usage (#88): a week of hourly readings once, then one every ten ticks.
      if (!ctx.snapshot().usage.latest) ctx.publish(...usageWeek(new Date()));
      const usage = setInterval(
        () => ctx.publish({ kind: 'usage.reading', reading: usageAt(new Date()) }),
        intervalMs * 10,
      );
      return () => {
        clearInterval(timer);
        clearInterval(usage);
      };
    },
  };
}

function seed(now: Date): SignalEvent[] {
  const at = now.toISOString();
  return [
    {
      kind: 'project.upserted',
      project: {
        id: PROJECT,
        name: 'Demo Workshop',
        path: '~/dev/demo',
        remote: null,
        aliases: ['Demo'],
        hidden: false,
        links: [],
      },
    },
    ...ISSUES.map((title, i): SignalEvent => ({
      kind: 'issue.updated',
      issue: issue(i + 1, title, at),
    })),
    ...SESSIONS.map((name, i): SignalEvent => ({
      kind: 'session.status',
      session: session(i, 0, at),
    })),
  ];
}

/** The event for one tick; it cycles through every kind the fake knows. */
export function step(ctx: CollectorContext, tick: number, now: Date): SignalEvent {
  const at = now.toISOString();
  const state = ctx.snapshot();
  const n = (tick % ISSUES.length) + 1;
  switch (tick % 4) {
    case 0: {
      const current = state.issues[issueKey(PROJECT, n)] ?? issue(n, ISSUES[n - 1]!, at);
      return {
        kind: 'issue.updated',
        issue: { ...current, state: current.state === 'open' ? 'closed' : 'open', updatedAt: at },
      };
    }
    case 1: {
      const claimed = state.issues[issueKey(PROJECT, n)]?.claimedBy;
      return claimed
        ? { kind: 'claim.released', projectId: PROJECT, n }
        : { kind: 'claim.taken', projectId: PROJECT, n, by: SESSIONS[tick % 3]!, at };
    }
    case 2:
      return { kind: 'session.status', session: session(tick % SESSIONS.length, tick, at) };
    default: {
      const title = NOTES[tick % NOTES.length]!;
      return {
        kind: 'note.added',
        note: {
          path: `Claude's Vault/${title}.md`,
          title,
          date: at.slice(0, 10),
          projectId: PROJECT,
          cloudOnly: false,
          mtime: at,
        },
      };
    }
  }
}

function issue(n: number, title: string, at: string): Issue {
  return {
    projectId: PROJECT,
    n,
    title,
    state: 'open',
    labels: ['demo'],
    updatedAt: at,
    claimedBy: null,
    claimedAt: null,
  };
}

function session(i: number, tick: number, at: string): Session {
  return {
    sessionId: `fake-${i}`,
    pid: null,
    projectId: PROJECT,
    cwd: `~/dev/demo/.claude/worktrees/${i}`,
    kind: 'local',
    name: SESSIONS[i]!,
    status: STATUSES[tick % STATUSES.length]!,
    issueN: Number(SESSIONS[i]!.split('#')[1]),
    // Drifts between ~180 and ~420 MB so the number visibly moves.
    rssBytes: Math.round((300 + 120 * Math.sin(tick / 3 + i)) * 1024 * 1024),
    startedAt: at,
    seenAt: at,
  };
}

/** A week of fake readings, an hour apart, so the sparkline has a shape. */
function usageWeek(now: Date): SignalEvent[] {
  const events: SignalEvent[] = [];
  for (let h = 24 * 7 - 1; h >= 0; h--)
    events.push({
      kind: 'usage.reading',
      reading: usageAt(new Date(now.getTime() - h * 3_600_000)),
    });
  return events;
}

/**
 * A believable reading at `at`: the session window climbs through each 5-hour block and resets,
 * busier in the working day; the week creeps up toward its Thursday reset.
 */
export function usageAt(at: Date): UsageReading {
  const hours = at.getTime() / 3_600_000;
  const block = Math.floor(hours / 5);
  const into = hours / 5 - block;
  const day = at.getHours() >= 8 && at.getHours() < 23 ? 1 : 0.15;
  const session = Math.min(98, into * (40 + 55 * Math.abs(Math.sin(block * 1.7))) * day);
  const weekStart = 4 * 24 + 8;
  const sinceReset = (hours - weekStart + 7 * 24 * 1000) % (7 * 24);
  return {
    source: 'statusline',
    host: 'demo-host',
    observedAt: at.toISOString(),
    session: {
      usedPct: Math.round(session * 10) / 10,
      resetsAt: new Date((block + 1) * 5 * 3_600_000).toISOString(),
    },
    week: {
      usedPct: Math.round((sinceReset / (7 * 24)) * 820) / 10,
      resetsAt: new Date((hours - sinceReset + 7 * 24) * 3_600_000).toISOString(),
    },
    tiers: {},
  };
}
