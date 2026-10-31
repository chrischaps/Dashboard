// #232: Signal lives in the tray and is mostly unseen, yet its live traces, run pulses and
// breathing panes are infinite CSS animations that kept the GPU busy all day. This one switch
// mirrors the page's visibility onto the root as `data-visibility='hidden'`, and a rule in
// index.css pauses every animation under it. Paused, not removed, so each dot picks up where it
// stopped when the window comes back, with no jump and no reload.

/** The slice of `document` the switch reads and writes, so a test can hand it a fake. */
export interface VisibilityDoc extends Pick<
  EventTarget,
  'addEventListener' | 'removeEventListener'
> {
  readonly visibilityState: DocumentVisibilityState;
  readonly documentElement: { readonly dataset: DOMStringMap };
}

/** Holds the page still while it can't be seen. Returns the stop, which clears the attribute. */
export function holdWhenHidden(doc: VisibilityDoc = document): () => void {
  const root = doc.documentElement.dataset;
  const sync = () => {
    if (doc.visibilityState === 'hidden') root.visibility = 'hidden';
    else delete root.visibility;
  };
  sync();
  doc.addEventListener('visibilitychange', sync);
  return () => {
    doc.removeEventListener('visibilitychange', sync);
    delete root.visibility;
  };
}
