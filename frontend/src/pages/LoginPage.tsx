import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { clearSession, setSession } from '@/lib/session';
import AuthFrame, { Icon } from '@/components/AuthFrame';

export default function LoginPage() {
  const [identifier, setIdentifier] = useState(''); // email or username
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const expired = sp.get('reason') === 'expired';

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
    <AuthFrame title="Every location's stock, in one place." text="Track products across all your branches and locations, record every stock in, out and transfer, and get an alert before anything runs low.">
      <img className="auth-appicon" src="/assets/logo.png" alt="Invex" />
      <h1>Sign in</h1>
      <p className="sub">Welcome back. Let's get your stock under control.</p>
      {(error || expired) && <div id="error-msg" role="alert"><Icon name="alert" /><span>{error || 'Your session ended. Please sign in again.'}</span></div>}
      <form id="login-form" onSubmit={submit}>
        <div className="form-group"><label htmlFor="identifier">Email or username</label>
          <div className="auth-field"><Icon name="user" /><input id="identifier" value={identifier} onChange={e=>setIdentifier(e.target.value)} required autoComplete="username" placeholder="you@example.com or username" /></div>
        </div>
        <div className="form-group"><label htmlFor="password">Password</label>
          <div className="auth-field password-wrapper"><Icon name="lock" />
            <input id="password" type={showPw?'text':'password'} value={password} onChange={e=>setPassword(e.target.value)} required autoComplete="current-password" placeholder="••••••••" />
            <button type="button" className="password-toggle" tabIndex={-1} aria-label={showPw ? 'Hide password' : 'Show password'} onClick={()=>setShowPw(v=>!v)}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M1.5 12S5.5 4.5 12 4.5 22.5 12 22.5 12 18.5 19.5 12 19.5 1.5 12 1.5 12z"/><circle cx="12" cy="12" r="3"/>{showPw && <path d="M3 3l18 18"/>}</svg>
            </button>
          </div>
        </div>
        <button type="submit" className="auth-go" disabled={loading}><span>{loading ? 'Signing in…' : 'Sign in'}</span><Icon name="arrow" /></button>
      </form>
      <p className="footer">Don't have an account? <Link to="/register">Create one</Link></p>
    </AuthFrame>
  );
}
