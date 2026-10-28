import { Link, useLocation } from 'react-router';
import { Pane } from '../ui/Pane';

export function NotFound() {
  const { pathname } = useLocation();
  return (
    <section className="field">
      <Pane className="carrier" title="no route" tone="attention">
        <h1>{pathname}</h1>
        <p className="lede">
          <Link to="/">Back to the Field</Link>
        </p>
      </Pane>
    </section>
  );
}
