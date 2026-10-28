import type { RouteObject } from 'react-router';
import { Shell } from './Shell';
import { Field } from './routes/Field';
import { Kitchen } from './routes/Kitchen';
import { NotFound } from './routes/NotFound';

// Every screen is registered here. signald answers unknown paths with index.html,
// so a new route (say /kitchen) only needs an entry in this list.
export const routes: RouteObject[] = [
  {
    path: '/',
    element: <Shell />,
    children: [
      { index: true, element: <Field /> },
      { path: 'kitchen', element: <Kitchen /> },
      { path: '*', element: <NotFound /> },
    ],
  },
];
