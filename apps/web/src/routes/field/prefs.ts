import type { Pin } from './layout';

// Where the user dropped panes, and whether they last looked at the Field or the list. Both
// live in this browser only. Storage can be missing or throw (private windows, blocked site
// data), so every read and write falls back quietly and the Field still renders.

const PINS = 'signal.field.pins.v1';
const VIEW = 'signal.field.view.v1';

export type FieldView = 'field' | 'list';

export function loadPins(): Record<string, Pin> {
  try {
    const raw = localStorage.getItem(PINS);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object') return {};
    const pins: Record<string, Pin> = {};
    for (const [id, p] of Object.entries(parsed as Record<string, Partial<Pin>>)) {
      if (typeof p?.u === 'number' && typeof p.v === 'number' && typeof p.at === 'number')
        pins[id] = { u: p.u, v: p.v, at: p.at };
    }
    return pins;
  } catch {
    return {};
  }
}

export function savePins(pins: Record<string, Pin>): void {
  try {
    localStorage.setItem(PINS, JSON.stringify(pins));
  } catch {
    // Not saved: the drop still holds until the page reloads.
  }
}

export function loadView(): FieldView {
  try {
    return localStorage.getItem(VIEW) === 'list' ? 'list' : 'field';
  } catch {
    return 'field';
  }
}

export function saveView(view: FieldView): void {
  try {
    localStorage.setItem(VIEW, view);
  } catch {
    // Not saved: the next visit opens on the Field.
  }
}
