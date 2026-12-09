import { useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { apiJson } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import { fmtDate } from '@/lib/format';
import { fieldError } from '@/lib/formErrors';
import { toast } from '@/components/Toast';

type Me = { username: string; full_name: string | null; email: string | null; role: string | null; created_at: string | null };

// The old profile.html carried these styles in its own <style> block; no app stylesheet has them.
const card: CSSProperties = { border: '1px solid var(--border)', borderRadius: 10, padding: 24 };
const cardTitle: CSSProperties = { fontSize: 15, fontWeight: 500, marginBottom: 20, paddingBottom: 12, borderBottom: '1px solid var(--border)' };
const infoRow: CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 0', borderBottom: '1px solid var(--border)' };
const infoLabel: CSSProperties = { fontSize: 12, color: 'var(--fg-3)', textTransform: 'uppercase', letterSpacing: '0.03em', fontWeight: 500 };
const infoValue: CSSProperties = { fontSize: 13, color: 'var(--fg-1)', fontWeight: 500 };
const avatar: CSSProperties = {
  width: 64, height: 64, borderRadius: '50%', background: 'var(--surface-elev)', border: '1px solid var(--border)', display: 'flex',
  alignItems: 'center', justifyContent: 'center', fontWeight: 600, color: 'var(--fg-1)', fontSize: 22, marginBottom: 16,
};
const roleBadge: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 500, fontFamily: "'IBM Plex Mono', ui-monospace, monospace",
  textTransform: 'uppercase', padding: '3px 8px', borderRadius: 4,
};
const msgBox: CSSProperties = { marginTop: 12, padding: '10px 14px', borderRadius: 6, fontSize: 13, fontWeight: 500 };
const msgTone = {
  success: { background: 'rgba(74,222,128,0.08)', color: 'var(--success)', border: '1px solid rgba(74,222,128,0.2)' },
  error: { background: 'rgba(248,113,113,0.08)', color: 'var(--danger)', border: '1px solid rgba(248,113,113,0.2)' },
};

const EyeIcon = ({ off }: { off: boolean }) => (
  <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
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
        <input id={id} type={show ? 'text' : 'password'} className="form-control" required placeholder=""
          autoComplete={autoComplete} value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="password-toggle" aria-label={show ? 'Hide password' : 'Show password'} onClick={() => setShow((s) => !s)}>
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
    if (pw.next.length < 12 || !/[a-z]/.test(pw.next) || !/[A-Z]/.test(pw.next) || !/[0-9]/.test(pw.next)) {
      return fieldError('new_password', 'Use 12+ characters with an uppercase letter, a lowercase letter and a number.');
    }
    if (pw.next !== pw.confirm) return fieldError('confirm_password', 'Doesn’t match the new password.');
    setSaving(true);
    try {
      await apiJson('/auth/change-password', { method: 'PUT', body: JSON.stringify({ current_password: pw.current, new_password: pw.next }) });
      setMsg({ tone: 'success', text: 'Password changed successfully.' });
      setPw({ current: '', next: '', confirm: '' });
    } catch (err: any) {
      setMsg({ tone: 'error', text: err.message || 'Failed to change password.' });
      toast(err.message || 'Failed to change password.', 'error');
    } finally {
      setSaving(false);
    }
  }

  const isAdmin = me?.role === 'super_admin' || me?.role === 'sub_admin';
  const info: [string, ReactNode][] = [
    ['Username', me?.username || '-'],
    ['Full Name', me?.full_name || '-'],
    ['Email', me?.email || '-'],
    ['Role', me ? (
      <span style={{ ...roleBadge, ...(isAdmin
        ? { background: 'rgba(248,113,113,0.1)', color: 'var(--danger)' }
        : { background: 'rgba(74,222,128,0.1)', color: 'var(--success)' }) }}>
        {String(me.role || '').replace(/_/g, ' ')}
      </span>
    ) : '-'],
    ['Member Since', fmtDate(me?.created_at)],
  ];

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Account &middot; Settings</span></div>
          <h1>Profile</h1>
          <p>Your account details</p>
        </div>
      </header>
      <section style={{ padding: '0 32px' }}>
        <ErrorText message={error} />
        {/* Two columns that stack on narrow screens (the old page switched at 900px). */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', gap: 24 }}>
          <div style={card}>
            <h2 style={cardTitle}>Account Information</h2>
            <div style={avatar}>
              {me ? (me.full_name || me.username).split(' ').map((n) => n[0]).join('').substring(0, 2).toUpperCase() : '--'}
            </div>
            {info.map(([label, value], i) => (
              <div key={label} style={i === info.length - 1 ? { ...infoRow, borderBottom: 'none' } : infoRow}>
                <span style={infoLabel}>{label}</span><span style={infoValue}>{value}</span>
              </div>
            ))}
          </div>

          <div style={card}>
            <h2 style={cardTitle}>Change Password</h2>
            <form onSubmit={changePassword}>
              <PasswordField id="current_password" label="Current Password" value={pw.current} onChange={set('current')} autoComplete="current-password" />
              <PasswordField id="new_password" label="New Password" value={pw.next} onChange={set('next')} autoComplete="new-password" />
              <PasswordField id="confirm_password" label="Confirm New Password" value={pw.confirm} onChange={set('confirm')} autoComplete="new-password" />
              <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={saving}>{saving ? 'Updating…' : 'Update Password'}</button>
              {msg && <div role={msg.tone === 'error' ? 'alert' : 'status'} style={{ ...msgBox, ...msgTone[msg.tone] }}>{msg.text}</div>}
            </form>
          </div>
        </div>
      </section>
    </>
  );
}
