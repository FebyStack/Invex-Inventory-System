import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { toast } from '@/components/Toast';
import { isInView } from '@/lib/inView';

/**
 * Centered dialog using the app's `.modal` styles. Escape and a click on the backdrop close it, after asking
 * "Discard your changes?" once something inside was edited.
 * Put a `<form>` or `<div className="modal-body">` as children, then a `<div className="modal-footer">`.
 */
/** `scope`: the page's CSS scope class (e.g. "categories-page"). The dialog is portaled out of the page, so rules like
 * `.categories-page .color-picker` only reach it when the dialog carries that class too. */
export function Modal({ title, onClose, children, width, scope }: { title: string; onClose: () => void; children: ReactNode; width?: number; scope?: string }) {
  // Close only when the press also started on the backdrop: selecting text in a field and releasing outside the
  // dialog must not throw away what was typed.
  const pressedBackdrop = useRef(false);
  // Once anything is typed or ticked, Escape and the backdrop ask before discarding it. Cancel and Save still close.
  const dirty = useRef(false);
  const [asking, setAsking] = useState(false);
  const askingRef = useRef(false);
  askingRef.current = asking;
  useEffect(() => { dirty.current = false; }, [title]); // another title is another step: nothing is typed in it yet
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // What had focus when the dialog opened (read on the first render: autoFocus inside it moves focus before effects run).
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const root = useRef<HTMLDivElement>(null);
  const requestClose = () => { if (dirty.current) setAsking(true); else onCloseRef.current(); };
  useEffect(() => {
    const dialog = root.current;
    if (!dialog?.contains(document.activeElement)) dialog?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') return stayInside(dialog, e);
      if (e.key !== 'Escape') return;
      if (askingRef.current) setAsking(false); // Escape on the question means "keep editing"
      else requestClose();
    };
    document.addEventListener('keydown', onKey);
    document.body.classList.add('modal-open');
    return () => {
      // Back to the button that opened it. Checked a moment later: React's development mode runs this cleanup once
      // while the dialog stays. The page did not move meanwhile, unless to a message somebody has to read: it stays there.
      // Not behind another dialog that opened since.
      queueMicrotask(() => {
        const top = [...document.querySelectorAll('.modal')].at(-1);
        if (!dialog?.isConnected && opener?.isConnected && (!top || top.contains(opener))) opener.focus({ preventScroll: true });
      });
      document.removeEventListener('keydown', onKey);
      document.body.classList.remove('modal-open');
    };
    // requestClose reads refs only, so the listener never needs replacing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Portal to <body>: `.main-content` is a stacking context (z-index 1), so a modal rendered inside it sits under the
  // fixed sidebar (z-index 100) no matter how high its own z-index is.
  return createPortal(
    <div ref={root} tabIndex={-1} className={scope ? `modal ${scope}` : 'modal'} style={{ display: 'flex' }} role="dialog" aria-modal="true" aria-label={title}
      onMouseDown={(e) => { pressedBackdrop.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (pressedBackdrop.current && e.target === e.currentTarget) requestClose(); }}>
      <div className="modal-content" style={width ? { maxWidth: width } : undefined}
        onChangeCapture={() => { dirty.current = true; }}>
        <div className="modal-header"><h2>{title}</h2></div>
        {asking && <DiscardBar onKeep={() => setAsking(false)} onDiscard={() => onCloseRef.current()} />}
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** Tab goes round inside the dialog on top, never to the page behind it. */
function stayInside(dialog: HTMLElement | null, e: KeyboardEvent) {
  if (!dialog || [...document.querySelectorAll('.modal')].at(-1) !== dialog) return;
  const stops = [...dialog.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex="0"]')].filter((el) => !el.matches(':disabled') && el.offsetParent);
  const [first, last] = e.shiftKey ? [stops.at(-1), stops[0]] : [stops[0], stops.at(-1)];
  const now = document.activeElement;
  if (now !== last && now !== dialog && dialog.contains(now)) return;
  e.preventDefault();
  first?.focus();
}

/** "Discard your changes?" asked inside a dialog before unsaved input is thrown away. */
export function DiscardBar({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  return (
    <div className="discard-bar" role="alertdialog" aria-label="Discard changes?">
      <span>Discard your changes?</span>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onKeep} autoFocus>Keep editing</button>
        <button type="button" className="btn btn-danger btn-sm" onClick={onDiscard}>Discard</button>
      </div>
    </div>
  );
}

/** Red error line used inside dialogs and pages. Renders nothing when `message` is empty.
 *  With `onRetry` (a failed load), it offers "Try again" so the user has a way forward. */
export function ErrorText({ message, onRetry }: { message?: string; onRetry?: () => void }) {
  const line = useRef<HTMLDivElement>(null);
  // Said once, where it stands: a pop-up would cover it, or the Save button. Only a page that was scrolled away gets one.
  useLayoutEffect(() => {
    if (!message) return;
    if (line.current!.closest('form, .modal')) line.current!.scrollIntoView({ block: 'nearest' });
    else if (!isInView(line.current!.getBoundingClientRect(), innerHeight)) toast(message, 'error');
  }, [message]);
  if (!message) return null;
  return (
    <div ref={line} role="alert" style={{ margin: '0 0 12px', scrollMargin: '80px 0 100px' /* clear of the bars at the top and the bottom */, color: 'var(--danger)', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <span>{message}</span>
      {onRetry && <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>Try again</button>}
    </div>
  );
}

/**
 * Confirmation dialog for destructive or important actions. `onConfirm` may be async; while it runs the button is
 * busy, and if it throws, its message is shown and the dialog stays open.
 */
export function ConfirmDialog({ title, text, confirmLabel = 'Confirm', closeLabel = 'Cancel', danger = false, onConfirm, onClose }: {
  title: string; text: ReactNode; confirmLabel?: string; closeLabel?: string; danger?: boolean;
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
        <button type="button" className="btn btn-ghost" onClick={onClose} autoFocus>{closeLabel}</button>
        <button type="button" className={danger ? 'btn btn-danger' : 'btn btn-primary'} onClick={confirm} disabled={busy}>
          {busy ? 'Working…' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
