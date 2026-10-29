import type { RunResult } from '../run.js';

export interface FakeIssue {
  number: number;
  id: number;
  title: string;
  body: string;
  labels: string[];
  html_url: string;
  created_at: string;
  updated_at: string;
  subIssues: number[];
  blockedBy: number[];
}

export interface FakeOptions {
  labels?: string[];
  /** false: the sub-issue and dependency APIs answer 404, as on a repo without them. */
  relations?: boolean;
  /**
   * Called before each issue create with how many there have been. `'kill'` throws before
   * creating, as signald dying would; `'lose'` creates it and then throws, so the caller never
   * hears the number.
   */
  onCreate?: (count: number) => 'kill' | 'lose' | void;
}

/**
 * Enough of GitHub's REST API, behind `gh api`'s argument shape, for filing (#106): labels,
 * issues, sub-issues, blocked-by and git data. Every call is kept in `calls`.
 */
export function fakeGitHub(repo: string, options: FakeOptions = {}) {
  const labels = new Set(options.labels ?? []);
  const issues = new Map<number, FakeIssue>();
  const refs = new Map<string, string>();
  const commits = new Map<string, { tree: string; parents: string[]; message: string }>();
  const trees = new Map<string, { path: string; sha: string }[]>();
  const blobs = new Map<string, string>();
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let creates = 0;
  let sha = 0;
  const nextSha = () => (++sha).toString(16).padStart(40, '0');

  const ok = (v: unknown): RunResult => ({ stdout: JSON.stringify(v), stderr: '', exitCode: 0 });
  const fail = (status: number, what: string): RunResult => ({
    stdout: '',
    stderr: `gh: ${what} (HTTP ${status})`,
    exitCode: 1,
  });
  const page = <T>(items: T[], q: URLSearchParams) => {
    const per = Number(q.get('per_page') ?? 30);
    const p = Number(q.get('page') ?? 1);
    return items.slice((p - 1) * per, p * per);
  };
  /** As GitHub answers: labels as objects, and no relations in the issue itself. */
  const strip = (i: FakeIssue) => ({
    number: i.number,
    id: i.id,
    title: i.title,
    body: i.body,
    html_url: i.html_url,
    created_at: i.created_at,
    updated_at: i.updated_at,
    labels: i.labels.map((name) => ({ name })),
  });

  const gh = async (args: string[], opts?: { input?: string }): Promise<RunResult> => {
    const method = args[args.indexOf('-X') + 1]!;
    const [path, query = ''] = args[args.indexOf('-X') + 2]!.split('?');
    const q = new URLSearchParams(query);
    const body = opts?.input ? (JSON.parse(opts.input) as Record<string, unknown>) : undefined;
    calls.push({ method, path: path!, body });
    const base = `repos/${repo}/`;
    if (!path!.startsWith(base)) return fail(404, 'Not Found');
    const rest = path!.slice(base.length);
    let m: RegExpExecArray | null;

    if (rest === 'labels' && method === 'GET')
      return ok(
        page(
          [...labels].map((name) => ({ name })),
          q,
        ),
      );
    if (rest === 'labels' && method === 'POST') {
      if (labels.has(body!.name as string)) return fail(422, 'Validation Failed');
      labels.add(body!.name as string);
      return ok(body);
    }
    if (rest === 'issues' && method === 'GET') {
      const since = q.get('since') ?? '';
      return ok(page([...issues.values()].filter((i) => i.updated_at >= since).map(strip), q));
    }
    if (rest === 'issues' && method === 'POST') {
      const what = options.onCreate?.(creates);
      if (what === 'kill') throw new Error('signald was killed');
      creates++;
      const n = issues.size + 1;
      const at = new Date().toISOString();
      const issue: FakeIssue = {
        number: n,
        id: 9000 + n,
        title: body!.title as string,
        body: body!.body as string,
        labels: (body!.labels as string[]) ?? [],
        html_url: `https://example.test/${repo}/issues/${n}`,
        created_at: at,
        updated_at: at,
        subIssues: [],
        blockedBy: [],
      };
      for (const l of issue.labels) if (!labels.has(l)) return fail(422, `no label ${l}`);
      issues.set(n, issue);
      if (what === 'lose') throw new Error('the connection dropped after GitHub made it');
      return ok(strip(issue));
    }
    if ((m = /^issues\/(\d+)$/.exec(rest))) {
      const issue = issues.get(Number(m[1]));
      if (!issue) return fail(404, 'Not Found');
      if (method === 'PATCH') issue.body = body!.body as string;
      return ok(strip(issue));
    }
    if ((m = /^issues\/(\d+)\/(sub_issues|dependencies\/blocked_by)$/.exec(rest))) {
      if (options.relations === false) return fail(404, 'Not Found');
      const issue = issues.get(Number(m[1]));
      if (!issue) return fail(404, 'Not Found');
      const list = m[2] === 'sub_issues' ? issue.subIssues : issue.blockedBy;
      const byId = (id: number) => [...issues.values()].find((i) => i.id === id);
      if (method === 'GET')
        return ok(
          page(
            list.map((id) => strip(byId(id)!)),
            q,
          ),
        );
      const id = (body!.sub_issue_id ?? body!.issue_id) as number;
      if (!byId(id) || list.includes(id)) return fail(422, 'Validation Failed');
      list.push(id);
      return ok(strip(issue));
    }

    // Git data, for the images (#102).
    if ((m = /^git\/ref\/heads\/(.+)$/.exec(rest))) {
      const at = refs.get(m[1]!);
      return at ? ok({ object: { sha: at } }) : fail(404, 'Not Found');
    }
    if ((m = /^git\/commits\/(\w+)$/.exec(rest)) && method === 'GET') {
      const c = commits.get(m[1]!);
      return c ? ok({ sha: m[1], tree: { sha: c.tree } }) : fail(404, 'Not Found');
    }
    if (rest === 'git/blobs') {
      const s = nextSha();
      blobs.set(s, body!.content as string);
      return ok({ sha: s });
    }
    if (rest === 'git/trees') {
      const s = nextSha();
      const baseTree = trees.get(body!.base_tree as string) ?? [];
      const added = (body!.tree as { path: string; sha: string }[]).map((t) => ({
        path: t.path,
        sha: t.sha,
      }));
      trees.set(s, [...baseTree.filter((t) => !added.some((a) => a.path === t.path)), ...added]);
      return ok({ sha: s });
    }
    if (rest === 'git/commits') {
      const s = nextSha();
      commits.set(s, {
        tree: body!.tree as string,
        parents: body!.parents as string[],
        message: body!.message as string,
      });
      return ok({ sha: s });
    }
    if (rest === 'git/refs' && method === 'POST') {
      refs.set((body!.ref as string).replace('refs/heads/', ''), body!.sha as string);
      return ok({});
    }
    if ((m = /^git\/refs\/heads\/(.+)$/.exec(rest)) && method === 'PATCH') {
      refs.set(m[1]!, body!.sha as string);
      return ok({});
    }
    return fail(404, `Not Found: ${method} ${rest}`);
  };

  return { gh, labels, issues, refs, commits, trees, blobs, calls };
}
