import { describe, expect, it } from 'vitest';
import { routes } from './router';

describe('routes', () => {
  it('has the Field at the index and a catch-all', () => {
    const children = routes[0]?.children ?? [];
    expect(children.some((r) => 'index' in r && r.index)).toBe(true);
    expect(children.some((r) => r.path === '*')).toBe(true);
  });
});
