import { useState, type FormEvent } from "react";
import { useNavigate, useSearchParams, Link } from "react-router-dom";
import { apiJson } from "@/lib/api";
import { clearSession, setSession } from "@/lib/session";
import ParticleWave from "@/components/ParticleWave";
import { toast } from "@/components/Toast";

export default function LoginPage() {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const expired = sp.get("reason") === "expired";
  const msg =
    error || (expired ? "Your session ended. Please sign in again." : "");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    clearSession();
    try {
      const isEmail = identifier.includes("@");
      const body = isEmail
        ? { email: identifier.trim(), password }
        : { username: identifier.trim(), password };
      const data = await apiJson<any>("/auth/login", {
        method: "POST",
        body: JSON.stringify(body),
      });
      setSession(data.token, data.user, data.refresh_token);
      navigate("/dashboard", { replace: true });
    } catch (err: any) {
      setError(err.message || "Sign-in failed. Please try again.");
      toast(err.message || "Sign-in failed. Please try again.", "error");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-page min-h-screen w-full flex items-center justify-center px-4 py-6 relative overflow-hidden bg-[var(--bg)] text-[var(--fg-1)] font-sans">
      <ParticleWave />
      <div className="relative z-[1] w-full max-w-[360px]">
        <div className="flex items-center gap-2.5 mb-2">
          <img
            draggable={false}
            src="/assets/logo.png"
            alt="Invex Logo"
            className="w-8 h-8 object-contain rounded-md shrink-0"
          />
          <span className="text-[17px] font-semibold tracking-[-0.03em] text-[var(--fg-1)]">
            Invex
          </span>
        </div>

        <h1 className="text-[26px] font-normal tracking-[-0.035em] text-[var(--fg-1)] mb-1.5">
          Login
        </h1>
        <p className="text-[13px] text-[var(--fg-3)] mb-4">
          Welcome back. Let's get your stock under control.
        </p>

        <form onSubmit={submit}>
          <div className={`auth-field${identifier ? " has-value" : ""}`}>
            <input
              id="identifier"
              className="auth-field-input auth-input"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              required
              autoComplete="username"
              placeholder="you@example"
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
            disabled={loading}
            className="w-full h-[42px] rounded-md bg-[#F5F5F1] text-[#14120D] border border-[#F5F5F1] text-sm font-semibold inline-flex items-center justify-center transition-colors hover:bg-white disabled:opacity-55 disabled:cursor-not-allowed"
          >
            {loading ? "Signing in…" : "Sign in"}
          </button>

          <div className="mt-2 text-[14px] text-[var(--fg-4)]">
            Don't have an account?{" "}
            <Link
              to="/register"
              className="text-[var(--fg-2)] hover:text-[var(--fg-1)] transition-colors"
            >
              Create one
            </Link>
          </div>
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
