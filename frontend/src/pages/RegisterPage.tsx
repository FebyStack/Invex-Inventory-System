import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { apiJson } from "@/lib/api";
import PasswordField from "@/components/PasswordField";
import ParticleWave from "@/components/ParticleWave";
import { toast } from "@/components/Toast";

export default function RegisterPage() {
  const [f, setF] = useState({
    full_name: "",
    email: "",
    username: "",
    password: "",
    confirm_password: "",
  });
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [loading, setLoading] = useState(false);
  const nav = useNavigate();
  const set = (k: string) => (e: any) =>
    setF((s) => ({ ...s, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setSuccess("");
    if (f.password !== f.confirm_password) {
      setError("Passwords do not match.");
      return;
    }
    setLoading(true);
    try {
      const data = await apiJson<any>("/auth/register", {
        method: "POST",
        body: JSON.stringify({
          full_name: f.full_name,
          email: f.email,
          username: f.username,
          password: f.password,
        }),
      });
      if (data.success) {
        setSuccess(
          "Account created. A super admin must assign you a location before you can use the inventory. Redirecting to sign in…",
        );
        setTimeout(() => nav("/login"), 3500);
      }
    } catch (err: any) {
      setError(err.message || "Registration failed.");
      toast(err.message || "Registration failed.", "error");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-page min-h-screen w-full flex items-center justify-center px-4 py-8 relative overflow-hidden bg-[var(--bg)] text-[var(--fg-1)] font-sans">
      <ParticleWave />
<div className="relative z-[1] w-full max-w-[400px]">
        <div className="flex items-center gap-2.5 mb-2">
          <img
            draggable={false}
            src="/assets/logo.png"
            alt="Invex Logo"
            className="w-8 h-8 object-contain rounded-md shrink-0"
          />
          <span className="text-[17px] font-semibold tracking-[-0.03em]">
            Invex
          </span>
        </div>
        <h1 className="text-[26px] font-normal tracking-[-0.035em] mb-1.5">
          Create account
        </h1>
        <p className="text-[13px] text-[var(--fg-3)] mb-5">
          Join the Invex Inventory System
        </p>
        {error && (
          <div className="mb-3.5 text-xs text-[var(--danger)]">{error}</div>
        )}
        {success && (
          <div className="mb-3.5 text-xs text-[var(--success)]">{success}</div>
        )}
        <form onSubmit={submit}>
          <div className={`auth-field${f.full_name ? " has-value" : ""}`}>
            <input
              id="full_name"
              className="auth-field-input auth-input"
              value={f.full_name}
              onChange={set("full_name")}
              required
              placeholder="Jane Doe"
            />
            <label htmlFor="full_name" className="auth-field-label">
              Full name
            </label>
          </div>
          <div className={`auth-field${f.email ? " has-value" : ""}`}>
            <input
              id="email"
              type="email"
              className="auth-field-input auth-input"
              value={f.email}
              onChange={set("email")}
              required
              placeholder="jane@acme.co"
            />
            <label htmlFor="email" className="auth-field-label">
              Email
            </label>
          </div>
          <div className={`auth-field${f.username ? " has-value" : ""}`}>
            <input
              id="username"
              className="auth-field-input auth-input"
              value={f.username}
              onChange={set("username")}
              required
              placeholder="janedoe"
            />
            <label htmlFor="username" className="auth-field-label">
              Username
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <PasswordField
              id="password"
              label="Password"
              value={f.password}
              onChange={(v) => setF((s) => ({ ...s, password: v }))}
              required
              minLength={6}
              autoComplete="new-password"
            />
            <PasswordField
              id="confirm_password"
              label="Confirm"
              value={f.confirm_password}
              onChange={(v) => setF((s) => ({ ...s, confirm_password: v }))}
              required
              minLength={6}
              autoComplete="new-password"
              placeholder="Confirm password"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="w-full h-[42px] rounded-md bg-[#F5F5F1] text-[#14120D] border border-[#F5F5F1] text-sm font-semibold inline-flex items-center justify-center transition-colors hover:bg-white disabled:opacity-55 disabled:cursor-not-allowed"
          >
            {loading ? "Creating…" : "Create account"}
          </button>
        </form>
        <div className="mt-2 text-[14px] text-[var(--fg-4)]">
          Already have an account?{" "}
          <Link
            to="/login"
            className="text-[var(--fg-2)] hover:text-[var(--fg-1)] transition-colors"
          >
            Sign in
          </Link>
        </div>
      </div>
    </div>
  );
}
