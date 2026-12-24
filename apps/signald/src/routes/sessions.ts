import type { Context } from 'hono';
import type { Run, Session, SessionActionResult, SessionVerb } from '@signal/shared';
import { run, type RunResult } from '../run.js';
import { openCommand, terminalCommand, type Spawnable } from '../terminal.js';
import type { RouteDeps, RouteModule } from './index.js';

/**
 * Session control (#23, DESIGN.md §8), built on #21's findings (`docs/spikes/claude-bg.md` §4–5):
 *
 *   POST /api/sessions/:sessionId/attach    a terminal running `claude attach <id>`
 *   POST /api/sessions/:sessionId/desktop   `claude stop <id>`, then `claude://resume?session=…`
 *   POST /api/sessions/:sessionId/stop      `claude stop <id>`
 *   POST /api/sessions/:sessionId/remove    `claude rm <id>`; body `{ discard }` passes back the
 *                                           `--discard-unpushed` value a kept rm printed
 *
 * Every one needs the token, acts only on a `background` session the store holds (an
 * interactive one belongs to the Claude app or its terminal: 409), and is recorded as a run of
 * kind `action`, so it shows in the Stream. Nothing goes through a shell: claude through
 * `deps.actions.claude`, the terminal and the deep link through `run()`, all argument arrays.
 */
export const sessionRoutes: RouteModule = (api, deps) => {
  for (const verb of SESSION_VERBS)
    api.post(`/sessions/:sessionId/${verb}`, deps.requireToken, (c) => act(c, verb, deps));
};

export const SESSION_VERBS: readonly SessionVerb[] = ['attach', 'desktop', 'stop', 'remove'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * What isn't `claude`: the terminal and the deep link. An object so tests can swap them
 * (`vi.spyOn(openers, 'terminal')`) without a Windows Terminal or a Claude app.
 */
export const openers = {
  /** A terminal running `claude attach <id>`: never attach without one. */
  terminal: (title: string, bgId: string): Promise<RunResult> =>
    spawn(terminalCommand({ title, argv: ['claude', 'attach', bgId] })),
  /** Opens the conversation in the desktop app. The uuid is checked before it gets here. */
  desktop: (uuid: string): Promise<RunResult> =>
    spawn(openCommand(`claude://resume?session=${uuid}`)),
};

const spawn = ({ file, args }: Spawnable) => run(file, args);

/** The `--discard-unpushed` value each kept rm printed, by session: only these are passed back. */
const discards = new Map<string, string>();

async function act(c: Context, verb: SessionVerb, deps: RouteDeps) {
  const sessionId = c.req.param('sessionId') ?? '';
  if (!UUID.test(sessionId)) return c.json({ error: 'not a session id' }, 400);
  const session = deps.store.snapshot().sessions[sessionId];
  if (!session) return c.json({ error: 'no such session' }, 404);
  if (session.kind !== 'background')
    return c.json({ error: 'an interactive session: close it in the Claude app' }, 409);

  let discard: string | null = null;
  if (verb === 'remove') {
    const body = (await c.req.json().catch(() => ({}))) as { discard?: unknown };
    if (body.discard !== undefined) {
      if (typeof body.discard !== 'string' || body.discard !== discards.get(sessionId))
        return c.json({ error: 'that discard is not the one claude offered' }, 400);
      discard = body.discard;
    }
  }

  const bgId = sessionId.slice(0, 8);
  const args = claudeArgs(verb, bgId, discard);
  const { runs, claude } = deps.actions;
  const started = performance.now();
  const record = runs.create({
    kind: 'action',
    args,
    status: 'running',
    sessionId,
    projectId: session.projectId,
    issueN: session.issueN,
  });

  let out: RunResult;
  try {
    if (verb === 'attach') out = await openers.terminal(terminalTitle(session), bgId);
    else {
      out = await claude(args);
      // Open in desktop: the background job has to stop first, or the app finds it running.
      if (verb === 'desktop' && out.exitCode === 0) {
        const stopped = out;
        out = await openers.desktop(sessionId);
        out = { ...out, stdout: [stopped.stdout, out.stdout].filter(Boolean).join('\n') };
      }
    }
  } catch (err) {
    out = { stdout: '', stderr: (err as Error).message, exitCode: -1 };
  }

  const result = outcome(verb, out, Math.round(performance.now() - started));
  if (verb === 'remove') {
    if (result.discard) discards.set(sessionId, result.discard);
    else discards.delete(sessionId);
  }
  const finished: Run = runs.finish(record.id, result.ok ? 'done' : 'failed', result);
  return c.json({ run: finished, ...result }, result.ok || result.kept ? 200 : 502);
}

/** The claude argv for a verb; for attach, what the terminal tab runs. */
export function claudeArgs(verb: SessionVerb, bgId: string, discard: string | null = null) {
  switch (verb) {
    case 'attach':
      return ['attach', bgId];
    case 'desktop':
    case 'stop':
      return ['stop', bgId];
    case 'remove':
      return ['rm', bgId, ...(discard ? ['--discard-unpushed', discard] : [])];
  }
}

/**
 * The tab's title. Windows Terminal reads its own command line and splits it at `;` into
 * further commands, so a session named `x; new-tab cmd` would open a second tab: those
 * characters go, and the length is capped.
 */
export function terminalTitle(session: Pick<Session, 'name' | 'sessionId'>): string {
  const name = (session.name || session.sessionId.slice(0, 8)).replace(/[;"\\\s]+/g, ' ');
  return name.trim().slice(0, 60) || session.sessionId.slice(0, 8);
}

/**
 * What a verb's exit means (#21 §4). rm's exit 1 is "kept": the worktree has uncommitted work
 * or unpushed commits, the session is stopped and the folder stays. Its stdout says why and,
 * for unpushed commits, prints the one-time `--discard-unpushed <sha>@<worktree>` value.
 * Claude Code 2.1.312 quotes paths with curly quotes (“…”); straight ones are read too.
 */
export function outcome(verb: SessionVerb, out: RunResult, ms: number): SessionActionResult {
  const stdout = clip(out.stdout);
  const stderr = clip(out.stderr);
  const ok = out.exitCode === 0;
  const kept = verb === 'remove' && out.exitCode === 1 && /^kept\b/m.test(out.stdout);
  const discard = kept
    ? (/--discard-unpushed\s+([0-9a-f]{7,40}@[\w.-]+)/.exec(out.stdout)?.[1] ?? null)
    : null;
  const worktree =
    /worktree retained at (.+?)\s*$/m.exec(out.stdout)?.[1] ??
    /worktree(?::| is still at) ["“]([^"”]+)["”]/.exec(out.stdout)?.[1] ??
    null;
  return {
    verb,
    ok,
    kept,
    discard,
    worktree,
    exitCode: out.exitCode,
    message: (ok || kept ? stdout : stderr || stdout) || (ok ? 'done' : `exit ${out.exitCode}`),
    stdout,
    stderr,
    ms,
  };
}

function clip(text: string, max = 4000): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}
