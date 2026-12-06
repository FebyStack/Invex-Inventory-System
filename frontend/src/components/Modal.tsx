import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * Centered dialog using the app's `.modal` styles. Escape and a click on the backdrop close it.
 * Put a `<form>` or `<div className="modal-body">` as children, then a `<div className="modal-footer">`.
 */
export function Modal({ title, onClose, children, width }: { title: string; onClose: () => void; children: ReactNode; width?: number }) {
  // Close only when the press also started on the backdrop: selecting text in a field and releasing outside the
  // dialog must not throw away what was typed.
  const pressedBackdrop = useRef(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    document.body.classList.add('modal-open');
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.classList.remove('modal-open');
    };
  }, [onClose]);
  // Portal to <body>: `.main-content` is a stacking context (z-index 1), so a modal rendered inside it sits under the
  // fixed sidebar (z-index 100) no matter how high its own z-index is.
  return createPortal(
    <div className="modal" style={{ display: 'flex' }} role="dialog" aria-modal="true" aria-label={title}
      onMouseDown={(e) => { pressedBackdrop.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (pressedBackdrop.current && e.target === e.currentTarget) onClose(); }}>
      <div className="modal-content" style={width ? { maxWidth: width } : undefined}>
        <div className="modal-header"><h2>{title}</h2></div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** Red error line used inside dialogs and pages. Renders nothing when `message` is empty.
 *  With `onRetry` (a failed load), it offers "Try again" so the user has a way forward. */
export function ErrorText({ message, onRetry }: { message?: string; onRetry?: () => void }) {
  if (!message) return null;
  return (
    <div role="alert" style={{ margin: '0 0 12px', color: 'var(--danger)', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <span>{message}</span>
      {onRetry && <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>Try again</button>}
    </div>
  );
}

/**
 * Confirmation dialog for destructive or important actions. `onConfirm` may be async; while it runs the button is
 * busy, and if it throws, its message is shown and the dialog stays open.
 */
export function ConfirmDialog({ title, text, confirmLabel = 'Confirm', danger = false, onConfirm, onClose }: {
  title: string; text: ReactNode; confirmLabel?: string; danger?: boolean;
  onConfirm: () => Promise<unknown> | unknown; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function confirm() {
    setBusy(true); setError('');
    try { await onConfirm(); onClose(); }
    catch (e: any) { setError(e?.message || 'Something went wrong.'); setBusy(false); }
  }
  return (
    <Modal title={title} onClose={onClose} width={420}>
      <div className="modal-body"><ErrorText message={error} /><div>{text}</div></div>
      <div className="modal-footer">
        <button type="button" className="btn btn-ghost" onClick={onClose} autoFocus>Cancel</button>
        <button type="button" className={danger ? 'btn btn-danger' : 'btn btn-primary'} onClick={confirm} disabled={busy}>
          {busy ? 'Working…' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
