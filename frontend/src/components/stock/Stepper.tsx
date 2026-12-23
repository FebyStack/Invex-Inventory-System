/** − [number] +, from `min` to `max`. The value stays text so that it can be emptied while typing. */
export default function Stepper({ id, label, value, min = 1, max = 100000, onChange }: { id: string; label: string; value: string; min?: number; max?: number; onChange: (value: string) => void }) {
  const n = Math.floor(Number(value)) || 0;
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" className="btn" aria-label={`One less, ${label}`} disabled={n <= min} onClick={() => onChange(String(n - 1))}>−</button>
      <input id={id} type="number" inputMode="numeric" className="form-control" aria-label={label} required min={min} max={max} step={1}
        value={value} onChange={(e) => onChange(e.target.value)} onFocus={(e) => e.target.select()} />
      <button type="button" className="btn" aria-label={`One more, ${label}`} disabled={n >= max} onClick={() => onChange(String(n + 1))}>+</button>
    </div>
  );
}
