import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import AuthFrame, { Icon } from '@/components/AuthFrame';
import '@/styles/register.css';

export default function RegisterPage() {
  const [f, setF] = useState({ full_name:'', email:'', username:'', password:'', confirm_password:'' });
  const [error, setError] = useState(''); const [success, setSuccess] = useState(''); const [loading, setLoading] = useState(false);
  const nav = useNavigate();
  const set = (k:string) => (e:any) => setF(s=>({...s,[k]:e.target.value}));

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(''); setSuccess('');
    if (f.password !== f.confirm_password) { setError('Passwords do not match.'); return; }
    setLoading(true);
    try {
      const data = await apiJson<any>('/auth/register', { method:'POST', body: JSON.stringify({ full_name:f.full_name, email:f.email, username:f.username, password:f.password }) });
      if (data.success) { setSuccess('Account created. A super admin must assign you a location before you can use the inventory. Redirecting to sign in…'); setTimeout(()=>nav('/login'), 3500); }
    } catch (err:any) { setError(err.message || 'Registration failed.'); }
    finally { setLoading(false); }
  }

  return (
    <AuthFrame title="Join your team's inventory." text="After you sign up, a super admin assigns your location. Then the inventory opens for you.">
      <img className="auth-appicon" src="/assets/logo.png" alt="Invex" />
      <h1>Create account</h1>
      <p className="sub">Join the Invex Inventory System</p>
      {error && <div className="alert" role="alert"><Icon name="alert" /><span>{error}</span></div>}
      {success && <div className="alert alert-success" role="status"><Icon name="check" /><span>{success}</span></div>}
      <form onSubmit={submit}>
        <div className="form-group"><label htmlFor="r-name">Full name</label><div className="auth-field"><Icon name="user" /><input id="r-name" value={f.full_name} onChange={set('full_name')} required autoComplete="name" placeholder="Jane Doe"/></div></div>
        <div className="form-group"><label htmlFor="r-email">Email</label><div className="auth-field"><Icon name="mail" /><input id="r-email" type="email" value={f.email} onChange={set('email')} required autoComplete="email" placeholder="jane@acme.co"/></div></div>
        <div className="form-group"><label htmlFor="r-user">Username</label><div className="auth-field"><Icon name="at" /><input id="r-user" value={f.username} onChange={set('username')} required autoComplete="username" placeholder="janedoe"/></div></div>
        <div className="form-row">
          <div className="form-group"><label htmlFor="r-pass">Password</label><div className="auth-field"><Icon name="lock" /><input id="r-pass" type="password" value={f.password} onChange={set('password')} required minLength={6} autoComplete="new-password" placeholder="••••••••"/></div></div>
          <div className="form-group"><label htmlFor="r-confirm">Confirm</label><div className="auth-field"><Icon name="lock" /><input id="r-confirm" type="password" value={f.confirm_password} onChange={set('confirm_password')} required minLength={6} autoComplete="new-password" placeholder="••••••••"/></div></div>
        </div>
        <button type="submit" className="auth-go" disabled={loading}><span>{loading ? 'Creating…' : 'Create account'}</span><Icon name="arrow" /></button>
      </form>
      <p className="footer">Already have an account? <Link to="/login">Sign in</Link></p>
    </AuthFrame>
  );
}
