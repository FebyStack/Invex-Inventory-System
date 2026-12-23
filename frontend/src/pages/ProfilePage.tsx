import { useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { apiJson } from '@/lib/api';
import DeviceList from '@/components/DeviceList';
import { getsPush } from '@/lib/push';
import Notifications from '@/components/Notifications';
import PasswordField from '@/components/PasswordField';
import PinForm from '@/components/PinForm';
import { roleLabel } from '@/lib/format';
import { isWeakPassword, PASSWORD_RULE } from '@/lib/password';
import { can, getToken, getUser, setSession } from '@/lib/session';
import { fieldError } from '@/lib/formErrors';
import { toast } from '@/components/Toast';

// The old profile.html carried these styles in its own <style> block; no app stylesheet has them.
const card: CSSProperties = { border: '1px solid var(--border)', borderRadius: 10, padding: 24 };
const cardTitle: CSSProperties = { fontSize: 15, fontWeight: 500, marginBottom: 20, paddingBottom: 12, borderBottom: '1px solid var(--border)' };
const infoRow: CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, padding: '10px 0', borderBottom: '1px solid var(--border)' };
const infoLabel: CSSProperties = { fontSize: 12, color: 'var(--fg-3)', textTransform: 'uppercase', letterSpacing: '0.03em', fontWeight: 500 };
const infoValue: CSSProperties = { fontSize: 13, color: 'var(--fg-1)', fontWeight: 500, overflowWrap: 'anywhere', textAlign: 'right' };
const avatar: CSSProperties = {
  width: 64, height: 64, borderRadius: '50%', background: 'var(--surface-elev)', border: '1px solid var(--border)', display: 'flex',
  alignItems: 'center', justifyContent: 'center', fontWeight: 600, color: 'var(--fg-1)', fontSize: 22, marginBottom: 16,
};
const msgBox: CSSProperties = { marginTop: 12, padding: '10px 14px', borderRadius: 6, fontSize: 13, fontWeight: 500 };
const msgTone = {
  success: { background: 'rgba(74,222,128,0.08)', color: 'var(--success)', border: '1px solid rgba(74,222,128,0.2)' },
  error: { background: 'rgba(248,113,113,0.08)', color: 'var(--danger)', border: '1px solid rgba(248,113,113,0.2)' },
};

export default function ProfilePage() {
  const me = getUser()!; // the route guard lets nobody in without one
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [hasPin, setHasPin] = useState(me.has_pin);
  const set = (k: keyof typeof pw) => (v: string) => setPw((p) => ({ ...p, [k]: v }));

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    if (isWeakPassword(pw.next)) return fieldError('new_password', PASSWORD_RULE);
    if (pw.next !== pw.confirm) return fieldError('confirm_password', 'Doesn’t match the new password.');
    setSaving(true);
    try {
      await apiJson('/auth/change-password', { method: 'PUT', body: JSON.stringify({ current_password: pw.current, new_password: pw.next }) });
      setMsg({ tone: 'success', text: 'Password changed. Your other devices are signed out.' });
      setPw({ current: '', next: '', confirm: '' });
    } catch (err: any) {
      setMsg({ tone: 'error', text: err.message || 'Could not change the password. Try again.' });
      toast(err.message || 'Could not change the password. Try again.', 'error');
    } finally {
      setSaving(false);
    }
  }

  const info: [string, ReactNode][] = [
    ['Username', me.username],
    ['Full name', me.full_name || '—'],
    ['Email', me.email || '—'],
    ['Role', roleLabel(me.role)],
    ['Site', can('sites.all') ? 'All sites' : me.location_name],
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
      <section className="page-pad">
        {/* Two columns that stack on narrow screens (the old page switched at 900px). */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', gap: 24 }}>
          <div style={card}>
            <h2 style={cardTitle}>Your details</h2>
            <div style={avatar}>
              {(me.full_name || me.username!).split(' ').map((n) => n[0]).join('').substring(0, 2).toUpperCase()}
            </div>
            {info.map(([label, value], i) => (
              <div key={label} style={i === info.length - 1 ? { ...infoRow, borderBottom: 'none' } : infoRow}>
                <span style={infoLabel}>{label}</span><span style={infoValue}>{value}</span>
              </div>
            ))}
          </div>

          <div style={card}>
            <h2 style={cardTitle}>Change password</h2>
            <form onSubmit={changePassword}>
              <PasswordField id="current_password" label="Current password" value={pw.current} onChange={set('current')} autoComplete="current-password" />
              <PasswordField id="new_password" label="New password" value={pw.next} onChange={set('next')} autoComplete="new-password" hint={PASSWORD_RULE} />
              <PasswordField id="confirm_password" label="Repeat new password" value={pw.confirm} onChange={set('confirm')} autoComplete="new-password" />
              <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={saving}>{saving ? 'Saving…' : 'Change password'}</button>
              {msg && <div role={msg.tone === 'error' ? 'alert' : 'status'} style={{ ...msgBox, ...msgTone[msg.tone] }}>{msg.text}</div>}
            </form>
          </div>

          {can('stock.move') && (
            <div style={card}>
              <h2 style={cardTitle}>PIN for shared iPads</h2>
              <p className="field-hint" style={{ marginBottom: 16 }}>
                {hasPin ? 'You have a PIN. A new one replaces it.' : 'You have no PIN yet.'} On a shared iPad you tap your name and enter it, so that records are in your name.
              </p>
              <PinForm path="/auth/pin" onSaved={() => { setSession(getToken(), { ...me, has_pin: true }); setHasPin(true); toast('PIN saved'); }} />
            </div>
          )}

          {getsPush() && <div style={card}><h2 style={cardTitle}>Notifications</h2><Notifications /></div>}

          <div style={card}>
            <h2 style={cardTitle}>Signed-in devices</h2>
            <DeviceList key={msg?.tone} path="/auth/sessions" />{/* changing the password signs the others out */}
          </div>
        </div>
      </section>
    </>
  );
}
