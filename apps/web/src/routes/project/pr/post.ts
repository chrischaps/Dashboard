import {
  prActionPath,
  type PrActionRequest,
  type PrActionResponse,
  type PrVerb,
} from '@signal/shared';
import { signalFetch } from '../../../token';

/** What PR focus does to the PR in front of it (#80); #81 adds Request changes beside these. */
export async function postPrAction(
  projectId: string,
  n: number,
  verb: PrVerb,
  body: PrActionRequest = {},
): Promise<PrActionResponse | { error: string }> {
  try {
    const res = await signalFetch(prActionPath(projectId, n, verb), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as Partial<PrActionResponse> & {
      error?: string;
    };
    if (json.verb) return json as PrActionResponse;
    return { error: json.error ?? `signald answered ${res.status}` };
  } catch (err) {
    return { error: (err as Error).message };
  }
}
