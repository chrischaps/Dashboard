import { describe, expect, it } from 'vitest';
import { NOTE_PARAM, notePath, shortTitle, wikiTargets, withNote } from './links';

const NOTE =
  "C:/Users/chris/OneDrive/Documents/Claude's Vault/The Capitol - #557 & the grass (draft) - 2026-10-21.md";

describe('notePath', () => {
  it('opens a note in a project’s Vault tab, its path escaped whole', () => {
    const url = notePath('chrischaps/TheCapitol', NOTE);
    expect(url.startsWith('/p/chrischaps/TheCapitol/vault?note=')).toBe(true);
    expect(url.slice(url.indexOf('?') + 1)).not.toMatch(/[ #&]/); // nothing that ends the value
    expect(new URL(url, 'http://x').searchParams.get(NOTE_PARAM)).toBe(NOTE);
  });
});

describe('withNote', () => {
  it('sets or clears the note and keeps the rest', () => {
    const next = withNote(new URLSearchParams('issue=557'), NOTE);
    expect(next.get('issue')).toBe('557');
    expect(next.get(NOTE_PARAM)).toBe(NOTE);
    expect(withNote(next, null).toString()).toBe('issue=557');
  });
});

describe('wikiTargets', () => {
  it('looks a link up without case, and tells a missing note from an unlisted link', () => {
    const map = wikiTargets([
      { ref: 'About Chris', path: '/v/About Chris.md' },
      { ref: 'Missing', path: null },
    ]);
    expect(map.get('about chris')).toBe('/v/About Chris.md');
    expect(map.get('missing')).toBeNull();
    expect(map.get('sketch.png')).toBeUndefined();
  });
});

describe('shortTitle', () => {
  it('drops the longest matching project prefix and its separator', () => {
    const prefixes = ['The Capitol', 'Capitol ', 'The Capitol Console'];
    expect(shortTitle('The Capitol - grass caps the faucet', prefixes)).toBe(
      'grass caps the faucet',
    );
    expect(shortTitle('The Capitol Console: the mint', prefixes)).toBe('the mint');
    expect(shortTitle('capitol economy plan', prefixes)).toBe('economy plan');
    expect(shortTitle('Flint audio', prefixes)).toBe('Flint audio');
    expect(shortTitle('The Capitol', prefixes)).toBe('The Capitol'); // nothing left: keep it
  });
});
