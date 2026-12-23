import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type SelectOption = { value: string; label: string; disabled?: boolean };

type Props = {
  id?: string;
  name?: string;
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  ariaLabel?: string;
  style?: React.CSSProperties;
};

export default function Select({ id, name, value, onChange, options, placeholder = 'Select…', disabled, required, className = '', ariaLabel, style }: Props) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const uid = useId();
  const listId = `${uid}-list`;
  const selected = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!rootRef.current?.contains(e.target as Node) && !listRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = triggerRef.current?.getBoundingClientRect();
      if (!r) return;
      const spaceBelow = window.innerHeight - r.bottom - 8;
      const spaceAbove = r.top - 8;
      const maxH = Math.max(160, Math.min(260, spaceBelow > 180 || spaceBelow >= spaceAbove ? spaceBelow : spaceAbove));
      const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
      setMenuStyle({
        position: 'fixed',
        left: r.left,
        width: r.width,
        maxHeight: maxH,
        ...(openUp ? { top: 'auto', bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }),
        zIndex: 1100, // above .modal (1000)
      });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const idx = Math.max(0, options.findIndex((o) => o.value === value));
    setActive(idx);
  }, [open, options, value]);

  useEffect(() => {
    if (!open || active < 0) return;
    const el = listRef.current?.children[active] as HTMLElement | undefined;
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active]);

  function move(dir: 1 | -1) {
    if (!options.length) return;
    let i = active;
    for (let n = 0; n < options.length; n++) {
      i = (i + dir + options.length) % options.length;
      if (!options[i].disabled) { setActive(i); return; }
    }
  }

  function choose(v: string) {
    onChange(v);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (disabled) return;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); setOpen(true); }
      return;
    }
    // Escape closes only this menu, not a surrounding Modal (which listens on document).
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); triggerRef.current?.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(options.findIndex((o) => !o.disabled)); }
    else if (e.key === 'End') { e.preventDefault(); for (let i = options.length - 1; i >= 0; i--) if (!options[i].disabled) { setActive(i); break; } }
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const opt = options[active];
      if (opt && !opt.disabled) choose(opt.value);
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  }

  return (
    <div ref={rootRef} className={`invex-select ${open ? 'open' : ''} ${disabled ? 'disabled' : ''} ${className}`.trim()} style={style}>
      {(name || required) && <input tabIndex={-1} autoComplete="off" style={{ position: 'absolute', opacity: 0, width: 0, height: 0, pointerEvents: 'none' }} name={name} value={value} required={required} onChange={() => {}} />}
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className="invex-select-trigger form-control"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && active >= 0 ? `${uid}-opt-${active}` : undefined}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => !disabled && setOpen((o) => !o)}
        onKeyDown={onKeyDown}
      >
        <span className={`invex-select-value ${selected ? '' : 'placeholder'}`}>{selected?.label ?? placeholder}</span>
        <svg className="invex-select-caret" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>
      {/* Portal to <body>: a transformed or scrolling ancestor (.modal-content) would offset and clip a fixed menu. */}
      {open && createPortal(
        <div ref={listRef} id={listId} className="invex-select-menu" role="listbox" aria-label={ariaLabel} tabIndex={-1} style={menuStyle}>
          {options.map((opt, i) => {
            const isSel = opt.value === value;
            return (
              <div
                key={`${opt.value}-${i}`}
                id={`${uid}-opt-${i}`}
                role="option"
                aria-disabled={opt.disabled || undefined}
                aria-selected={isSel}
                className={`invex-select-option ${isSel ? 'selected' : ''} ${i === active ? 'active' : ''} ${opt.disabled ? 'disabled' : ''}`}
                onMouseEnter={() => !opt.disabled && setActive(i)}
                onMouseDown={(e) => { e.preventDefault(); if (!opt.disabled) choose(opt.value); }}
              >
                <span className="invex-select-option-label">{opt.label}</span>
                {isSel && <svg style={{ flex: '0 0 auto' }} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>}
              </div>
            );
          })}
          {options.length === 0 && <div className="invex-select-empty">No options</div>}
        </div>,
        document.body,
      )}
    </div>
  );
}
