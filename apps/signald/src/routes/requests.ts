import { readFileSync } from 'node:fs';
import {
  asRequestProposal,
  checkProposal,
  type Issue,
  type RequestFileRequest,
  type RequestFileStarted,
  type RequestFiling,
} from '@signal/shared';
import { checkSchema } from '../actions/schema.js';
import { githubProjects } from '../collectors/github.js';
import { loadRegistryConfig } from '../registry/config.js';
import { loadFiler, template, type FiledIssueEvent, type Filer } from '../requests/filer.js';
import { RequestRecords } from '../requests/record.js';
import type { RouteDeps, RouteModule } from './index.js';

/** How filing reaches file.mjs and how fast it goes. Tests swap the module and the pause. */
export interface FilingDeps {
  filer?: () => Promise<Filer>;
  /** ms between creates; file.mjs's PAUSE_MS when absent. */
  pause?: number;
}

const SCHEMA = JSON.parse(
  readFileSync(
    new URL('../../../../skills/request-work/result.schema.json', import.meta.url),
    'utf8',
  ),
) as unknown;

/**
 * Filing (#106): an approved proposal becomes linked issues.
 *
 *   POST /api/requests/file   `RequestFileRequest` → 202 `RequestFileStarted`. Token required.
 *
 * Only the proposal Chris saw: the body carries the hash the panel showed, and a proposal that
 * hashes to anything else (edited after it was shown) is refused, as Approve & merge pins a SHA
 * (#80) and Sweep its plan (#29). Then skills/request-work/scripts/file.mjs, the same filer a
 * plain session runs, with its record in the `requests` table: saved after every step, so a
 * retry of the same proposal continues where the last stopped (signald killed, GitHub down) and
 * files nothing twice. Each issue is announced as `issue.updated` as it's filed, so the Board,
 * Issues and the Stream show it before the GitHub collector's next poll. The run's result is a
 * `RequestFiling`, updated as it goes; one filing of a proposal at a time.
 */
export const requestRoutes: RouteModule = (api, deps) => {
  const records = new RequestRecords(deps.store.db);
  const filing = new Set<string>();
  const filerOf = deps.filing?.filer ?? (() => loadFiler());

  api.post('/requests/file', deps.requireToken, async (c) => {
    let body: RequestFileRequest;
    try {
      body = await c.req.json<RequestFileRequest>();
    } catch {
      return c.json({ error: 'the body is not JSON' }, 400);
    }
    if (typeof body?.hash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(body.hash))
      return c.json({ error: 'hash must be the sha256: the panel showed' }, 400);
    const shape = checkSchema(body.proposal, SCHEMA);
    const proposal = shape.length ? null : asRequestProposal(body.proposal);
    if (!proposal) return c.json({ error: 'that is not a RequestProposal', problems: shape }, 400);
    const problems = checkProposal(proposal);
    if (problems.length) return c.json({ error: 'the proposal has problems', problems }, 400);

    const filer = await filerOf();
    const hash = filer.proposalHash(proposal, template);
    if (hash !== body.hash)
      return c.json(
        {
          error: `the proposal changed after it was shown: it hashes to ${hash}, not ${body.hash}`,
          hash,
        },
        409,
      );

    // Signal's ids are lowercase (`repoId`); the skill writes the repo as `gh` spells it.
    const repo = proposal.request.project;
    const projectId = githubProjects(deps.store.snapshot()).find((id) => id === repo.toLowerCase());
    if (!projectId) return c.json({ error: `${repo} isn't a GitHub project Signal polls` }, 404);
    if (filing.has(hash)) return c.json({ error: 'that proposal is being filed now' }, 409);

    const held = records.get(hash);
    if (held?.status === 'filed')
      return c.json({ error: 'that proposal is filed already', runId: held.runId }, 409);
    // An earlier version of the same request stopped part way: filing this one would file the
    // same tickets again. Retry that one, or close what it filed first.
    const partly = records.partlyFiledLike(proposal, hash);
    if (!held && partly.length) {
      const filedAs = partly.flatMap((r) =>
        [r.filed.epic, ...Object.values(r.filed.tickets)].filter(Boolean).map((f) => `#${f!.n}`),
      );
      return c.json(
        {
          error: `an earlier version of this request stopped part way after filing ${filedAs.join(', ')}; retry that version, or close those first`,
          hash: partly[0]!.hash,
        },
        409,
      );
    }

    const run = deps.actions.runs.create({
      kind: 'action',
      args: ['request-work', 'file', projectId, hash],
      status: 'running',
      projectId,
    });
    const row = records.begin(hash, proposal, held?.filed ?? filer.freshRecord(), run.id);
    filing.add(hash);
    void file(deps, filer, records, projectId, run.id, hash, row.filed).finally(() =>
      filing.delete(hash),
    );
    return c.json<RequestFileStarted>({ runId: run.id, hash, resumed: !!held }, 202);
  });
};

/** Runs the filer and ends the run with what it did. Never throws. */
async function file(
  deps: RouteDeps,
  filer: Filer,
  records: RequestRecords,
  projectId: string,
  runId: string,
  hash: string,
  record: ReturnType<Filer['freshRecord']>,
): Promise<void> {
  const { runs } = deps.actions;
  const proposal = records.get(hash)!.proposal;
  const progress = (): RequestFiling => ({
    repo: proposal.request.project,
    hash,
    done: false,
    epic: record.epic && { key: 'epic', ...pick(record.epic) },
    tickets: Object.entries(record.tickets).map(([key, f]) => ({ key, ...pick(f) })),
    links: { subIssues: record.subIssues.length, blockedBy: record.blockedBy.length },
    assets: record.assets?.commit ?? null,
    createdLabels: record.labels ?? [],
    warnings: record.warnings,
  });
  try {
    const result = await filer.fileProposal(proposal, hash, {
      template,
      gh: deps.gh,
      record,
      save: (r) => {
        records.save(hash, r);
        runs.update(runId, { result: progress() });
      },
      imagePath: (id) => deps.uploads.find(id)?.path ?? null,
      onIssue: (i) => deps.store.publish({ kind: 'issue.updated', issue: issueOf(projectId, i) }),
      trail: loadRegistryConfig(deps.config.home, deps.config.sharedConfigPath).config,
      pause: deps.filing?.pause,
    });
    records.end(hash, result.done ? 'filed' : 'failed', result.error ?? null);
    runs.finish(runId, result.done ? 'done' : 'failed', result);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    records.end(hash, 'failed', error);
    runs.finish(runId, 'failed', { ...progress(), error });
  }
}

const pick = (f: { n: number; title: string; url: string }) => ({
  n: f.n,
  title: f.title,
  url: f.url,
});

/** A filed issue as the GitHub collector would have it, until its next poll says the same. */
function issueOf(projectId: string, i: FiledIssueEvent): Issue {
  const at = i.createdAt ?? new Date().toISOString();
  return {
    projectId,
    n: i.n,
    title: i.title,
    state: 'open',
    labels: i.labels,
    updatedAt: at,
    claimedBy: null,
    claimedAt: null,
    createdAt: at,
  };
}
