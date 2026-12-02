import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { animate, motion, useDragControls, useMotionValue, useReducedMotion, type PanInfo } from 'motion/react';
import { useMediaQuery } from '@/lib/useMediaQuery';

// Critically damped: dialogs arrive without overshoot. A flicked sheet springs back with a little bounce.
const SPRING = { type: 'spring', bounce: 0, duration: 0.4 } as const;
const SNAP_BACK = { type: 'spring', bounce: 0.15, duration: 0.4 } as const;
// Apple's momentum projection (decelerationRate 0.99): where a flick would come to rest.
const project = (velocity: number) => (velocity / 1000) * 0.99 / (1 - 0.99);

/**
 * Centered dialog using the app's `.modal` styles. Escape and a click on the backdrop close it.
 * On phones it is a bottom sheet: drag the handle or title down (or flick it) to close, same as Cancel.
 * Put a `<form>` or `<div className="modal-body">` as children, then a `<div className="modal-footer">`.
 */
export function Modal({ title, onClose, children, width }: { title: string; onClose: () => void; children: ReactNode; width?: number }) {
  // Close only when the press also started on the backdrop: selecting text in a field and releasing outside the
  // dialog must not throw away what was typed.
  const pressedBackdrop = useRef(false);
  const sheetRef = useRef<HTMLDivElement>(null);
  const sheet = useMediaQuery('(max-width: 640px)');
  const reduceMotion = !!useReducedMotion();
  const slide = sheet && !reduceMotion;
  const dragControls = useDragControls();
  // The sheet starts below the screen and springs up; desktop dialogs scale in instead.
  const y = useMotionValue(slide ? window.innerHeight : 0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  useEffect(() => {
    if (!slide) return;
    const enter = animate(y, 0, SPRING);
    return () => enter.stop();
    // Entrance runs once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function release(_: unknown, info: PanInfo) {
    const height = sheetRef.current?.offsetHeight ?? window.innerHeight;
    if (y.get() + project(info.velocity.y) > Math.min(height * 0.4, 220)) {
      animate(y, height + 24, { ...SPRING, duration: 0.3, velocity: info.velocity.y }).then(onClose);
    } else {
      animate(y, 0, { ...SNAP_BACK, velocity: info.velocity.y });
    }
  }
  const grab = slide ? (e: PointerEvent) => dragControls.start(e) : undefined;

  return (
    <motion.div className="modal" data-motion="" role="dialog" aria-modal="true" aria-label={title}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.2 }}
      onMouseDown={(e) => { pressedBackdrop.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (pressedBackdrop.current && e.target === e.currentTarget) onClose(); }}>
      <motion.div ref={sheetRef} className="modal-content" style={{ ...(width ? { maxWidth: width } : null), y }}
        initial={sheet ? { opacity: reduceMotion ? 0 : 1 } : { opacity: 0, scale: reduceMotion ? 1 : 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={reduceMotion ? { duration: 0.15 } : SPRING}
        drag={slide ? 'y' : false} dragListener={false} dragControls={dragControls}
        dragConstraints={{ top: 0 }} dragElastic={{ top: 0.06, bottom: 1 }} dragMomentum={false} onDragEnd={release}>
        {sheet && <div className="sheet-grabber" onPointerDown={grab} aria-hidden="true" />}
        <div className="modal-header" onPointerDown={grab}><h2>{title}</h2></div>
        {children}
      </motion.div>
    </motion.div>
  );
}

/** Red error line used inside dialogs and pages. Renders nothing when `message` is empty. */
export function ErrorText({ message }: { message?: string }) {
  return message ? <div role="alert" className="error-text" style={{ margin: '0 0 12px', color: 'var(--danger)', fontSize: 14 }}>{message}</div> : null;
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
