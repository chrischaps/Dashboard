import { useEffect } from 'react';
import { Outlet } from 'react-router';
import { connectEvents } from './store/connect';

export function Shell() {
  // One live line to signald for the whole app; every screen reads the store.
  useEffect(() => connectEvents(), []);

  return (
    <div className="shell">
      <header className="shell-bar">
        <span className="wordmark">SIGNAL</span>
      </header>
      <main className="shell-main">
        <Outlet />
      </main>
    </div>
  );
}
