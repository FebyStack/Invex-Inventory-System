import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { useRegistrationOpen } from '@/lib/registration';
import '@/styles/register.css';

export default function RegisterPage() {
  const [f, setF] = useState({ full_name:'', email:'', username:'', password:'', confirm_password:'' });
  const [error, setError] = useState(''); const [success, setSuccess] = useState(''); const [loading, setLoading] = useState(false);
  const nav = useNavigate();
  const set = (k:string) => (e:any) => setF(s=>({...s,[k]:e.target.value}));
  const registrationOpen = useRegistrationOpen();

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(''); setSuccess('');
    if (f.password !== f.confirm_password) { setError('Passwords do not match.'); return; }
    setLoading(true);
    try {
      const data = await apiJson<any>('/auth/register', { method:'POST', body: JSON.stringify({ full_name:f.full_name, email:f.email, username:f.username, password:f.password }) });
      if (data.success) { setSuccess('Account created. Redirecting…'); setTimeout(()=>nav('/login'), 1600); }
    } catch (err:any) { setError(err.message || 'Registration failed.'); }
    finally { setLoading(false); }
  }

  return (
    <div className="auth-page">
      <div className="bg-grid" /><div className="bg-orbs"><div className="orb orb-1"/><div className="orb orb-2"/><div className="orb orb-3"/></div>
      <div className="card">
        <div className="brand"><img src="/assets/logo.png" alt="Invex Logo" className="brand-logo"/><span>Invex</span></div>
        <h1>Create account</h1><p className="sub">Join the Invex Inventory System</p>
        {registrationOpen === false ? (
          <div className="alert" role="status" style={{display:'block'}}>Accounts are created by a super admin. Ask one to add you, then sign in with the email they used.</div>
        ) : <>
        {error && <div className="alert" style={{display:'block'}}>{error}</div>}
        {success && <div className="alert" style={{display:'block'}}>{success}</div>}
        <form onSubmit={submit}>
          <div className="form-group"><label>Full name</label><input value={f.full_name} onChange={set('full_name')} required placeholder="Jane Doe"/></div>
          <div className="form-group"><label>Email</label><input type="email" value={f.email} onChange={set('email')} required placeholder="jane@acme.co"/></div>
          <div className="form-group"><label>Username</label><input value={f.username} onChange={set('username')} required placeholder="janedoe"/></div>
          <div className="form-row">
            <div className="form-group"><label>Password</label><input type="password" className="form-control" value={f.password} onChange={set('password')} required minLength={6} placeholder="••••••••"/></div>
            <div className="form-group"><label>Confirm</label><input type="password" className="form-control" value={f.confirm_password} onChange={set('confirm_password')} required minLength={6} placeholder="••••••••"/></div>
          </div>
          <button type="submit" className="btn btn-primary" disabled={loading}><span>{loading ? 'Creating…' : 'Create account'}</span></button>
        </form>
        </>}
        <div className="footer">Already have an account? <Link to="/login">Sign in</Link></div>
      </div>
    </div>
  );
}
