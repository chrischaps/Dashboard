import { describe, expect, it } from 'vitest';
import { SIGNAL_HOST, SIGNAL_PORT } from './index.js';

describe('shared constants', () => {
  it('pins signald to localhost:4317', () => {
    expect(SIGNAL_HOST).toBe('127.0.0.1');
    expect(SIGNAL_PORT).toBe(4317);
  });
});
