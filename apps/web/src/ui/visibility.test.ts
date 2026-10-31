import { describe, expect, it } from 'vitest';
import { holdWhenHidden, type VisibilityDoc } from './visibility';

/** A page whose visibility the test flips, the way WebView2 does when the window hides. */
function page(start: DocumentVisibilityState) {
  const events = new EventTarget();
  const doc = {
    visibilityState: start,
    documentElement: { dataset: {} as DOMStringMap },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  };
  const become = (state: DocumentVisibilityState) => {
    doc.visibilityState = state;
    events.dispatchEvent(new Event('visibilitychange'));
  };
  return { doc: doc as VisibilityDoc, root: doc.documentElement.dataset, become };
}

describe('holdWhenHidden (#232)', () => {
  it('leaves a visible page alone', () => {
    const { doc, root } = page('visible');
    holdWhenHidden(doc);
    expect(root.visibility).toBeUndefined();
  });

  it('holds a page that starts hidden, as Signal does when it autostarts to the tray', () => {
    const { doc, root } = page('hidden');
    holdWhenHidden(doc);
    expect(root.visibility).toBe('hidden');
  });

  it('sets the attribute when the window hides and clears it when it is shown again', () => {
    const { doc, root, become } = page('visible');
    holdWhenHidden(doc);
    become('hidden');
    expect(root.visibility).toBe('hidden');
    become('visible');
    expect(root.visibility).toBeUndefined();
    become('hidden');
    expect(root.visibility).toBe('hidden');
  });

  it('stops listening and clears the attribute when stopped', () => {
    const { doc, root, become } = page('hidden');
    const stop = holdWhenHidden(doc);
    stop();
    expect(root.visibility).toBeUndefined();
    become('hidden');
    expect(root.visibility).toBeUndefined();
  });
});
