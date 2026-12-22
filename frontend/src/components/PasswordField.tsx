import { useState } from 'react';

const EyeIcon = ({ off }: { off: boolean }) => (
  <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    {off
      ? <><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" /><line x1="1" y1="1" x2="23" y2="23" /></>
      : <><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></>}
  </svg>
);

/** Password input with a show/hide button. `digits`: for a PIN of that many. */
export default function PasswordField({ id, label, value, onChange, autoComplete, hint, required = true, digits }: {
  id: string; label: string; value: string; onChange: (v: string) => void; autoComplete: string; hint?: string; required?: boolean; digits?: number;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="form-group">
      <label htmlFor={id}>{label}</label>
      <div className="password-wrapper">
        <input id={id} type={show ? 'text' : 'password'} className="form-control" required={required} aria-describedby={hint && `${id}-hint`}
          {...(digits && { inputMode: 'numeric', maxLength: digits, pattern: `\\d{${digits}}`, title: `${digits} digits` })}
          autoComplete={autoComplete} value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="password-toggle" aria-label={`${show ? 'Hide' : 'Show'} ${digits ? 'PIN' : 'password'}`} onClick={() => setShow((s) => !s)}>
          <EyeIcon off={show} />
        </button>
      </div>
      {hint && <p id={`${id}-hint`} className="field-hint">{hint}</p>}
    </div>
  );
}
