import { useEffect, useRef } from 'react';

type Field = HTMLInputElement | HTMLTextAreaElement;

/**
 * Bluetooth and USB scanners type the code like a keyboard, much faster than a person, and end with Enter. That works
 * wherever the focus is: a field gets back what was in it, and the Enter presses no button.
 */
export function useHandScanner(onCode: (raw: string) => void) {
  const tell = useRef(onCode);
  useEffect(() => { tell.current = onCode; });
  useEffect(() => {
    let typed = '';
    let started = 0;
    let last = 0;
    let field: Field | null = null;
    let before = '';
    const onKey = (e: KeyboardEvent) => {
      if (e.timeStamp - last > 100) {
        typed = ''; started = e.timeStamp;
        field = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement ? e.target : null;
        before = field?.value ?? '';
      }
      last = e.timeStamp;
      if (e.key.length === 1) typed += e.ctrlKey && e.key === ']' ? '\x1d' : e.key; // Ctrl+] ends a GS1 field
      if ((e.key !== 'Enter' && e.key !== 'Tab') || typed.length < 6 || (last - started) / typed.length > 50) return;
      e.preventDefault(); e.stopPropagation();
      if (field && field.value !== before) {
        // The browser's own setter: React listens for the change on the element itself.
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, before);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const raw = typed;
      typed = '';
      tell.current(raw);
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []);
}
