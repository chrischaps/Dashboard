import { Link, useLocation } from 'react-router';

export function NotFound() {
  const { pathname } = useLocation();
  return (
    <section className="field">
      <div className="carrier">
        <p className="status">no route</p>
        <h1>{pathname}</h1>
        <p className="lede">
          <Link to="/">Back to the Field</Link>
        </p>
      </div>
    </section>
  );
}
