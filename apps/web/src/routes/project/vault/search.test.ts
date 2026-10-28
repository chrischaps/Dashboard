import { describe, expect, it } from 'vitest';
import { snippetParts } from './search';

describe('snippetParts', () => {
  it('splits a snippet at its match marks', () => {
    expect(snippetParts('…the ⟦grass⟧ caps the ⟦faucet⟧.')).toEqual([
      { text: '…the ', hit: false },
      { text: 'grass', hit: true },
      { text: ' caps the ', hit: false },
      { text: 'faucet', hit: true },
      { text: '.', hit: false },
    ]);
  });

  it('keeps text with no marks, or an unclosed one, as it is', () => {
    expect(snippetParts('plain')).toEqual([{ text: 'plain', hit: false }]);
    expect(snippetParts('⟦a⟧ then ⟦b')).toEqual([
      { text: 'a', hit: true },
      { text: ' then ⟦b', hit: false },
    ]);
    expect(snippetParts('')).toEqual([]);
  });
});
