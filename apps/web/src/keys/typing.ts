/**
 * Focus is in something that takes text, so a bare letter is a letter, not a binding. A
 * checkbox takes no text: the Issues tab's j / k / x keep working after a click on one.
 */
export const isTyping = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement &&
  (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) &&
  !(t instanceof HTMLInputElement && t.type === 'checkbox');

/** The event's target sits inside `selector`. Window-targeted events (tests) never do. */
export const within = (t: EventTarget | null, selector: string): boolean =>
  t instanceof Element && t.closest(selector) !== null;
