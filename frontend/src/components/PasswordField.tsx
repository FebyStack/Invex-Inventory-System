import { useState } from 'react';

type Props = {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  autoComplete?: string;
  required?: boolean;
  minLength?: number;
  className?: string;
};

export default function PasswordField({ id, label, value, onChange, placeholder='Password', autoComplete='current-password', required, minLength, className='' }: Props) {
  const [show, setShow] = useState(false);
  return (
    <div className={`auth-field${value ? ' has-value' : ''} ${className}`.trim()}>
      <div className="auth-field-row">
        <input id={id} type={show ? 'text' : 'password'} className="auth-field-input auth-input" value={value} onChange={(e)=>onChange(e.target.value)} required={required} minLength={minLength} autoComplete={autoComplete} placeholder={placeholder} />
        <label htmlFor={id} className="auth-field-label">{label}</label>
        <button type="button" className="auth-eye-btn" data-show={show} onClick={()=>setShow(v=>!v)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show}>
          <span className="auth-eye-icon" aria-hidden="true">
            <svg aria-hidden="true" className="eye-open" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            <svg aria-hidden="true" className="eye-off" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
          </span>
        </button>
      </div>
    </div>
  );
}
