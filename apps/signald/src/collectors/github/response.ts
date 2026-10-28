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
  const split = text.search(/\r?\n\r?\n/);
  const head = split >= 0 && /^HTTP\//.test(text) ? text.slice(0, split) : '';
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

/** How long GitHub has asked us to wait, if it has; null when it hasn't. */
export function rateLimitWait(
  res: GhResponse,
  now: Date,
  options: { reserve: number; stderr?: string },
): { untilMs: number; why: string } | null {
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
    return { untilMs: nowMs + retryAfter * 1000, why: `retry-after ${retryAfter}s` };
  if (limited)
    return {
      untilMs: Number.isFinite(resetMs) && resetMs > nowMs ? resetMs : nowMs + 60_000,
      why: 'rate limited',
    };
  // Not limited yet, but close: stop before the last few points so nothing else of the user's
  // that uses gh is starved.
  if (Number.isFinite(remaining) && remaining < options.reserve && resetMs > nowMs)
    return { untilMs: resetMs, why: `${remaining} points left` };
  return null;
}
