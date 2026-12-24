import {
  CLOSE_MERGED_PATH,
  closeMergedComment,
  epicHold,
  isRunLive,
  issueKey,
  mergedOffDefault,
  type MergedPause,
  type AgentBudget,
  type ResumeWhen,
  type EpicRunAnswer,
  type LaunchAnswer,
  type LaunchTargetInfo,
  type RelaunchAnswer,
  type Run,
} from '@signal/shared';
import {
  checkBody,
  checkEpicBody,
  finishEndedRuns,
  launcher,
  runsHere,
  type LauncherDeps,
} from '../actions/launch.js';
import { githubProjects } from '../collectors/github.js';
import { parseAgents, toSession } from '../collectors/sessions.js';
import { loadRegistryConfig, writeAgentBudget } from '../registry/config.js';
import type { RouteDeps, RouteModule } from './index.js';

/**
 * Launching agents (#22, DESIGN.md §8). The logic and what claude prints are in
 * `actions/launch.ts`; this is the HTTP side.
 *
 *   GET  /api/launch/targets   `LaunchTargetInfo[]`: where a session can run, only what #21
 *                              marked as working (the laptop once `config.local.json` names it).
 *   POST /api/launch           `LaunchBody` → `LaunchAnswer`: one `run` per session, answered
 *                              once each `claude` has said yes or no. A refusal comes back with
 *                              claude's own words (200, `ok: false` on that outcome); a bad body
 *                              is a 400. The session id arrives on the run a moment later. Past
 *                              `agentBudget` (#132) an outcome is `queued` with its position.
 *   GET  /api/launch/budget    `AgentBudget` (#133): this machine's `agentBudget`, and the file.
 *   POST /api/launch/budget    `{ budget: n | null }` → `AgentBudget`: writes that one field of
 *                              config.local.json (`writeAgentBudget`), then drains the queue.
 *   POST /api/launch/queue/:id/cancel   A queued launch ends `stopped`, nothing spawned; 409 once
 *                              a drain has taken it (it's starting), 404 for no such launch.
 *   POST /api/launch/queue/:id/move     `{ position }` (1 for next) moves a queued launch, and
 *                              answers `{ run, position }`; 409 and 404 as for cancel (#150).
 *   POST /api/launch/epic      `EpicRunBody` → `EpicRunAnswer` (#165): a run per open sub-issue,
 *                              ready ones started or queued, the rest `blocked` until a merge
 *                              frees them, and a blocked `/close-epic` behind them all. 409 for
 *                              an epic with no sub-issues read, a cycle, or one already running.
 *   POST /api/launch/epic/cancel  `{ projectId, epic }` → `{ runs }`: its blocked and queued
 *                              runs end `stopped`; sessions already started carry on.
 *   POST /api/launch/epic/extend  `{ projectId, epic }` → `EpicRunAnswer` (#291): the open
 *                              sub-issues linked since the run launched join it, blocked or
 *                              started as at launch, and the close-out waits on them too. 409
 *                              once the close-out has started, or when nothing is outside it.
 *   POST /api/launch/epic/relaunch  `{ projectId, epic, n }` → `RelaunchAnswer` (#203): sub-issue
 *                              n, whose run failed or was stopped, starts again as a run of the
 *                              epic, and the pause it put on the runs behind it is lifted. 409
 *                              while #n has a live run, once it's closed, or if it didn't fail.
 *   POST /api/launch/epic/close-merged  `{ projectId, n }` → `{ run }` (#199): `gh issue close`
 *                              on a sub-issue whose PR merged off the default branch, with a
 *                              comment linking the PR. Only an `n` a stall names (409 for any
 *                              other); the runs behind it are released in the next tick.
 *   POST /api/sessions/:sessionId/pause  `{ now? }` → `{ run, pausing }` (#153): beside the
 *                              session verbs, but here, since a pause frees a slot the drain
 *                              fills. Idle or waiting: paused at once. Busy: `pausing` until its
 *                              next idle or waiting, unless `now`. 409 for one already paused.
 *   POST /api/launch/paused/:id/resume   `{ when: 'now' | 'next' | 'last' }` → `{ run }`: `now`
 *                              resumes it at once, past the budget; the others queue it. On a
 *                              `pausing` run it calls the pause off.
 *
 * Both need the token (POSTs always do; the GET names this machine's SSH host).
 */
export const launchRoutesWith =
  (overrides: Partial<LauncherDeps> = {}): RouteModule =>
  (api, deps) => {
    const { config, store, requireToken, actions, issues } = deps;
    const launch = launcher({
      claude: actions.claude,
      ...(actions.spawn ? { spawn: actions.spawn } : {}),
      issues,
      runs: actions.runs,
      snapshot: () => store.snapshot(),
      laptop: () => loadRegistryConfig(config.home, config.sharedConfigPath).config.laptop,
      trail: () => loadRegistryConfig(config.home, config.sharedConfigPath).config,
      ...budgetDeps(deps),
      // The session's first row comes from the same reading of `claude agents` the sessions
      // collector would make; the collector carries on from it (memory, status) as usual.
      onListed: (agentsJson, sessionId) => {
        const state = store.snapshot();
        if (state.sessions[sessionId]) return;
        const row = parseAgents(agentsJson)?.find((r) => r.sessionId === sessionId);
        if (row)
          store.publish({
            kind: 'session.status',
            session: toSession(row, state, undefined, undefined, new Date()),
          });
      },
      ...overrides,
    });

    // The queue drains (#132) when a slot may have freed: a session changed or ended, or a local
    // launch finished (a refusal gives its slot back). Batched to one drain per tick, after the
    // whole batch of events has landed, so a poll that lists five sessions is read as one.
    //
    // Epic runs (#165) settle in the same tick, before the drain: a sub-issue's run that failed
    // or was stopped pauses what's behind it, then the blocked runs are read against their
    // graphs, a merge's closed issues counted closed, and what has no open blocker left joins the
    // queue the drain then starts. They're read on every issue update too, not only on a merge,
    // so a missed `pr.merged` (signald down, a poll gap) can't leave a run blocked for ever.
    let ready = !deps.ready;
    let epicsDue = false;
    const closed: { projectId: string; n: number }[] = [];
    const ended: Run[] = [];
    let draining = false;
    const drainSoon = () => {
      if (draining) return;
      draining = true;
      setTimeout(() => {
        draining = false;
        try {
          for (const run of ended.splice(0)) launch.pauseBehind(run);
          // A pause waiting for a safe moment (#153) is made before the drain counts the slots.
          launch.settle();
          // #271: a sub-issue closed while its session sits idle; its run ends, the session stays.
          if (ready) launch.finishClosed();
          if (ready && epicsDue) {
            epicsDue = false;
            launch.release(closed.splice(0));
          }
          launch.drain();
        } catch (err) {
          // A store closed under a test, most likely; the next event tries again.
          if (store.db.open) console.error('launch: draining the queue failed', err);
        }
      }, 0);
    };
    store.subscribe(({ event }) => {
      if (event.kind === 'session.ended')
        finishEndedRuns(store.liveRuns(), event.sessionId, actions.runs);
      if (event.kind === 'pr.merged') {
        // A merge off the default branch closes nothing on GitHub (#199), whatever it links:
        // release() reads it as a stall instead.
        if (!mergedOffDefault(event.pr))
          closed.push(...event.pr.closes.map((n) => ({ projectId: event.pr.projectId, n })));
        epicsDue = true;
        drainSoon();
      }
      if (event.kind === 'issue.updated') {
        epicsDue = true;
        drainSoon();
      }
      if (
        event.kind === 'run.updated' &&
        event.run.kind === 'agent' &&
        (event.run.status === 'failed' || event.run.status === 'stopped')
      )
        ended.push(event.run);
      if (
        event.kind === 'session.status' ||
        event.kind === 'session.ended' ||
        (event.kind === 'run.updated' &&
          event.run.kind === 'agent' &&
          runsHere(event.run.target) &&
          (!isRunLive(event.run) || event.run.status === 'paused'))
      )
        drainSoon();
    });
    // After a restart the queue, and every blocked run, is still in the `run` table; they're
    // read once every collector (the sessions and GitHub collectors among them) has made its
    // first pass, so they count what's live and merged now rather than when signald went down.
    void deps.ready?.then(() => {
      ready = true;
      epicsDue = true;
      drainSoon();
    });

    api.get('/launch/targets', requireToken, (c) => c.json<LaunchTargetInfo[]>(launch.targets()));

    // #133: the budget, read and set from the Working pane, and a queued launch cancelled.
    const budgetNow = (): AgentBudget => {
      const loaded = loadRegistryConfig(config.home, config.sharedConfigPath);
      return { budget: loaded.config.agentBudget, path: loaded.localPath };
    };
    api.get('/launch/budget', requireToken, (c) => c.json<AgentBudget>(budgetNow()));

    api.post('/launch/budget', async (c) => {
      const input = (await c.req.json().catch(() => null)) as { budget?: unknown } | null;
      const b = input?.budget;
      if (b !== null && (typeof b !== 'number' || !Number.isInteger(b) || b < 1))
        return c.json(
          { error: 'budget must be a whole number of sessions, 1 or more, or null' },
          400,
        );
      const written = writeAgentBudget(config.home, b);
      if (!written.ok) return c.json({ error: written.error }, 409);
      // A bigger budget (or none) may have room for the queue now.
      drainSoon();
      return c.json<AgentBudget>(budgetNow());
    });

    api.post('/launch/queue/:id/cancel', (c) => {
      const done = launch.cancel(c.req.param('id'));
      if (!done.ok) return c.json({ error: done.error }, done.status);
      return c.json({ run: done.run });
    });

    api.post('/launch/queue/:id/move', async (c) => {
      const input = (await c.req.json().catch(() => null)) as { position?: unknown } | null;
      const to = input?.position;
      if (typeof to !== 'number' || !Number.isInteger(to) || to < 1)
        return c.json({ error: 'position must be a whole number, 1 for next' }, 400);
      const done = launch.reorder(c.req.param('id'), to);
      if (!done.ok) return c.json({ error: done.error }, done.status);
      return c.json({ run: done.run, position: done.position });
    });

    // #153: pause a session to free its slot, and bring it back.
    api.post('/sessions/:sessionId/pause', async (c) => {
      const input = (await c.req.json().catch(() => null)) as { now?: unknown } | null;
      const done = await launch.pause(c.req.param('sessionId'), input?.now === true);
      if (!done.ok) return c.json({ error: done.error }, done.status);
      drainSoon();
      return c.json({ run: done.run, pausing: done.pausing });
    });

    api.post('/launch/paused/:id/resume', async (c) => {
      const input = (await c.req.json().catch(() => null)) as { when?: unknown } | null;
      const when = input?.when ?? 'last';
      if (when !== 'now' && when !== 'next' && when !== 'last')
        return c.json({ error: "when: 'now', 'next' or 'last'" }, 400);
      const done = await launch.resume(c.req.param('id'), when as ResumeWhen);
      if (!done.ok) return c.json({ error: done.error }, done.status);
      drainSoon();
      if (done.started && !done.started.ok)
        return c.json({ error: done.started.error, run: done.run }, 502);
      return c.json({ run: done.run });
    });

    // #165: run an epic, and take a whole epic run back.
    api.post('/launch/epic', async (c) => {
      const input: unknown = await c.req.json().catch(() => null);
      const checked = checkEpicBody(input, store.snapshot());
      if (!checked.ok) return c.json({ error: checked.error }, 400);
      const done = await launch.launchEpic(checked.body);
      if (!done.ok) return c.json({ error: done.error }, done.status);
      return c.json<EpicRunAnswer>({
        outcomes: done.outcomes,
        alreadyRunning: done.alreadyRunning,
      });
    });

    api.post('/launch/epic/cancel', async (c) => {
      const input = (await c.req.json().catch(() => null)) as {
        projectId?: unknown;
        epic?: unknown;
      } | null;
      const { projectId, epic } = input ?? {};
      if (typeof projectId !== 'string' || !Number.isInteger(epic))
        return c.json({ error: 'projectId and epic, the epic issue number' }, 400);
      return c.json({ runs: launch.cancelEpic(projectId, epic as number) });
    });

    // #291: the sub-issues linked to a running epic since it launched join the run.
    api.post('/launch/epic/extend', async (c) => {
      const input = (await c.req.json().catch(() => null)) as {
        projectId?: unknown;
        epic?: unknown;
      } | null;
      const { projectId, epic } = input ?? {};
      if (typeof projectId !== 'string' || !Number.isInteger(epic))
        return c.json({ error: 'projectId and epic, the epic issue number' }, 400);
      const done = await launch.extendEpic(projectId, epic as number);
      if (!done.ok) return c.json({ error: done.error }, done.status);
      return c.json<EpicRunAnswer>({
        outcomes: done.outcomes,
        alreadyRunning: done.alreadyRunning,
      });
    });

    // #203: start a failed sub-issue of an epic run again, from its stall.
    api.post('/launch/epic/relaunch', async (c) => {
      const input = (await c.req.json().catch(() => null)) as {
        projectId?: unknown;
        epic?: unknown;
        n?: unknown;
      } | null;
      const { projectId, epic, n } = input ?? {};
      if (typeof projectId !== 'string' || !Number.isInteger(epic) || !Number.isInteger(n))
        return c.json(
          { error: 'projectId, epic and n: the epic and the sub-issue to relaunch' },
          400,
        );
      const done = await launch.relaunch(projectId, epic as number, n as number);
      if (!done.ok) return c.json({ error: done.error }, done.status);
      // A refusal ends the new run `failed`, and the tick that follows pauses the branch again.
      drainSoon();
      return c.json<RelaunchAnswer>({ outcome: done.outcome, lifted: done.lifted });
    });

    // #199: the stall's Close #n. Only an issue a merged-off-default pause names, so this can't
    // close anything else; gh with an argument array, recorded as an action run like PR actions.
    const closeMergedPath = CLOSE_MERGED_PATH.replace(/^\/api/, '');
    api.post(closeMergedPath, async (c) => {
      const input = (await c.req.json().catch(() => null)) as {
        projectId?: unknown;
        n?: unknown;
      } | null;
      const { projectId, n } = input ?? {};
      if (typeof projectId !== 'string' || !Number.isInteger(n))
        return c.json({ error: 'projectId and n, the sub-issue to close' }, 400);
      const state = store.snapshot();
      if (!githubProjects(state).includes(projectId))
        return c.json({ error: `${projectId} isn't a GitHub project Signal polls` }, 404);
      const pause = store
        .liveRuns()
        .flatMap((r) => (r.projectId === projectId ? (epicHold(r)?.paused ?? []) : []))
        .find((p): p is MergedPause => p?.status === 'merged' && p.by === n);
      if (!pause)
        return c.json(
          { error: `no epic run waits on #${n as number} for a merge off the default branch` },
          409,
        );
      const args = [
        'issue',
        'close',
        String(n),
        '--repo',
        projectId,
        '--reason',
        'completed',
        `--comment=${closeMergedComment(pause)}`,
      ];
      const record = actions.runs.create({
        kind: 'action',
        args,
        status: 'running',
        projectId,
        issueN: n as number,
      });
      let out;
      try {
        out = await deps.gh(args);
      } catch (err) {
        out = { stdout: '', stderr: (err as Error).message, exitCode: -1 };
      }
      if (out.exitCode !== 0) {
        const error = (out.stderr.trim() || out.stdout.trim() || `gh exited ${out.exitCode}`).slice(
          0,
          4000,
        );
        return c.json({ run: actions.runs.finish(record.id, 'failed', { error }), error }, 502);
      }
      // Closed on GitHub: say so now rather than at the next poll, so the release is this tick's.
      const issue = store.snapshot().issues[issueKey(projectId, n as number)];
      const at = new Date().toISOString();
      if (issue && issue.state !== 'closed')
        store.publish({
          kind: 'issue.updated',
          issue: { ...issue, state: 'closed', closedAt: at, updatedAt: at },
          local: true,
        });
      return c.json({ run: actions.runs.finish(record.id, 'done', { closed: n, pr: pause.pr }) });
    });

    api.post('/launch', async (c) => {
      const input: unknown = await c.req.json().catch(() => null);
      const checked = checkBody(
        input,
        store.snapshot(),
        launch.targets().map((t) => t.target),
      );
      if (!checked.ok) return c.json({ error: checked.error }, 400);
      return c.json<LaunchAnswer>(await launch.launch(checked.body));
    });
  };

export const launchRoutes: RouteModule = launchRoutesWith();

/**
 * What every launcher on this machine needs for the budget (#132): `agentBudget` read per launch
 * from the config (a file that doesn't validate is skipped whole, as at startup, and said once),
 * and the sessions and live runs it counts, straight from the store.
 */
export function budgetDeps({
  config,
  store,
}: Pick<RouteDeps, 'config' | 'store'>): Pick<LauncherDeps, 'agentBudget' | 'occupancy'> {
  const said = new Set<string>();
  return {
    agentBudget: () => {
      const loaded = loadRegistryConfig(config.home, config.sharedConfigPath);
      for (const p of loaded.problems)
        if (!said.has(p) && /agentBudget/.test(p)) {
          said.add(p);
          console.error(`launch: ${p}`);
        }
      return loaded.config.agentBudget;
    },
    occupancy: () => ({ sessions: store.sessions(), runs: store.liveRuns() }),
  };
}
