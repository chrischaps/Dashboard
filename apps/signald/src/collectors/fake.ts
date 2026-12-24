import {
  DECISION_MEMO_MARKER,
  findMemo,
  issueKey,
  SOURCE_NAMES,
  type Issue,
  type GithubQuota,
  type IssueDetail,
  type Session,
  type SignalEvent,
  type SubIssueLink,
  type UsageReading,
} from '@signal/shared';
import type { Collector, CollectorContext } from './collector.js';
import type { IssueDetails } from './github/issue.js';
import { BUILT_IN_CONFIG } from '../registry/config.js';

const PROJECT = 'demo/workshop';
const ISSUES = [
  'Thread the faucet through the courtyard',
  'Lantern glow follows the cursor',
  'Quiet hours for the bell tower',
  'Index the map room',
  'Teach the gate to remember faces',
  'Moss on the north wall',
];
/** The demo's decision: always open and labelled `needs-decision`, with a memo drafted (#68). */
const DECIDING = 1;
/**
 * The demo's epic (#166), so `Run this epic…` and its graph can be seen without GitHub: #2 first,
 * its body saying it depends on nothing (#183), #3 and #4 after it (#4 by its body alone), #6
 * after both, and #5 with nothing said either way.
 * The ticks open and close its sub-issues, so the graph frees and holds as they do.
 */
const EPIC = ISSUES.length + 1;
const EPIC_LINKS: SubIssueLink[] = [
  { n: 2, title: ISSUES[1]!, state: 'open', blockedBy: [], dependsOn: [], saysDeps: true },
  {
    n: 3,
    title: ISSUES[2]!,
    state: 'open',
    blockedBy: [{ n: 2, state: 'open' }],
    dependsOn: [2],
    saysDeps: true,
  },
  { n: 4, title: ISSUES[3]!, state: 'open', blockedBy: [], dependsOn: [2], saysDeps: true },
  { n: 5, title: ISSUES[4]!, state: 'open', blockedBy: [], dependsOn: [] },
  {
    n: 6,
    title: ISSUES[5]!,
    state: 'open',
    blockedBy: [
      { n: 3, state: 'open' },
      { n: 4, state: 'open' },
    ],
    dependsOn: [3, 4],
    saysDeps: true,
  },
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
      // A demo seeded before #166 has no epic yet.
      if (!ctx.snapshot().issues[issueKey(PROJECT, EPIC)])
        ctx.publish({ kind: 'issue.updated', issue: epic(new Date().toISOString()) });
      let tick = ctx.snapshot().cursor;
      // #31: every source of the demo reads well, each tick.
      const health = SOURCE_NAMES.map((name) => ctx.health(name, intervalMs * 5));
      const timer = setInterval(() => {
        ctx.publish(step(ctx, ++tick, new Date()));
        for (const source of health) source.ok();
        // GitHub quota (#181): the hour fills, Signal's share with it.
        ctx.quota(quotaAt(new Date()));
      }, intervalMs);
      ctx.quota(quotaAt(new Date()));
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
        issue: {
          ...current,
          state: n === DECIDING || current.state === 'closed' ? 'open' : 'closed',
          updatedAt: at,
        },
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
    labels: n === DECIDING ? ['demo', 'needs-decision'] : ['demo'],
    updatedAt: at,
    claimedBy: null,
    claimedAt: null,
  };
}

function epic(at: string): Issue {
  return {
    ...issue(EPIC, 'The courtyard, end to end', at),
    labels: ['demo', 'epic'],
    subIssues: { total: EPIC_LINKS.length, completed: 0 },
    subIssueLinks: EPIC_LINKS,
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

/**
 * A believable GitHub quota at `at` (#181): the window starts on the hour, Signal spends about
 * 35 points a minute, and the agents spend faster as the hour goes on, so its last minutes run amber.
 */
export function quotaAt(at: Date): GithubQuota {
  const start = new Date(at);
  start.setUTCMinutes(0, 0, 0);
  const minute = (at.getTime() - start.getTime()) / 60_000;
  const signal = Math.round(minute * 35);
  const agents = Math.round(minute * 25 + (minute / 60) ** 3 * 900);
  const reset = new Date(start.getTime() + 3_600_000).toISOString();
  return {
    observedAt: at.toISOString(),
    graphql: { limit: 5000, used: Math.min(5000, signal + agents), resetAt: reset },
    core: { limit: 5000, used: Math.round(minute * 0.8), resetAt: reset },
    signalUsed: signal,
    reserve: BUILT_IN_CONFIG.githubReserve,
    pausedUntil: null,
  };
}

const DEMO_BODY = `The courtyard fountain runs dry by noon. Water reaches it through the old faucet line, which also feeds the kitchens, so in the morning rush the courtyard gets what's left.

Two ways out came up in #4: a second line from the cistern, or a timer that shares the old one.`;

const DEMO_MEMO = `${DECISION_MEMO_MARKER}
**Decision memo for #1**: give the courtyard its own water, or share the line it has?

## The question
The fountain runs dry by noon because the kitchens draw first. Deciding now keeps the summer festival (#5) from opening on an empty basin.

## Options
### A. A second line from the cistern
Lay a new pipe under the north wall. **Costs:** about a week, and the moss there (#6) comes up. **Touches:** the north wall, the cistern's valves.

### B. A timer on the old line
The kitchens and the courtyard take turns, an hour each. **Costs:** a day; the kitchens wait at eleven. **Touches:** the faucet, the bell tower's hours (#3).

### C. Leave it
**Costs:** nothing now; the basin is empty every afternoon.

## What we already know
- "What the courtyard taught me" says the flow halves when the kitchens open.
- #3's quiet hours already move the bell, which a timer could ride.

## Recommendation
**B, a timer on the old line.** It's a day's work, it's reversible, and it tells us how much water the courtyard really needs before anyone digs. If the basin still runs dry by two, do A.`;

/**
 * Issue focus for the demo (`--fake`): every demo issue has a body, and the deciding one a
 * decision memo, so the overlay, the memo and the Board's Decide lane can be seen without GitHub.
 */
export function fakeIssueDetails(snapshot: () => { issues: Record<string, Issue> }): IssueDetails {
  return {
    async get(projectId, n) {
      const known = snapshot().issues[issueKey(projectId, n)];
      if (projectId !== PROJECT || !known)
        return { ok: false, status: 404, error: `${projectId}#${n} isn't a demo issue` };
      const opened = new Date(Date.now() - 3 * 86_400_000).toISOString();
      const memo =
        n === DECIDING
          ? findMemo([
              { body: DEMO_MEMO, url: 'https://github.com/demo/issues/1', createdAt: opened },
            ])
          : null;
      const detail: IssueDetail = {
        projectId,
        n,
        title: known.title,
        state: known.state,
        body: n === DECIDING ? DEMO_BODY : `A demo issue: ${known.title.toLowerCase()}.`,
        labels: known.labels,
        comments: memo ? 1 : 0,
        author: 'demo',
        mine: true,
        url: `https://github.com/demo/issues/${n}`,
        createdAt: opened,
        updatedAt: known.updatedAt,
        fetchedAt: new Date().toISOString(),
        presentations: [],
        memo,
      };
      return { ok: true, detail };
    },
  };
}
