import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { emptySnapshot } from '@signal/shared';
import { commandsFor, type CommandContext } from '../actions/seams';
import { PROJECT_TAB_KEYS, projectPath } from '../routes/project/route';
import { HelpOverlay, Overlay } from './HelpOverlay';
import { useKeysHelp } from './help';
import { KEYMAP, keysHere, type KeyScope } from './keymap';

const SIGNAL = 'chrischaps/dashboard';

const here = (to: string) => {
  const url = new URL(to, 'http://signal');
  return keysHere(url.pathname, url.search);
};

describe('the keyboard map', () => {
  it('has one group per scope, each with something to press', () => {
    const scopes = KEYMAP.map((g) => g.scope);
    expect(new Set(scopes).size).toBe(scopes.length);
    for (const g of KEYMAP) {
      expect(g.bindings.length).toBeGreaterThan(0);
      for (const b of g.bindings) expect(b.chords.flat().length).toBeGreaterThan(0);
    }
  });

  it('lists the bindings the issue names: ?, L, Esc, j / k / x, Ctrl K', () => {
    const keys = (scope: KeyScope) =>
      KEYMAP.find((g) => g.scope === scope)!.bindings.flatMap((b) =>
        b.chords.map((c) => c.join('+')),
      );
    expect(keys('anywhere')).toEqual(expect.arrayContaining(['?', 'esc', 'ctrl+k']));
    expect(keys('field')).toContain('l');
    expect(keys('issues')).toEqual(expect.arrayContaining(['j', 'k', 'x', 'enter', '/']));
    expect(keys('tables')).toEqual(expect.arrayContaining(['j', 'k', 'enter']));
    expect(keys('pr')).toEqual(expect.arrayContaining(['j', 'k', 'o', 'esc']));
  });

  it('lights the Field on the Field', () => {
    expect(here('/')).toEqual({ scopes: ['anywhere', 'field'], label: 'the Field' });
  });

  it("lights a project's tab, then whichever focus is over it", () => {
    expect(here(projectPath(SIGNAL, 'issues')).scopes).toEqual(['anywhere', 'project', 'issues']);
    expect(here(projectPath(SIGNAL, 'issues')).label).toBe('the Issues tab');
    expect(here(projectPath(SIGNAL, 'ci')).scopes).toEqual(['anywhere', 'project', 'tables']);
    expect(here(projectPath(SIGNAL, 'board')).scopes).toEqual(['anywhere', 'project']);
    expect(here(projectPath(SIGNAL, 'issues', { issue: 30 }))).toEqual({
      scopes: ['anywhere', 'project', 'issue-focus'],
      label: 'issue #30',
    });
    expect(here(projectPath(SIGNAL, 'board', { pr: 82 })).scopes).toEqual([
      'anywhere',
      'project',
      'pr',
    ]);
  });

  it('knows every tab, so a new one is a choice and not an accident', () => {
    for (const tab of PROJECT_TAB_KEYS) {
      const h = here(projectPath(SIGNAL, tab));
      expect(h.scopes.slice(0, 2)).toEqual(['anywhere', 'project']);
      expect(h.label).not.toContain('undefined');
    }
  });
});

describe('the keys overlay', () => {
  afterEach(() => useKeysHelp.getState().setOpen(false));

  const render = (at: string, body = <HelpOverlay />) =>
    renderToStaticMarkup(<MemoryRouter initialEntries={[at]}>{body}</MemoryRouter>);

  it('draws nothing until it is opened', () => {
    expect(render('/')).toBe('');
  });

  it('draws every group, the ones that work here first and lit', () => {
    const html = render(projectPath(SIGNAL, 'issues'), <Overlay />);
    expect(html).toContain('here · the Issues tab');
    const order = KEYMAP.map((g) => g.title).sort(
      (a, b) => html.indexOf(`aria-label="${a}"`) - html.indexOf(`aria-label="${b}"`),
    );
    expect(order.slice(0, 3)).toEqual(['Anywhere', 'Project', 'Issues']);
    expect(html.match(/data-lit="true"/g)).toHaveLength(3);
    for (const g of KEYMAP) expect(html).toContain(`aria-label="${g.title}"`);
  });

  it('opens from the command bar', () => {
    const ctx: CommandContext = { state: emptySnapshot(), projectId: null, navigate: () => {} };
    const show = commandsFor(ctx).find((c) => c.id === 'go:keys');
    expect(show?.label).toBe('Show the keys');
    show!.run(ctx);
    expect(useKeysHelp.getState().open).toBe(true);
  });
});
