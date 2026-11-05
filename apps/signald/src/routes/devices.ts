import {
  DEVICES_PAIR_PATH,
  DEVICES_PATH,
  PAIR_PAGE_PATH,
  type DevicesStatus,
  type PairAnswer,
} from '@signal/shared';
import type { RouteModule } from './index.js';

const under = (full: string) => full.replace(/^\/api/, '');
const MAX_NAME = 40;

/**
 * The Devices panel (#247), loopback only: the remote gate refuses these paths outright, so a
 * phone can't mint or revoke devices.
 *
 *   GET  /api/devices             `DevicesStatus`. Token required, like any private read.
 *   POST /api/devices/pair        `{ name }` to a QR code's URL. 409 until this machine has a
 *                                 tailnet name, 400 for a name that isn't one.
 *   POST /api/devices/:id/revoke  locks that device out from its next request. 404 if unknown.
 */
export const deviceRoutes: RouteModule = (
  api,
  { alerts, config, devices, remoteHosts, requireToken },
) => {
  api.get(under(DEVICES_PATH), requireToken, (c) =>
    c.json<DevicesStatus>({
      hosts: [...remoteHosts],
      remotePort: config.remotePort,
      devices: devices.list(),
    }),
  );

  api.post(under(DEVICES_PAIR_PATH), async (c) => {
    const host = remoteHosts[0];
    if (!host) return c.json({ error: 'remoteHosts is not set on this machine' }, 409);
    const body: unknown = await c.req.json().catch(() => null);
    const raw = (body as { name?: unknown } | null)?.name;
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (name === '' || name.length > MAX_NAME)
      return c.json({ error: `name must be 1 to ${MAX_NAME} characters` }, 400);
    const { code, expiresAt } = devices.startPairing(name);
    return c.json<PairAnswer>({
      url: `https://${host}${PAIR_PAGE_PATH}#${code}`,
      expiresAt: new Date(expiresAt).toISOString(),
    });
  });

  api.post(`${under(DEVICES_PATH)}/:id/revoke`, (c) => {
    const id = c.req.param('id');
    if (!devices.revoke(id)) return c.json({ error: 'no such device' }, 404);
    // #250: a revoked phone stops hearing from this machine at once.
    alerts.unsubscribe(id);
    return c.json({ ok: true });
  });
};
