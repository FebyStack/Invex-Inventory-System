import { useRef, type KeyboardEvent } from 'react';
import { colorName } from '@/lib/colorNames';

const CheckIcon = ({ on }: { on: string }) => (
  <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={checkColor(on)} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

/** Dark check on light swatches (Silver, Green…), white on the rest. */
function checkColor(hex: string) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55 ? '#111318' : '#FFFFFF';
}

/**
 * Palette swatches plus a color-wheel swatch that opens the system color picker for any other color.
 * Radio semantics: Tab enters at the chosen color, arrow keys move through the palette.
 */
export default function ColorPicker({ id, label, colors, value, onChange }: {
  id: string; label: string; colors: string[]; value: string; onChange: (hex: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const index = colors.findIndex((c) => c.toUpperCase() === value.toUpperCase());
  const custom = index < 0;

  function onKeyDown(e: KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step || !(e.target as HTMLElement).classList.contains('swatch')) return;
    e.preventDefault();
    const next = ((custom ? (step > 0 ? -1 : 0) : index) + step + colors.length) % colors.length;
    onChange(colors[next]);
    (ref.current?.children[next] as HTMLElement | undefined)?.focus();
  }

  return (
    <>
      <label id={`${id}-label`}>
        {label} <span className="color-picker-name">· {custom ? `Custom ${value.toUpperCase()}` : colorName(value)}</span>
      </label>
      <div ref={ref} className="color-picker" role="radiogroup" aria-labelledby={`${id}-label`} onKeyDown={onKeyDown}>
        {colors.map((c, i) => {
          const on = i === index;
          return (
            <button key={c} type="button" role="radio" aria-checked={on} aria-label={colorName(c)} title={colorName(c)}
              tabIndex={on || (custom && i === 0) ? 0 : -1} className={`swatch${on ? ' selected' : ''}`} style={{ background: c }} onClick={() => onChange(c)}>
              {on && <CheckIcon on={c} />}
            </button>
          );
        })}
        <span className={`swatch swatch-custom${custom ? ' selected' : ''}`} style={custom ? { background: value } : undefined} title="Pick any color">
          {custom && <CheckIcon on={value} />}
          {/* The native input fills the swatch: click, Enter or Space opens the OS color wheel; dragging there updates live. */}
          <input type="color" aria-label={custom ? `Custom color ${value.toUpperCase()}` : 'Pick a custom color'}
            value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#7c7cff'} onChange={(e) => onChange(e.target.value.toUpperCase())} />
        </span>
      </div>
    </>
  );
}
