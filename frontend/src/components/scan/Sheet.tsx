import { useEffect, useRef, type PointerEvent, type ReactNode } from 'react';

/** So far down it closes; less, and it comes back. */
const FAR = 70;

/**
 * On a phone: what lies over the camera, from the bottom. It is closed by its button, Escape, or pulling it down, and that
 * never changes the list. From 768 px it is only its children (styles/phone.css). `all`: as high as the screen.
 */
export default function Sheet({ open, all, onClose, children }: { open: boolean; all?: boolean; /** Without it, it stays: something was typed. */ onClose?: () => void; children: ReactNode }) {
  const sheet = useRef<HTMLDivElement>(null);
  const from = useRef<number>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.modal, .item-search:focus-within')) close.current?.(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  function pull(e: PointerEvent) {
    if (from.current !== null) sheet.current!.style.translate = `0 ${Math.max(0, e.clientY - from.current)}px`;
  }
  function letGo(e: PointerEvent) {
    const far = from.current !== null && e.type === 'pointerup' && e.clientY - from.current > FAR;
    from.current = null;
    sheet.current!.style.translate = '';
    if (far) onClose?.();
  }
  return (
    <div ref={sheet} role={open ? 'region' : undefined} aria-label={open ? all ? 'The list' : 'Last item' : undefined} className={`scan-sheet ${open ? 'open' : ''} ${all ? 'all' : ''}`}>
      <div className="sheet-grip" onPointerDown={(e) => { from.current = e.clientY; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={pull} onPointerUp={letGo} onPointerCancel={letGo} />
      {children}
    </div>
  );
}
