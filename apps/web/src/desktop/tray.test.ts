import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptySnapshot, type Session } from '@signal/shared';
import { useSignal } from '../store/signal';
import { reportToTray } from './tray';

const working = (id: string): Session => ({
  sessionId: id,
  pid: 1,
  projectId: null,
  cwd: `C:\\dev\\x-${id}`,
  kind: 'background',
  name: id,
  status: 'working',
  issueN: null,
  rssBytes: 0,
  startedAt: '2026-10-29T11:00:00Z',
  seenAt: '2026-10-29T12:00:00Z',
});

afterEach(() => useSignal.setState({ state: emptySnapshot(), link: 'connecting' }));

describe('reportToTray', () => {
  it('does nothing outside the desktop shell', () => {
    const send = vi.fn(() => Promise.resolve());
    reportToTray(send, false)();
    expect(send).not.toHaveBeenCalled();
  });

  it('sends the counts at once, then only when they change', () => {
    const send = vi.fn(() => Promise.resolve());
    const stop = reportToTray(send, true);
    expect(send).toHaveBeenLastCalledWith({ working: 0, needs: 0, link: 'connecting' });

    const state = emptySnapshot();
    state.sessions = { s1: working('s1') };
    useSignal.getState().applySnapshot(state);
    expect(send).toHaveBeenLastCalledWith({ working: 1, needs: 0, link: 'live' });

    // A patch that moves nothing the tray shows sends nothing.
    useSignal.setState({ lastPatchId: 7 });
    expect(send).toHaveBeenCalledTimes(2);

    useSignal.getState().setLink('offline');
    expect(send).toHaveBeenLastCalledWith({ working: 1, needs: 0, link: 'offline' });
    stop();
    useSignal.getState().setLink('live');
    expect(send).toHaveBeenCalledTimes(3);
  });
});
