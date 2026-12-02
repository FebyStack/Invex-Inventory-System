import type { ReactNode } from 'react';
import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/jetbrains-mono';
import '@/styles/login.css';

export type LegendRow = { code: string; text: string; active?: boolean };

/**
 * Frame for the sign-in pages, built from Invex's own stock language: a ruled strip, a plate with a legend and one
 * giant movement code (IN for signing in, NEW for a fresh account), and the form compartment. Presentational only.
 */
export default function AuthFrame({ mark, tone, strip, rows, children }: {
  mark: string; tone: 'in' | 'new'; strip: string; rows: LegendRow[]; children: ReactNode;
}) {
  return (
    <div className={`auth-page auth-${tone}`}>
      <header className="auth-strip">
        <div className="auth-strip-cell">
          <span className="auth-brand"><img src="/assets/logo.png" alt="" /><b>Invex</b></span>
          <span className="auth-code">{strip} <b>{mark}</b></span>
        </div>
        <div className="auth-strip-cell auth-strip-end">Inventory system</div>
      </header>
      <section className="auth-plate">
        <dl className="auth-legend">
          {rows.map((r) => (
            <div key={r.code} className={r.active ? 'on' : undefined}>
              <dt>{r.code}</dt><dd>{r.text}</dd>
            </div>
          ))}
        </dl>
        <div className="auth-mark" aria-hidden="true"><span>{mark}</span></div>
      </section>
      <main className="auth-panel">
        <div className="auth-panel-inner">{children}</div>
      </main>
    </div>
  );
}

export const ArrowIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="square" aria-hidden="true">
    <path d="M4 12h15M13 6l6 6-6 6" />
  </svg>
);
