import type { RouteObject } from 'react-router';
import { Shell } from './Shell';
import { Alerts } from './routes/alerts/Alerts';
import { Kitchen } from './routes/Kitchen';
import { NotFound } from './routes/NotFound';
import { FieldStage } from './routes/project/Stage';
import { PROJECT_ROOT } from './routes/project/route';

// Every screen is registered here. signald answers unknown paths with index.html,
// so a new route (say /kitchen) only needs an entry in this list.
export const routes: RouteObject[] = [
  {
    path: '/',
    element: <Shell />,
    children: [
      {
        // The Field and a project pulled forward over it share one element, so the Field
        // stays mounted (and where it was) while a project is open. FieldStage reads the path.
        element: <FieldStage />,
        children: [{ index: true }, { path: `${PROJECT_ROOT}/*` }],
      },
      { path: 'kitchen', element: <Kitchen /> },
      { path: 'alerts', element: <Alerts /> },
      { path: '*', element: <NotFound /> },
    ],
  },
];
