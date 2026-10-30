import { useHideStore } from './hide';
import './hide.css';

/**
 * The line that says a project was hidden or brought back (#154), with its undo. Mounted once
 * in the Shell, so a change made from the command bar on any page is said too. Escape is the
 * bar's and the forms'; this closes with its own ×.
 */
export function HideToastSlot() {
  const toast = useHideStore((s) => s.toast);
  const dismiss = useHideStore((s) => s.dismiss);
  if (!toast) return null;
  return (
    <div
      key={toast.id}
      className="hide-toast"
      data-tone={toast.tone}
      role={toast.tone === 'attention' ? 'alert' : 'status'}
    >
      <span className="hide-toast-glyph" aria-hidden="true">
        {toast.tone === 'attention' ? '◆' : '◌'}
      </span>
      <span className="hide-toast-text">{toast.text}</span>
      {toast.undo && (
        <button
          type="button"
          className="hide-toast-undo"
          onClick={() => {
            toast.undo!();
            dismiss();
          }}
        >
          undo
        </button>
      )}
      <button type="button" className="hide-toast-close" aria-label="Close" onClick={dismiss}>
        ×
      </button>
    </div>
  );
}
