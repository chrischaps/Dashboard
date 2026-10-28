import { Outlet } from 'react-router';

export function Shell() {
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
