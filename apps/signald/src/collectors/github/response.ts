import type { GraphqlBody } from './query.js';

/** What `gh api -i` printed: the HTTP status, the headers (lower-cased names) and the body. */
export interface GhResponse {
  status: number | null;
  headers: Record<string, string>;
  body: GraphqlBody | null;
}

/**
 * Splits `gh api -i` output into its parts. gh prints the response even when it exits non-zero
 * (a 403, a 502), so this works on both; anything it can't read gives nulls, never a throw.
 */
export function parseGhOutput(stdout: string): GhResponse {
  const text = stdout.replace(/^\uFEFF/, '');
  const isHttp = /^HTTP\//.test(text);
  // #268: a 304 has no body, and some gh builds print its headers with no blank line after.
  const found = text.search(/\r?\n\r?\n/);
  const split = found >= 0 ? found : isHttp ? text.length : -1;
  const head = split >= 0 && isHttp ? text.slice(0, split).trimEnd() : '';
  const rest = head ? text.slice(split).trimStart() : text.trim();
  const [statusLine, ...lines] = head ? head.split(/\r?\n/) : [];
  const headers: Record<string, string> = {};
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon > 0)
      headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  let body: GraphqlBody | null;
  try {
    body = rest ? (JSON.parse(rest) as GraphqlBody) : null;
  } catch {
    body = null;
  }
  const status = Number(statusLine?.match(/^HTTP\/[\d.]+\s+(\d{3})/)?.[1]);
  return { status: Number.isFinite(status) ? status : null, headers, body };
}

/**
 * A wait, and whose it is: GitHub's (`retry-after`, `limited`), or Signal's own choice to leave
 * the last `reserve` points of the hour for everything else on the account (`reserve`, #179).
 */
export interface RateLimitWait {
  untilMs: number;
  why: string;
  kind: 'retry-after' | 'limited' | 'reserve';
}

/** How long GitHub has asked us to wait, if it has; null when it hasn't. */
export function rateLimitWait(
  res: GhResponse,
  now: Date,
  options: { reserve: number; stderr?: string },
): RateLimitWait | null {
  const h = res.headers;
  const nowMs = now.getTime();
  const resetMs = h['x-ratelimit-reset'] ? Number(h['x-ratelimit-reset']) * 1000 : NaN;
  const remaining = h['x-ratelimit-remaining'] ? Number(h['x-ratelimit-remaining']) : NaN;
  const retryAfter = h['retry-after'] ? Number(h['retry-after']) : NaN;
  const limited =
    res.status === 429 ||
    (res.status === 403 && (remaining === 0 || Number.isFinite(retryAfter))) ||
    res.body?.errors?.some((e) => e.type === 'RATE_LIMITED') === true ||
    /rate limit/i.test(options.stderr ?? '');

  // A secondary limit says how long in Retry-After; the hourly one says when in X-RateLimit-Reset.
  if (Number.isFinite(retryAfter) && (limited || retryAfter > 0))
    return {
      untilMs: nowMs + retryAfter * 1000,
      why: `retry-after ${retryAfter}s`,
      kind: 'retry-after',
    };
  if (limited)
    return {
      untilMs: Number.isFinite(resetMs) && resetMs > nowMs ? resetMs : nowMs + 60_000,
      why: 'rate limited',
      kind: 'limited',
    };
  // Not limited yet, but close: stop before the last few points so nothing else of the user's
  // that uses gh is starved.
  if (Number.isFinite(remaining) && remaining < options.reserve && resetMs > nowMs)
    return { untilMs: resetMs, why: `${remaining} points left`, kind: 'reserve' };
  return null;
}

/** The hourly budget as one answer's headers state it; null when they don't. */
export function rateLimitBudget(
  res: GhResponse,
): { remaining: number; limit: number | null; resetMs: number } | null {
  const h = res.headers;
  const remaining = Number(h['x-ratelimit-remaining'] ?? NaN);
  const resetMs = Number(h['x-ratelimit-reset'] ?? NaN) * 1000;
  const limit = Number(h['x-ratelimit-limit'] ?? NaN);
  if (!Number.isFinite(remaining) || !Number.isFinite(resetMs)) return null;
  return { remaining, limit: Number.isFinite(limit) ? limit : null, resetMs };
}
