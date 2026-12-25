import { serve } from '@hono/node-server';
import type { SweepProgress } from '@signal/shared';
import { basename, join } from 'node:path';
import { claudeCli } from './actions/claude.js';
import { endInterruptedActions } from './actions/interrupted.js';
import { runReconciler } from './actions/reconcile.js';
import { retireMinutes, retirer } from './actions/retire.js';
import { runProcesses } from './actions/run-processes.js';
import { endOrphanedSkillRuns, runsOf } from './actions/runs.js';
import { configuredVault, createApp } from './app.js';
import { diskCollector } from './collectors/diskspace.js';
import { run } from './run.js';
import { CARRIED_SOURCE } from './skills/carried.js';
import { cleanModes, cleanupOnClose } from './sweep/cleanup.js';
import { sweepLock } from './sweep/installed.js';
import { roomKeeper, roomSettings } from './sweep/room.js';
import { buildCollector } from './collectors/build.js';
import { claimsCollector } from './collectors/claims.js';
import { fakeCollector, fakeIssueDetails } from './collectors/fake.js';
import { gitCollector } from './collectors/git.js';
import { githubCollector } from './collectors/github.js';
import { githubNudger, watchSettling } from './collectors/github/nudge.js';
import { registryCollector } from './collectors/registry.js';
import { sessionsCollector } from './collectors/sessions.js';
import { skillsCollector } from './collectors/skills.js';
import { usageCollector } from './collectors/usage.js';
import { vaultCollector } from './collectors/vault.js';
import { worktreesCollector } from './collectors/worktrees.js';
import { startCollectors, type Collector, type Stop } from './collectors/collector.js';
import { loadConfig } from './config.js';
import {
  adoptSharedConfig,
  loadRegistryConfig,
  mergePolicyFor,
  projectConfigFor,
} from './registry/config.js';
import { namedByRuns, Uploads } from './uploads/uploads.js';
import { VaultIndex } from './vault/index.js';
import { vaultQuery } from './vault/query.js';
import { Store } from './store/store.js';
import { installHook } from './statusline/wire.js';
import { launchUrl } from './security.js';
import { Alerts } from './remote/alerts.js';
import { Devices } from './remote/devices.js';

// #330: a background task that fails with nobody to catch it is a line in the log, not the end of
// the daemon. A failed start still exits: Node reports this module's own errors another way.
process.on('unhandledRejection', (reason) => {
  const why = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  console.log(`signald: a background task failed: ${why}`);
});

const config = loadConfig();
// The shared config used to live in the repo; an install from then keeps its settings.
if (!config.fake) {
  const adopted = adoptSharedConfig(config.home);
  if (adopted) console.log(`registry: copied the repo's signal.config.json to ${adopted}`);
}
// #158: the status line calls Signal's own copy of the usage hook, so it never names a
// checkout. Copied on each start, the copy keeps up with this one.
if (!config.fake) {
  try {
    installHook(config.home);
  } catch (e) {
    console.log(`usage: couldn't copy the usage hook: ${(e as Error).message}`);
  }
}
const opening = performance.now();
const store = Store.open({ path: config.dbPath });
const openMs = performance.now() - opening;
// A skill run is a child of the signald that started it; one still live died with it (#113),
// and what its claude started is ended now too, so a retry runs alone (#305).
const processes = runProcesses(store.db);
const orphans = await endOrphanedSkillRuns(store, runsOf(store), processes);
if (orphans.length > 0)
  console.log(`runs: ended ${orphans.length} skill run(s) the last signald left running`);
// #327: and its one-shot actions (a sweep, a filing, a merge), which nothing here will finish.
const interrupted = await endInterruptedActions({
  store,
  runs: runsOf(store),
  vaultDir: () => configuredVault(config),
});
if (interrupted.length > 0)
  console.log(`runs: ended ${interrupted.length} action(s) the last signald left running`);
// Worktrees (#16): one collector, shared with the API so the Worktrees tab can ask for sizes.
const worktrees = worktreesCollector();
// The Vault (#18): the collector writes the index, the routes read it.
const vaultIndex = new VaultIndex(store.db);
// #19's threads are worked out per request (vault/threads.ts says why), so no deriver.
const registryConfig = loadRegistryConfig(config.home, config.sharedConfigPath).config;
const { hydrateVault } = registryConfig;
const vault = vaultQuery(store.db, { hydrate: hydrateVault });
// #104: pictures and long text for skill runs; what no run has named for a week goes now.
const uploads = new Uploads(join(config.home, 'uploads'));
void uploads.prune(namedByRuns(store.db)).then((gone) => {
  if (gone.length > 0) console.log(`uploads: pruned ${gone.length} no run has used in a week`);
});
// #132: the launch queue drains once the collectors' first pass says what's live now.
let collectorsReady!: () => void;
const ready = new Promise<void>((resolve) => (collectorsReady = resolve));
// #154: the routes tell the registry when they've written config.local.json.
const registry = registryCollector({
  home: config.home,
  sharedConfigPath: config.sharedConfigPath,
});
// #228: Approve & merge asks it to read the merged PR's repo at once.
const github = githubCollector({ reserve: registryConfig.githubReserve });
// #269: and this machine's own changes (a push, a session settling) ask for a read too, spaced
// out per repo, so an agent's PR reaches Review in seconds instead of at the next poll.
const nudges = githubNudger(github);
// #250: one Devices and one Alerts, shared with the routes, so main.ts can start the watching.
const devices = new Devices(join(config.home, 'devices.json'));
const alerts = new Alerts({
  path: join(config.home, 'alerts.json'),
  vapidPath: join(config.home, 'vapid.json'),
  snapshot: () => store.snapshot(),
  deviceIds: () => devices.list().map((d) => d.id),
});
// #363: one sweep at a time, whether signald starts it or the panel does.
const sweeping = sweepLock();
const app = createApp(config, {
  store,
  processes,
  devices,
  alerts,
  ready,
  registry,
  ...(config.fake ? {} : { github }),
  // The demo has no GitHub; its issues are read from the fake (#68), so Issue focus opens.
  ...(config.fake ? { issues: fakeIssueDetails(() => store.snapshot()) } : {}),
  sizes: worktrees,
  vault,
  uploads,
  mergePolicy: (projectId) => mergePolicyFor(projectSettings(projectId)),
  remoteHosts: registryConfig.remoteHosts,
  peers: registryConfig.peers,
  sweep: { lock: sweeping },
});

// What signald's own sweeps share: cleanup on close (#277), and making room on a low disk (#351).
const ownSweeps = {
  mode: cleanModes({
    home: config.home,
    sharedConfigPath: config.sharedConfigPath,
    folder: projectFolder,
  }),
  powershell: (args: readonly string[]) => run('powershell.exe', args, { input: '' }),
  runs: runsOf(store),
  dir: join(config.home, 'sweep'),
  carriedSource: CARRIED_SOURCE,
  vaultDir: () => configuredVault(config),
  progress: (runId: string, p: SweepProgress | null) => store.reportProgress(runId, p),
  lock: sweeping,
};

// #126: buildCollector says which commit this is against origin/main, so a stale checkout shows.
const collectors: Collector[] = config.fake
  ? [buildCollector(), fakeCollector()]
  : [
      buildCollector(),
      registry,
      gitCollector({ onRemoteMoved: (id) => nudges.nudge(id, 'push') }),
      claimsCollector(),
      sessionsCollector(),
      github,
      worktrees,
      vaultCollector({
        home: config.home,
        sharedConfigPath: config.sharedConfigPath,
        index: vaultIndex,
      }),
      skillsCollector(),
      usageCollector(),
      // #327: ends or links the agent runs a restart or a missed session end left live.
      runReconciler({ claude: claudeCli(), runs: runsOf(store), ready }),
      // Opt-in per project, read at startup like hydrateVault.
      retirer({
        after: (projectId) => retireAfter(projectId),
        claude: claudeCli(),
        runs: runsOf(store),
      }),
      // #277: Sweep on a closed issue's worktree, unless its project turns it off. Sweep is
      // written in PowerShell for Windows, so elsewhere a closed issue's worktree stays.
      ...(process.platform === 'win32'
        ? [
            cleanupOnClose(ownSweeps),
            // #351: and on idle build output, when the drive runs low.
            roomKeeper({
              ...ownSweeps,
              settings: roomSettings({
                home: config.home,
                sharedConfigPath: config.sharedConfigPath,
              }),
            }),
          ]
        : []),
      // #277: the free space where the worktrees are, for the Field's low-disk warning.
      diskCollector({ root: registryConfig.roots[0] ?? '~/dev' }),
    ];
/** A project's settings, keyed in the config by its id or folder as `scan` does. */
function projectSettings(projectId: string) {
  return projectConfigFor(registryConfig, projectId, projectFolder(projectId));
}
function projectFolder(projectId: string): string | undefined {
  const project = store.snapshot().projects[projectId];
  return project && basename(project.path);
}
function retireAfter(projectId: string): number | null {
  return retireMinutes(projectSettings(projectId).retireAfterMinutes);
}

// #331: serve first, so a cold start paints the last known state at once (DESIGN.md §5), whatever
// the collectors' first reads run into.
const server = serve(
  { fetch: app.fetch, hostname: config.host, port: config.port },
  ({ address, port }) => {
    const ui =
      config.mode === 'dev' ? `proxying ${config.viteOrigin}` : `serving ${config.webDist}`;
    console.log(`signald (${config.mode}) on http://${address}:${port}, ${ui}`);
    console.log(`Open Signal: ${launchUrl(`http://${address}:${port}`, config.token)}`);
    console.log(
      `store: ${config.dbPath} at event ${store.cursor()}, opened in ${openMs.toFixed(0)} ms`,
    );
  },
);

// #247: paired devices, through `tailscale serve`. Still loopback: nothing binds the network. It
// only opens where config.local.json names this machine, and a clash here mustn't stop Signal.
const remoteServer =
  registryConfig.remoteHosts.length > 0
    ? serve({ fetch: app.fetch, hostname: config.host, port: config.remotePort }, ({ port }) =>
        console.log(
          `remote: paired devices on 127.0.0.1:${port}, for ${registryConfig.remoteHosts.join(', ')}. ` +
            `Point Tailscale here: tailscale serve --bg ${port}`,
        ),
      )
    : null;
remoteServer?.on('error', (e) =>
  console.log(`remote: can't listen on ${config.remotePort}: ${e.message}`),
);

/** What to stop once the collectors have made their first pass; none of it runs before. */
let stopCollectors: Stop = () => {};
let stopSettling = () => {};
let stopAlerts = () => {};

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  // #305: our skill runs end with us, their trees too: claude alone would leave its children.
  await endOrphanedSkillRuns(store, runsOf(store), processes).catch((e: unknown) =>
    console.log(`runs: couldn't end the skill runs: ${(e as Error).message}`),
  );
  stopAlerts();
  stopSettling();
  nudges.stop();
  // A read under way is waited for, but one that hangs has a minute left to run (#331).
  await Promise.race([stopCollectors(), new Promise((resolve) => setTimeout(resolve, 5_000))]);
  server.close();
  remoteServer?.close();
  store.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

const started = await startCollectors(store, collectors);
if (!stopping) {
  stopCollectors = started;
  collectorsReady();
  if (!config.fake)
    stopSettling = watchSettling(
      store.snapshot().sessions,
      (l) => store.subscribe(l),
      (id) => nudges.nudge(id, 'a session settled'),
    );
  // #250: a phone only hears from a machine that can be reached, and only after a first full look.
  if (registryConfig.remoteHosts.length > 0) stopAlerts = alerts.start((l) => store.subscribe(l));
}
