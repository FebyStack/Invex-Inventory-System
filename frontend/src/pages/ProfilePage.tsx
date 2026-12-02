import { useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { apiJson } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';

type Me = { username: string; full_name: string | null; email: string | null; role: string | null; created_at: string | null };

// Cards use the shared .card / .kv-row looks; these few bits have no shared class.
const cardTitle: CSSProperties = { fontSize: 19, fontWeight: 600, letterSpacing: '-0.02em', marginBottom: 16 };
const avatar: CSSProperties = {
  width: 64, height: 64, borderRadius: '50%', background: 'var(--fill-strong)', display: 'flex',
  alignItems: 'center', justifyContent: 'center', fontWeight: 600, color: 'var(--fg-1)', fontSize: 24, letterSpacing: '0.01em', marginBottom: 8,
};
const msgBox: CSSProperties = { marginTop: 12, padding: '10px 14px', borderRadius: 'var(--radius)', fontSize: 14, fontWeight: 500 };
const msgTone = {
  success: { background: 'var(--success-soft)', color: 'var(--success)' },
  error: { background: 'var(--danger-soft)', color: 'var(--danger)' },
};

const EyeIcon = ({ off }: { off: boolean }) => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    {off
      ? <><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" /><line x1="1" y1="1" x2="23" y2="23" /></>
      : <><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></>}
  </svg>
);

function PasswordField({ id, label, value, onChange, autoComplete }: {
  id: string; label: string; value: string; onChange: (v: string) => void; autoComplete: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="form-group">
      <label htmlFor={id}>{label}</label>
      <div className="password-wrapper">
        <input id={id} type={show ? 'text' : 'password'} className="form-control" required placeholder="••••••"
          autoComplete={autoComplete} value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="password-toggle" tabIndex={-1} aria-label={show ? 'Hide password' : 'Show password'} onClick={() => setShow((s) => !s)}>
          <EyeIcon off={show} />
        </button>
      </div>
    </div>
  );
}

export default function ProfilePage() {
  const { data: me, error } = useLoad(() => apiJson<any>('/auth/me').then((r) => r.user as Me), []);
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof pw) => (v: string) => setPw((p) => ({ ...p, [k]: v }));

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    if (pw.next !== pw.confirm) return setMsg({ tone: 'error', text: 'New passwords do not match.' });
    if (pw.next.length < 12 || !/[a-z]/.test(pw.next) || !/[A-Z]/.test(pw.next) || !/[0-9]/.test(pw.next)) {
      return setMsg({ tone: 'error', text: 'Password must be at least 12 characters and include uppercase, lowercase, and a number.' });
    }
    setSaving(true);
    try {
      await apiJson('/auth/change-password', { method: 'PUT', body: JSON.stringify({ current_password: pw.current, new_password: pw.next }) });
      setMsg({ tone: 'success', text: '✓ Password changed successfully.' });
      setPw({ current: '', next: '', confirm: '' });
    } catch (err: any) {
      setMsg({ tone: 'error', text: err.message || 'Failed to change password.' });
    } finally {
      setSaving(false);
    }
  }

  const isAdmin = me?.role === 'super_admin' || me?.role === 'sub_admin';
  const info: [string, ReactNode][] = [
    ['Username', me?.username || '-'],
    ['Full name', me?.full_name || '-'],
    ['Email', me?.email || '-'],
    ['Role', me ? (
      <span className="status-badge" style={{ textTransform: 'capitalize', ...(isAdmin
        ? { background: 'var(--danger-soft)', color: 'var(--danger)' }
        : { background: 'var(--success-soft)', color: 'var(--success)' }) }}>
        {String(me.role || '').replace(/_/g, ' ')}
      </span>
    ) : '-'],
    ['Member since', me?.created_at ? new Date(me.created_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '-'],
  ];

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <h1>Profile</h1>
          <p>Your account details</p>
        </div>
      </header>
      <section>
        <ErrorText message={error} />
        {/* Two columns that stack on narrow screens (the old page switched at 900px). */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', gap: 20, alignItems: 'start' }}>
          <div className="card">
            <h2 style={cardTitle}>Account information</h2>
            <div style={avatar}>
              {me ? (me.full_name || me.username).split(' ').map((n) => n[0]).join('').substring(0, 2).toUpperCase() : '--'}
            </div>
            {info.map(([label, value]) => (
              <div key={label} className="kv-row" style={{ alignItems: 'center', minHeight: 44 }}>
                <span className="k">{label}</span><span className="v" style={{ minWidth: 0, textAlign: 'right', overflowWrap: 'anywhere' }}>{value}</span>
              </div>
            ))}
          </div>

          <div className="card">
            <h2 style={cardTitle}>Change password</h2>
            <form onSubmit={changePassword}>
              <PasswordField id="current_password" label="Current password" value={pw.current} onChange={set('current')} autoComplete="current-password" />
              <PasswordField id="new_password" label="New password" value={pw.next} onChange={set('next')} autoComplete="new-password" />
              <PasswordField id="confirm_password" label="Confirm new password" value={pw.confirm} onChange={set('confirm')} autoComplete="new-password" />
              <button type="submit" className="btn btn-primary btn-lg" style={{ width: '100%', marginTop: 4 }} disabled={saving}>{saving ? 'Updating…' : 'Update password'}</button>
              {msg && <div role={msg.tone === 'error' ? 'alert' : 'status'} style={{ ...msgBox, ...msgTone[msg.tone] }}>{msg.text}</div>}
            </form>
          </div>
        </div>
      </section>
    </>
  );
}
