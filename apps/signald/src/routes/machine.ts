import { MACHINE_PATH } from '@signal/shared';
import type { RouteModule } from './index.js';

/** `GET /api/machine`: which Signal this is, and the machines to switch to (#248). */
export const machineRoutes: RouteModule = (api, { machine, requireToken }) => {
  api.get(MACHINE_PATH.replace(/^\/api/, ''), requireToken, (c) => c.json(machine));
};
