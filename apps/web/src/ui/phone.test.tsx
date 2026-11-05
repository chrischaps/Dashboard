// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSignal } from '../store/signal';
import { LinkNotice } from './LinkNotice';
import { PhoneDock } from './PhoneDock';
import { isRemote, machineName, registerOfflinePage } from './remote';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;

function draw(node: ReactNode) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

const button = (name: RegExp) =>
  [...host.querySelectorAll('button')].find((b) => name.test(b.textContent ?? '')) ?? null;
const press = (name: RegExp) => act(() => button(name)!.click());
const at = () => host.querySelector('output')!.textContent;
const notice = () => host.querySelector('[role="status"]');

function width(phone: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: phone,
      addEventListener: () => {},
      removeEventListener: () => {},
    })),
  );
}

function Where() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}

const dockAt = (path: string) =>
  draw(
    <MemoryRouter initialEntries={[path]}>
      <PhoneDock />
      <Where />
    </MemoryRouter>,
  );

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the thumb bar (#249)', () => {
  it('is not in the page at desktop widths', () => {
    width(false);
    dockAt('/');
    expect(host.querySelector('nav')).toBeNull();
  });

  it('has a way to every job a phone wants, at phone width', () => {
    width(true);
    dockAt('/');
    for (const name of [/Field/, /Needs you/, /Working/, /Go/]) expect(button(name)).not.toBeNull();
  });

  it('closes Issue focus without a key, and stays in the project', () => {
    width(true);
    dockAt('/p/demo/workshop/issues?issue=7');
    press(/Close/);
    expect(at()).toBe('/p/demo/workshop/issues');
  });

  it('closes PR focus the same way', () => {
    width(true);
    dockAt('/p/demo/workshop/board?pr=82');
    press(/Close/);
    expect(at()).toBe('/p/demo/workshop/board');
  });

  it('goes back to the Field from a project', () => {
    width(true);
    window.scrollTo = vi.fn() as typeof window.scrollTo;
    dockAt('/p/demo/workshop/board');
    press(/Field/);
    expect(at()).toBe('/');
  });
});

describe('saying the machine is out of reach (#249)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useSignal.getState().setLink('live');
  });

  const lose = (ms: number) => {
    act(() => useSignal.getState().setLink('connecting'));
    act(() => vi.advanceTimersByTime(ms));
  };

  it('stays quiet through a blip', () => {
    draw(<LinkNotice remote />);
    lose(2_000);
    expect(notice()).toBeNull();
  });

  it('names the machine once the line has stayed down', () => {
    draw(<LinkNotice remote />);
    lose(5_000);
    expect(notice()!.textContent).toContain(`Can't reach ${machineName()}`);
    expect(button(/Try again/)).not.toBeNull();
  });

  it('goes away when the line comes back', () => {
    draw(<LinkNotice remote />);
    lose(5_000);
    act(() => useSignal.getState().setLink('live'));
    expect(notice()).toBeNull();
  });

  it('never shows on the machine itself', () => {
    draw(<LinkNotice remote={false} />);
    lose(60_000);
    expect(notice()).toBeNull();
  });
});

describe('remote', () => {
  it('is https, which only the tailnet serves', () => {
    expect(isRemote({ protocol: 'https:' })).toBe(true);
    expect(isRemote({ protocol: 'http:' })).toBe(false);
  });

  it("is named by the tailnet name's first label until signald says its label", () => {
    expect(machineName({ hostname: 'legion.tail1234.ts.net' })).toBe('legion');
    registerOfflinePage('desktop');
    expect(machineName({ hostname: 'legion.tail1234.ts.net' })).toBe('desktop');
  });
});
