import { useEffect, useState, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { pageOf } from "@/lib/afterSignIn";
import { apiJson } from "@/lib/api";
import { needsHomeScreen } from "@/lib/homeScreen";
import { signedIn, useSync } from "@/lib/offline/sync";
import { getUser } from "@/lib/session";
import ParticleWave from "@/components/ParticleWave";
import { toast } from "@/components/Toast";

export default function LoginPage() {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const navigate = useNavigate();
  const next = pageOf(useLocation().state?.asked);
  const { notice } = useSync();
  const [updating, setUpdating] = useState(false);
  const askUpdating = () => apiJson("/health").then(() => setUpdating(false), (err) => setUpdating(err.code === "UPDATING"));
  useEffect(() => { askUpdating(); }, []);
  // After too many wrong tries the server says when to come back.
  const [retryAt, setRetryAt] = useState(0);
  const [now, setNow] = useState(Date.now);
  const minutes = Math.ceil((retryAt - now) / 60_000);
  const blocked = minutes > 0;
  useEffect(() => {
    if (!blocked) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [blocked]);
  const msg = blocked
    ? `Too many tries. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`
    : error;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const isEmail = identifier.includes("@");
      const body = isEmail
        ? { email: identifier.trim(), password }
        : { username: identifier.trim(), password };
      const data = await apiJson<any>("/auth/login", {
        method: "POST",
        body: JSON.stringify(body),
      });
      await signedIn(data.token, data.user);
      navigate(next, { replace: true });
    } catch (err: any) {
      if (err.code === "TOO_MANY_TRIES") {
        setNow(Date.now());
        setRetryAt(Date.now() + err.data.retry_after * 1000);
        return;
      }
      if (!(err.status < 500)) askUpdating();
      setError(err.message || "Sign-in failed. Please try again.");
      toast(err.message || "Sign-in failed. Please try again.", "error");
    } finally {
      setLoading(false);
    }
  }

  if (getUser()) return <Navigate to={next} replace />;
  return (
    <div className="auth-page min-h-screen w-full flex items-center justify-center px-4 py-6 relative overflow-hidden bg-[var(--bg)] text-[var(--fg-1)] font-sans">
      <ParticleWave />
      <div className="relative z-[1] w-full max-w-[360px]">
        <div className="flex items-center gap-2.5 mb-2">
          <img
            draggable={false}
            src="/icons/icon-192.png"
            alt="Invex Logo"
            className="w-8 h-8 object-contain rounded-md shrink-0"
          />
          <span className="text-[17px] font-semibold tracking-[-0.03em] text-[var(--fg-1)]">
            Invex
          </span>
        </div>

        <h1 className="text-[26px] font-normal tracking-[-0.035em] text-[var(--fg-1)] mb-1.5">
          Sign in
        </h1>
        <p className="text-[13px] text-[var(--fg-3)] mb-4">
          Welcome back. Let's get your stock under control.
        </p>

        {notice && <p role="status" className="login-notice">{notice}</p>}
        {updating && <p role="status" className="login-notice">Invex is being updated, and an admin has to finish it. Until then you may not be able to sign in, or something may not work.</p>}
        {needsHomeScreen() && <p className="login-notice">This is the browser. Is Invex on your Home Screen? Then open it from there. If not: press Share, then "Add to Home Screen", and sign in there.</p>}
        <form onSubmit={submit}>
          <div className={`auth-field${identifier ? " has-value" : ""}`}>
            <input
              id="identifier"
              className="auth-field-input auth-input"
              value={identifier}
              onChange={(e) => {
                setIdentifier(e.target.value);
                setRetryAt(0); // the wait is for one account; a colleague can still sign in
              }}
              required
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="Email or username"
            />
            <label htmlFor="identifier" className="auth-field-label">
              Email or username
            </label>
          </div>

          <div className={`auth-field${password ? " has-value" : ""}`}>
            <div className="auth-field-row">
              <input
                id="password"
                type={showPw ? "text" : "password"}
                className="auth-field-input auth-input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="current-password"
                placeholder="Password"
              />
              <label htmlFor="password" className="auth-field-label">
                Password
              </label>
              <button
                type="button"
                className="auth-eye-btn"
                data-show={showPw}
                onClick={() => setShowPw((v) => !v)}
                aria-label={showPw ? "Hide password" : "Show password"}
                aria-pressed={showPw}
              >
                <span className="auth-eye-icon" aria-hidden="true">
                  <svg aria-hidden="true"
                    className="eye-open"
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                  <svg aria-hidden="true"
                    className="eye-off"
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                    <line x1="1" y1="1" x2="23" y2="23" />
                  </svg>
                </span>
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading || blocked}
            className="w-full h-11 rounded-md bg-[var(--fg-1)] text-[var(--bg)] text-sm font-semibold inline-flex items-center justify-center transition-opacity hover:opacity-90 disabled:opacity-55 disabled:cursor-not-allowed"
          >
            {loading ? "Signing in…" : "Sign in"}
          </button>
        </form>

        <div
          className={`min-h-5 mt-2.5 text-xs leading-relaxed text-[var(--danger)] ${msg ? "visible" : "invisible"}`}
          aria-live="polite"
        >
          {msg || "placeholder"}
        </div>
      </div>
    </div>
  );
}
