import { describe, expect, it } from 'vitest';
import { captureToken } from '../token';
import { waitingWords } from './waiting';

describe('an empty screen before signald answers', () => {
  it('waits while connecting, and on a phone, which has no key to lose', () => {
    expect(waitingWords('connecting', false)).toBe('waiting for signald…');
    expect(waitingWords('offline', true)).toBe('waiting for signald…');
  });

  it('says how to get back in when the page was opened without its key', () => {
    expect(waitingWords('offline', false)).toContain('this page has no key');
  });

  it('only waits once it has one: then signald is down', () => {
    globalThis.window = { history: { state: null, replaceState() {} } } as never;
    captureToken({ href: 'http://127.0.0.1:4317/?token=abc' } as Location);
    expect(waitingWords('offline', false)).toBe('waiting for signald…');
  });
});
