import { describe, expect, it } from 'vitest';
import { depthForDays, sizeForOpen } from './encodings';

describe('sizeForOpen', () => {
  it('gives a repo with nothing open the smallest pane', () => {
    expect(sizeForOpen(0, 69)).toBe('xs');
  });

  it('gives the busiest repo the largest pane', () => {
    expect(sizeForOpen(69, 69)).toBe('xl');
  });

  it('grows on a square-root scale, so small counts still read', () => {
    expect(sizeForOpen(1, 69)).toBe('s');
    expect(sizeForOpen(18, 69)).toBe('m');
    expect(sizeForOpen(38, 69)).toBe('l');
  });
});

describe('depthForDays', () => {
  it('puts today in front and 10+ days at the back', () => {
    expect([0, 0.5, 1, 3, 4, 9, 10, 40].map(depthForDays)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });
});
