import { describe, expect, it } from 'vitest';
import { matchRoutes, type RouteObject } from 'react-router';
import { routes } from './router';

const leaf = (path: string): RouteObject | undefined => matchRoutes(routes, path)?.at(-1)?.route;

describe('routes', () => {
  it('has the Field at the index and a catch-all', () => {
    expect(leaf('/')?.index).toBe(true);
    expect(leaf('/nowhere/at/all')?.path).toBe('*');
  });

  it('has the kitchen', () => {
    expect(leaf('/kitchen')?.path).toBe('kitchen');
  });

  it('sends every project URL to the shell, which shares its element with the Field', () => {
    for (const path of ['/p/chrischaps/dashboard/issues', '/p/lovelibs', '/p/a/b/c/d']) {
      expect(leaf(path)?.path).toBe('p/*');
    }
    const field = matchRoutes(routes, '/')!.at(-2)!.route;
    const shell = matchRoutes(routes, '/p/x/board')!.at(-2)!.route;
    expect(shell).toBe(field);
  });
});
