import { bodyLimit } from 'hono/body-limit';
import type { Context } from 'hono';
import {
  ALERTS_DISMISS_PATH,
  ALERTS_KINDS_PATH,
  ALERTS_PATH,
  ALERTS_SUBSCRIBE_PATH,
  ALERTS_TEST_PATH,
  ALERTS_UNSUBSCRIBE_PATH,
  type AlertsStatus,
  type Device,
} from '@signal/shared';
import { isPushEndpoint } from '../remote/webpush.js';
import { DEVICE_VAR } from '../security.js';
import type { RouteModule } from './index.js';

const under = (full: string) => full.replace(/^\/api/, '');
const P256_POINT = /^[A-Za-z0-9_-]{87}$/;
const AUTH_SECRET = /^[A-Za-z0-9_-]{22}$/;

/** The paired device behind this request. Only the remote gate sets it. */
const deviceOf = (c: Context): string | null =>
  (c.get(DEVICE_VAR as never) as Device | undefined)?.id ?? null;

/**
 * A phone's alerts (#250). Each is that device's own, so every write needs a device: the loopback
 * UI can read that there's nothing for it here, and that's all.
 *
 *   GET  /api/alerts              `AlertsStatus`.
 *   POST /api/alerts/subscribe    a `PushSubscription`'s JSON. 400 if it isn't one, or is for
 *                                 anything but a browser's push service.
 *   POST /api/alerts/unsubscribe  turns them off.
 *   POST /api/alerts/kinds        `{ kinds }`. 409 while they're off.
 *   POST /api/alerts/dismiss      `{ through }`, from the service worker.
 *   POST /api/alerts/test         one push now. 502 with why, if it didn't get through.
 */
export const alertRoutes: RouteModule = (api, { alerts }) => {
  const small = bodyLimit({ maxSize: 4096, onError: (c) => c.text('Too large', 413) });

  api.get(under(ALERTS_PATH), (c) => c.json<AlertsStatus>(alerts.status(deviceOf(c))));

  api.post(under(ALERTS_SUBSCRIBE_PATH), small, async (c) => {
    const device = deviceOf(c);
    if (!device) return c.json({ error: 'alerts belong to a paired device' }, 403);
    const body = (await c.req.json().catch(() => null)) as {
      endpoint?: unknown;
      keys?: { p256dh?: unknown; auth?: unknown };
    } | null;
    const endpoint = body?.endpoint;
    const p256dh = body?.keys?.p256dh;
    const auth = body?.keys?.auth;
    if (
      typeof endpoint !== 'string' ||
      !isPushEndpoint(endpoint) ||
      typeof p256dh !== 'string' ||
      !P256_POINT.test(p256dh) ||
      typeof auth !== 'string' ||
      !AUTH_SECRET.test(auth)
    )
      return c.json({ error: "that isn't a browser's push subscription" }, 400);
    alerts.subscribe(device, { endpoint, p256dh, auth });
    return c.json<AlertsStatus>(alerts.status(device));
  });

  api.post(under(ALERTS_UNSUBSCRIBE_PATH), (c) => {
    const device = deviceOf(c);
    if (!device) return c.json({ error: 'alerts belong to a paired device' }, 403);
    alerts.unsubscribe(device);
    return c.json<AlertsStatus>(alerts.status(device));
  });

  api.post(under(ALERTS_KINDS_PATH), small, async (c) => {
    const device = deviceOf(c);
    if (!device) return c.json({ error: 'alerts belong to a paired device' }, 403);
    const body = (await c.req.json().catch(() => null)) as { kinds?: unknown } | null;
    if (!Array.isArray(body?.kinds)) return c.json({ error: 'kinds must be a list' }, 400);
    if (alerts.setKinds(device, body.kinds) === null)
      return c.json({ error: 'unknown kind, or alerts are off' }, 409);
    return c.json<AlertsStatus>(alerts.status(device));
  });

  api.post(under(ALERTS_DISMISS_PATH), small, async (c) => {
    const device = deviceOf(c);
    if (!device) return c.json({ error: 'alerts belong to a paired device' }, 403);
    const body = (await c.req.json().catch(() => null)) as { through?: unknown } | null;
    if (typeof body?.through !== 'number' || !Number.isFinite(body.through))
      return c.json({ error: 'through must be a number' }, 400);
    alerts.dismiss(device, body.through);
    return c.json({ ok: true });
  });

  api.post(under(ALERTS_TEST_PATH), async (c) => {
    const device = deviceOf(c);
    if (!device) return c.json({ error: 'alerts belong to a paired device' }, 403);
    const { ok, error } = await alerts.test(device);
    return ok ? c.json({ ok }) : c.json({ error }, 502);
  });
};
