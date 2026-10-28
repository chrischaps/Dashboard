import { TOKEN_HEADER, TOKEN_PARAM } from '@signal/shared';

// The install token (#2). signald prints a launch URL, http://127.0.0.1:4317/?token=…; the
// UI takes the token from it once, keeps it in this module only (never storage, so another
// tab or a reload can't find it), and drops it from the address bar and history.

let token: string | null = null;

/** Reads `?token=` from the launch URL and removes it. main.tsx calls this before routing. */
export function captureToken(location: Location = window.location): string | null {
  const url = new URL(location.href);
  const fromUrl = url.searchParams.get(TOKEN_PARAM);
  if (fromUrl) {
    token = fromUrl;
    url.searchParams.delete(TOKEN_PARAM);
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }
  return token;
}

export function getToken(): string | null {
  return token;
}

/** fetch() with the token attached. Use it for every POST to signald. */
export function signalFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token) headers.set(TOKEN_HEADER, token);
  return fetch(input, { ...init, headers });
}

/** An SSE URL with the token as `?token=`, since EventSource can't set headers. */
export function withTokenParam(path: string): string {
  const url = new URL(path, window.location.origin);
  if (token) url.searchParams.set(TOKEN_PARAM, token);
  return url.pathname + url.search;
}
