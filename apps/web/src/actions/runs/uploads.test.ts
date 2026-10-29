import { describe, expect, it } from 'vitest';
import type { SkillInput } from '@signal/shared';
import { refuseImage } from './uploads';

describe('refuseImage (#104)', () => {
  const shots: SkillInput = {
    name: 'shots',
    label: 'Screenshots',
    type: 'images',
    required: false,
  };

  it('lets the four picture types through, under the limit', () => {
    for (const type of ['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
      expect(refuseImage({ type, size: 1000 }, shots)).toBeNull();
  });

  it('says why before anything is sent', () => {
    expect(refuseImage({ type: 'image/svg+xml', size: 10 }, shots)).toBe(
      'only PNG, JPEG, GIF or WebP',
    );
    expect(refuseImage({ type: 'image/png', size: 6 * 1024 * 1024 }, shots)).toBe(
      '6 MB, over the 5 MB limit',
    );
    expect(refuseImage({ type: 'image/png', size: 300_000 }, { ...shots, maxBytes: 200_000 })).toBe(
      '293 KB, over the 195 KB limit',
    );
  });
});
