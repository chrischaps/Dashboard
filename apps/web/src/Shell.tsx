import { Link, Outlet } from 'react-router';

export function Shell() {
  return (
    <div className="shell">
      <header className="shell-bar">
        <Link to="/" className="wordmark">
          SIGNAL
        </Link>
      </header>
      <main className="shell-main">
        <Outlet />
      </main>
    </div>
  );
}
