import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { routes } from './router';
import { captureToken } from './token';
import { holdWhenHidden } from './ui/visibility';
import { registerOfflinePage } from './ui/remote';
import './index.css';
import './styles/phone.css';

captureToken();
// #232: nothing animates while the window is hidden, minimised or in the tray.
holdWhenHidden();
// #249: over the tailnet, a page that says so when this machine can't be reached.
registerOfflinePage();
const router = createBrowserRouter(routes);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
