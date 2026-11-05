import { describe, expect, it } from 'vitest';
import type { AlertItem } from '@signal/shared';
import { alertPath, landingPath } from './Alerts';

const ID = 'chrischaps/dashboard';
const item = (over: Partial<AlertItem>): AlertItem => ({
  key: 'k',
  kind: 'waiting',
  projectId: ID,
  projectName: 'Signal',
  n: null,
  title: 't',
  since: '2026-11-05T10:00:00Z',
  ...over,
});

describe('alertPath', () => {
  it('opens each kind where it can be dealt with', () => {
    expect(alertPath(item({ kind: 'waiting' }))).toBe(`/p/${ID}/sessions`);
    expect(alertPath(item({ kind: 'review', n: 7 }))).toBe(`/p/${ID}/board?pr=7`);
    expect(alertPath(item({ kind: 'failed' }))).toBe(`/p/${ID}/ci`);
    expect(alertPath(item({ kind: 'failed', n: 9 }))).toBe(`/p/${ID}/issues?issue=9`);
    expect(alertPath(item({ kind: 'stalled', n: 3 }))).toBe(`/p/${ID}/issues?issue=3`);
  });

  it('has nowhere to go for a session outside any project', () => {
    expect(alertPath(item({ projectId: null }))).toBeNull();
  });
});

describe('landingPath', () => {
  const old = item({ key: 'old', projectId: 'chrischaps/flint' });
  const fresh = item({ key: 'fresh' });

  it('goes to the one thing the alert was about, past older ones still waiting', () => {
    expect(landingPath([old, fresh], ['fresh'])).toBe(`/p/${ID}/sessions`);
  });

  it('stays on the list for several', () => {
    expect(landingPath([old, fresh], ['old', 'fresh'])).toBeNull();
  });

  it('stays on the list when what it was about has already been dealt with', () => {
    expect(landingPath([old], ['fresh'])).toBeNull();
  });
});
