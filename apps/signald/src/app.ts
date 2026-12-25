import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { every } from 'hono/combine';
import { serveStatic } from '@hono/node-server/serve-static';
import { proxy } from 'hono/proxy';
import { DEFAULT_MERGE_POLICY, type Health, type MergePolicy, type Peer } from '@signal/shared';
import { claudeCli, type Claude } from './actions/claude.js';
import { runProcesses, type RunProcesses } from './actions/run-processes.js';
import { runsOf } from './actions/runs.js';
import type { Config } from './config.js';
import { eventsRoute, type EventsOptions } from './events.js';
import { Store } from './store/store.js';
import { issueDetails, type IssueDetails } from './collectors/github/issue.js';
import { pullDetails, type PullDetails } from './collectors/github/pull.js';
import { expandRoot, loadRegistryConfig } from './registry/config.js';
import { ROUTES, type RouteDeps } from './routes/index.js';
import type { CarriedSkillDeps } from './routes/request-work.js';
import { CARRIED_SOURCE } from './skills/carried.js';
import type { SweepDeps } from './routes/sweep.js';
import { sweepLock } from './sweep/installed.js';
import { run } from './run.js';
import { statusLineDefaults, type StatusLineDeps } from './statusline/wire.js';
import { Uploads } from './uploads/uploads.js';
import { vaultQuery, type VaultQuery } from './vault/query.js';
import { Alerts } from './remote/alerts.js';
import { Devices } from './remote/devices.js';
import { localPortOf, remoteGate } from './remote/gate.js';
import { MANIFEST_PATH, manifestFor } from './remote/manifest.js';
import { machineOf, peerCounts } from './remote/machine.js';
import {
  guardHostAndOrigin,
  refuseForwarded,
  requireToken,
  requireTokenToAct,
  withoutToken,
} from './security.js';

const VERSION = '0.0.0';

/**
 * Builds the signald HTTP app. This is the one place middleware and routes are registered,
 * in this order:
 *
 *   1. middleware   (security: Host/Origin checks and the token, #2)
 *   2. /api/*       JSON routes, one module per feature: see `routes/index.ts` to add some
 *   3. /events      SSE (#3)
 *   4. the UI       proxied from Vite in dev, served from apps/web/dist in production
 *
 * Tests call it directly with `app.request()`; main.ts hands it to the Node server.
 */
export interface Services {
  /** Defaults to an empty in-memory store, which is what tests want; main.ts opens the real one. */
  store?: Store;
  events?: EventsOptions;
  /** Issue focus (#17): one issue in full. Defaults to asking `gh` about the store's projects. */
  issues?: IssueDetails;
  /** PR focus (#79): one PR in full. Defaults to asking `gh` about the store's projects. */
  pulls?: PullDetails;
  // Worktrees (#16): the disk worker, behind POST /api/worktrees/sizes.
  sizes?: { requestSizes(projectId: string): number };
  /** The Vault index (#18). Defaults to reading the store's own tables, unhydrated. */
  vault?: VaultQuery;
  /** M4 (#24): how `claude` is spawned. Defaults to the real CLI; tests pass a fake. */
  claude?: Claude;
  /** #305: where skill runs' processes are kept. Defaults to the store's `run_process`. */
  processes?: RunProcesses;
  /** How a launch runs `git` (#163: a fetch before an epic's run). Tests pass a recorder. */
  spawn?: RouteDeps['actions']['spawn'];
  /** PR actions (#80): how `gh` is spawned. Defaults to the real one; tests pass a recorder. */
  gh?: RouteDeps['gh'];
  /** A project's merge method and branch deletion (#80). Defaults to squash, keeping the branch. */
  mergePolicy?: (projectId: string) => MergePolicy;
  /**
   * Sweep (#29). Defaults to the real powershell.exe and the configured Vault; tests pass both.
   * main.ts passes the lock signald's own sweeps take (#363).
   */
  sweep?: Partial<SweepDeps>;
  /** #104: where uploads live. Defaults to `<home>/uploads`. */
  uploads?: Uploads;
  /** #120: where file-backed skill results are written. Defaults to `<home>/runs`. */
  resultsDir?: string;
  /** #107, #156: the `skills/` Signal carries, and `~/.claude/skills`. Tests pass temp folders. */
  carried?: Partial<CarriedSkillDeps>;
  /** #106: filing. Defaults to the repo's file.mjs at its own pace; tests pass a pause of 0. */
  filing?: RouteDeps['filing'];
  /** #132: settles when the collectors have made their first pass; main.ts passes it. */
  ready?: Promise<void>;
  /** #154: the registry collector, re-read after a route writes the config; main.ts passes it. */
  registry?: RouteDeps['registry'];
  /** #228: the GitHub collector, asked to read a repo now after a merge; main.ts passes it. */
  github?: RouteDeps['github'];
  /** #158: the settings file, the hook and the checks the wiring uses. Tests pass temp ones. */
  statusline?: Partial<StatusLineDeps>;
  /** #209: how a claim release runs git and gh, and its clock. Tests pass a fake runner. */
  claims?: Partial<RouteDeps['claims']>;
  /** #225: how the claims-kit install runs git, bash and gh. Tests stub the push and the PR. */
  claimsKit?: RouteDeps['claimsKit'];
  setup?: RouteDeps['setup'];
  /** #247: paired devices. Defaults to `<home>/devices.json`. */
  devices?: Devices;
  /** #250: what tells a paired phone. Defaults to `<home>/alerts.json`, and never starts itself. */
  alerts?: Alerts;
  /** #247: this machine's tailnet names, which turn on the remote listener's rules. */
  remoteHosts?: readonly string[];
  /** #248: the machines to switch between, from `peers` in config.local.json. */
  peers?: readonly Peer[];
  /** #318: where presentations are saved. Defaults to the registry config's `presentations`. */
  presentationsDir?: () => string | null;
}

export function createApp(config: Config, services: Services = {}): Hono {
  const store = services.store ?? Store.open({ path: ':memory:' });
  const app = new Hono();
  const startedAt = Date.now();

  // 1. Middleware: Host/Origin on everything, the token on everything that acts (#2).
  //    Streams of state add it themselves: app.get('/events', requireToken(config.token), …).
  //    The port a connection came in on picks the rules (#247), because every header can be
  //    forged through `tailscale serve`, Host included.
  const devices = services.devices ?? new Devices(join(config.home, 'devices.json'));
  const remoteHosts = services.remoteHosts ?? [];
  const machine = machineOf(remoteHosts, services.peers ?? []);
  const remote = remoteGate({
    hosts: remoteHosts,
    devices,
    machine,
    counts: peerCounts(() => store.snapshot()),
  });
  const loopback = every(
    refuseForwarded(),
    guardHostAndOrigin([`127.0.0.1:${config.port}`, `localhost:${config.port}`]),
  );
  app.use('*', (c, next) =>
    remoteHosts.length > 0 && localPortOf(c) === config.remotePort
      ? remote(c, next)
      : loopback(c, next),
  );
  app.use('*', requireTokenToAct(config.token));

  // #249: what makes Signal installable, named for this machine when a phone is asking.
  app.get(MANIFEST_PATH, (c) => {
    const overTailnet = remoteHosts.length > 0 && localPortOf(c) === config.remotePort;
    c.header('Content-Type', 'application/manifest+json');
    return c.body(JSON.stringify(manifestFor(overTailnet ? machine.label : null)));
  });

  // 2. API routes.
  const api = new Hono();
  api.get('/health', (c) =>
    c.json<Health>({
      ok: true,
      name: 'signald',
      version: VERSION,
      mode: config.mode,
      uptimeMs: Date.now() - startedAt,
      build: store.servedBuild(),
    }),
  );
  const mergePolicy = services.mergePolicy ?? (() => DEFAULT_MERGE_POLICY);
  const deps: RouteDeps = {
    config,
    store,
    requireToken: requireToken(config.token),
    issues: services.issues ?? issueDetails({ snapshot: () => store.snapshot() }),
    pulls: services.pulls ?? pullDetails({ snapshot: () => store.snapshot(), policy: mergePolicy }),
    sizes: services.sizes,
    vault: services.vault ?? vaultQuery(store.db, { hydrate: false }),
    presentationsDir: services.presentationsDir ?? (() => configuredPresentations(config)),
    actions: {
      claude: services.claude ?? claudeCli(),
      runs: runsOf(store),
      processes: services.processes ?? runProcesses(store.db),
      ...(services.spawn ? { spawn: services.spawn } : {}),
    },
    gh: services.gh ?? ((args, options) => run('gh', args, options)),
    mergePolicy,
    sweep: {
      powershell:
        services.sweep?.powershell ?? ((args) => run('powershell.exe', args, { input: '' })),
      vaultDir: services.sweep?.vaultDir ?? (() => configuredVault(config)),
      now: services.sweep?.now,
      progressEveryMs: services.sweep?.progressEveryMs,
      lock: services.sweep?.lock ?? sweepLock(),
    },
    uploads: services.uploads ?? new Uploads(join(config.home, 'uploads')),
    resultsDir: services.resultsDir ?? join(config.home, 'runs'),
    carried: {
      source: services.carried?.source ?? CARRIED_SOURCE,
      skillsDir: services.carried?.skillsDir ?? join(homedir(), '.claude', 'skills'),
      platform: services.carried?.platform,
    },
    filing: services.filing,
    ready: services.ready,
    registry: services.registry,
    github: services.github,
    statusline: {
      ...statusLineDefaults(config.home),
      projects: () =>
        Object.values(store.snapshot().projects).map((p) => ({ name: p.name, path: p.path })),
      ...services.statusline,
    },
    claims: {
      runner: services.claims?.runner ?? ((file, args) => run(file, args)),
      now: services.claims?.now ?? Date.now,
    },
    claimsKit: services.claimsKit,
    setup: services.setup,
    devices,
    remoteHosts,
    alerts:
      services.alerts ??
      new Alerts({
        path: join(config.home, 'alerts.json'),
        vapidPath: join(config.home, 'vapid.json'),
        snapshot: () => store.snapshot(),
        deviceIds: () => devices.list().map((d) => d.id),
      }),
    machine,
  };
  for (const mount of ROUTES) mount(api, deps);
  app.route('/api', api);

  // 3. Live updates: a snapshot, then patches.
  app.use('/events', requireToken(config.token));
  app.route('/events', eventsRoute(store, services.events));

  // 4. The UI. Keep this last: it answers every path the routes above don't.
  if (config.mode === 'dev') {
    app.all('*', (c) => {
      const url = new URL(c.req.url);
      return proxy(new URL(url.pathname + url.search, config.viteOrigin), {
        method: c.req.method,
        headers: withoutToken(c.req.header()),
        body: c.req.raw.body,
        duplex: 'half',
      } as RequestInit).catch(() =>
        c.text(`The Vite dev server at ${config.viteOrigin} isn't answering yet.`, 502),
      );
    });
  } else {
    const indexHtml = join(config.webDist, 'index.html');
    app.use('*', serveStatic({ root: config.webDist }));
    // Client-side routes such as /kitchen fall back to the app shell.
    app.get('*', (c) =>
      existsSync(indexHtml)
        ? c.html(readFileSync(indexHtml, 'utf8'))
        : c.text('The UI has not been built. Run `pnpm start` or `pnpm dev`.', 503),
    );
  }

  return app;
}

/** The presentations folder from the config (#318), there yet or not; null when none is set. */
export function configuredPresentations(config: Config): string | null {
  const dir = loadRegistryConfig(config.home, config.sharedConfigPath).config.presentations;
  return dir === null ? null : expandRoot(dir);
}

/** The Vault folder from the config, as the Vault collector reads it, there or not; null: none. */
export function configuredVault(config: Config): string | null {
  const { vault } = loadRegistryConfig(config.home, config.sharedConfigPath).config;
  return vault === null ? null : expandRoot(vault);
}
