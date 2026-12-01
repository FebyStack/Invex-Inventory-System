import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { clearSession, setSession } from '@/lib/session';
import { useRegistrationOpen } from '@/lib/registration';
import '@/styles/login.css';

export default function LoginPage() {
  const [identifier, setIdentifier] = useState(''); // email or username
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const expired = sp.get('reason') === 'expired';
  const registrationOpen = useRegistrationOpen();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(''); setLoading(true); clearSession();
    try {
      const isEmail = identifier.includes('@');
      const body = isEmail ? { email: identifier.trim(), password } : { username: identifier.trim(), password };
      const data = await apiJson<any>('/auth/login', { method: 'POST', body: JSON.stringify(body) });
      setSession(data.token, data.user, data.refresh_token);
      navigate('/dashboard', { replace: true });
    } catch (err: any) { setError(err.message || 'Sign-in failed. Please try again.'); }
    finally { setLoading(false); }
  }

  return (
    <div className="auth-page">
      <div className="bg-grid" aria-hidden="true" />
      <div className="bg-orbs" aria-hidden="true"><span className="orb orb-1" /><span className="orb orb-2" /><span className="orb orb-3" /></div>
      <div className="login-card">
        <div className="brand"><img src="/assets/logo.png" alt="Invex Logo" className="brand-logo" /><span>Invex</span></div>
        <h1>Sign in</h1>
        <p className="sub">Welcome back. Let's get your stock under control.</p>
        {(error || expired) && <div id="error-msg" style={{display:'block'}}>{error || 'Your session ended. Please sign in again.'}</div>}
        <form id="login-form" onSubmit={submit}>
          <div className="form-group"><label htmlFor="identifier">Email or username</label><input id="identifier" value={identifier} onChange={e=>setIdentifier(e.target.value)} required autoComplete="username" placeholder="you@example.com or username" /></div>
          <div className="form-group"><label htmlFor="password">Password</label>
            <div className="password-wrapper">
              <input id="password" type={showPw?'text':'password'} value={password} onChange={e=>setPassword(e.target.value)} required autoComplete="current-password" placeholder="••••••••" className="form-control" />
              <button type="button" className="password-toggle" tabIndex={-1} onClick={()=>setShowPw(v=>!v)}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
              </button>
            </div>
          </div>
          <button type="submit" className="btn btn-primary" disabled={loading}><span>{loading ? 'Signing in…' : 'Sign in'}</span></button>
        </form>
        {registrationOpen === true && <div className="footer">Don't have an account? <Link to="/register">Create one</Link></div>}
        {registrationOpen === false && <div className="footer">Need an account? Ask a super admin to add you.</div>}
      </div>
    </div>
  );
}
