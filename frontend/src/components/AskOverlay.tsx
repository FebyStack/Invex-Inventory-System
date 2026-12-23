import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { NO_LOCATION_EVENT } from '@/lib/api';
import { askStore, choose, getAskInfo, send, startThread, type Exchange } from '@/lib/ask';
import { fmtDate, fmtDateTime } from '@/lib/format';

const FOCUSABLE = 'input:not([disabled]), button:not([disabled]), summary, a[href], [tabindex]:not([tabindex="-1"])';
const platform = (navigator as Navigator & { userAgentData?: { platform: string } }).userAgentData?.platform ?? navigator.platform;
const SHORTCUT = /mac|iphone|ipad/i.test(platform) ? '⌘K' : 'Ctrl+K';
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Top-bar button that opens the overlay. Both Ctrl+K and ⌘K work everywhere; the tooltip names this platform's. */
export function AskTrigger({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="ask-trigger" onClick={onClick} title={`Ask Invex (${SHORTCUT})`} aria-label="Ask Invex"
      aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 17l6-6-6-6" /><path d="M12 19h8" />
      </svg>
    </button>
  );
}

/** SQL column names (`total_value`) read as "Total value". */
const humanise = (label: string) => {
  const s = label.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const NUMERIC = /^[-+]?(\d[\d,]*)?\.?\d+%?$/;
const cell = (v: unknown) => String(v ?? '');
// Dates read as they do on every page ("Dec 7, 2026", "Dec 7, 2026 · 3:04 PM"). A bare date is a calendar day, not UTC
// midnight. Copy keeps the raw ISO values, which spreadsheets read.
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
const shown = (v: unknown) => {
  const s = cell(v);
  if (DATE_ONLY.test(s)) { const [y, m, d] = s.split('-').map(Number); return fmtDate(new Date(y, m - 1, d)); }
  return DATE_TIME.test(s) && !Number.isNaN(Date.parse(s)) ? fmtDateTime(s) : s;
};

type AnswerProps = { x: Exchange; asking: boolean; go: (to: string) => void; rerun: (x: Exchange, i?: number) => void };

function Answer({ x, asking, go, rerun }: AnswerProps) {
  const result = x.result!;
  const { source, columns, rows } = result;
  const ceb = result.lang === 'ceb';
  const ran = result.via !== null && (result.outcome === 'answered' || result.outcome === 'no_rows');
  const help = result.via === 'help' || source?.tool === 'general_help';
  const numeric = columns.map((c) => rows.some((r) => cell(r[c.key])) && rows.every((r) => !cell(r[c.key]) || NUMERIC.test(cell(r[c.key]))));
  const [copied, setCopied] = useState(false);

  async function copyAnswer() {
    const parts: string[] = [];
    if (result.answer) parts.push(result.answer);
    if (rows.length > 0) {
      const header = columns.map((c) => humanise(c.label)).join('\t');
      const body = rows.map((row) => columns.map((c) => cell(row[c.key])).join('\t')).join('\n');
      parts.push([header, body].join('\n'));
    }
    const text = parts.join('\n\n').trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  }

  return (
    <>
      <p className="ask-a">{result.answer}</p>
      {result.outcome === 'clarify' && result.choices && (
        <div className="ask-choices">
          {result.choices.map((c, i) => (
            <button key={i} type="button" className={`ask-choice${x.chosen === i ? ' is-chosen' : ''}`}
              disabled={asking || x.chosen !== undefined} onClick={() => rerun(x, i)}>{c.label}</button>
          ))}
        </div>
      )}
      {source && result.outcome !== 'navigate' && (
        <div className="ask-card">
          {rows.length > 0 && (
            <div className="ask-scroll" tabIndex={0} role="region" aria-label={source.label}>
              <table>
                <thead><tr>{columns.map((c, j) => <th key={c.key} scope="col" className={numeric[j] ? 'is-num' : undefined}>{humanise(c.label)}</th>)}</tr></thead>
                <tbody>
                  {rows.map((row, i) => (
                    <tr key={i}>
                      {columns.map((c) => <td key={c.key} className={NUMERIC.test(cell(row[c.key])) ? 'is-num' : undefined}>{shown(row[c.key])}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="ask-foot">
            {result.truncated && <span>first 50 shown</span>}
            {source.private && <span>Wala ni gipadala sa AI.</span>}
            {source.link && (
              <a className="ask-open" href={source.link} onClick={(e) => { e.preventDefault(); go(source.link!); }}>Open {source.label} </a>
            )}
            {(result.answer || rows.length > 0) && (
              <button type="button" className="ask-copy" onClick={copyAnswer} aria-label={copied ? 'Copied' : 'Copy answer'} title={copied ? 'Copied' : 'Copy'}>
                {copied ? (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
                ) : (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                )}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            )}
          </p>
        </div>
      )}
      {(result.aiWritten || ran || (!(source && result.outcome !== 'navigate') && !!result.answer)) && (
        <div className="ask-after">
          {result.aiWritten && (
            <p className="ask-ai">{ceb ? 'Gisulat sa AI' : 'AI-written'}{!help && (ceb ? ' · tan-awa ang table' : ' · check the table')}</p>
          )}
          {!(source && result.outcome !== 'navigate') && result.answer && (
            <button type="button" className="ask-copy" onClick={copyAnswer} aria-label={copied ? 'Copied' : 'Copy answer'} title={copied ? 'Copied' : 'Copy'}>
              {copied ? (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
              )}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          )}
          {ran && (
            <button type="button" className="ask-retry" disabled={asking} onClick={() => rerun(x)}>{ceb ? 'Dili mao' : 'Not this'}</button>
          )}
        </div>
      )}
    </>
  );
}

/**
 * Full-screen "Unsa'y atong pangutana?" overlay. Always mounted (so closing can animate and a late answer still lands);
 * closed it is invisible and inert. Each opening starts a new thread; earlier exchanges stay above, dimmed.
 */
export default function AskOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const { exchanges, asking, threadStart } = useSyncExternalStore(askStore.subscribe, askStore.get);
  const [draft, setDraft] = useState('');
  const [recent, setRecent] = useState<string[]>([]);
  const [aiOff, setAiOff] = useState(false);
  const [active, setActive] = useState(-1);
  const rootRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<HTMLHeadingElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastRef = useRef<HTMLElement>(null);
  const openRef = useRef(open);
  const shown = useRef(exchanges.length);
  const pressedBackdrop = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // On open: start a fresh thread, fetch recent questions/AI state. On close: restore focus.
  useLayoutEffect(() => {
    openRef.current = open;
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    startThread();
    setDraft('');
    setActive(-1);
    requestAnimationFrame(() => {
      const el = logRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    let current = true;
    getAskInfo().then((info) => {
      if (!current) return;
      setAiOff(!info.ai_configured);
      setRecent(info.recent);
    }).catch(() => {});
    return () => {
      current = false;
      const back = opener && opener !== document.body && opener.isConnected
        ? opener : [...document.querySelectorAll<HTMLElement>('.ask-trigger')].find((el) => el.offsetParent);
      back?.focus();
    };
  }, [open]);

  // Focus the input; when the AI is off the input is disabled and cannot hold focus, so the dialog takes it (Tab and
  // Esc still work). Runs again once GET /ask says which.
  useEffect(() => {
    if (open) (aiOff ? rootRef.current : inputRef.current)?.focus({ preventScroll: true });
  }, [open, aiOff]);

  // Prevent background scroll while open.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [open]);

  // The no-location pop-up takes over; this layer must not sit on top of it.
  useEffect(() => {
    if (!open) return;
    window.addEventListener(NO_LOCATION_EVENT, onClose);
    return () => window.removeEventListener(NO_LOCATION_EVENT, onClose);
  }, [open, onClose]);

  // Keep newest exchange visible.
  useLayoutEffect(() => {
    if (exchanges.length > shown.current) {
      const el = logRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' });
    }
    shown.current = exchanges.length;
  }, [exchanges.length, asking]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const go = (to: string) => { onClose(); navigate(to); };

  // A clarify choice (i) or "Not this" (no i, sending the pick it rejects for the log): the same question again as the
  // next exchange, with an empty history.
  // The pressed button turns disabled, so focus goes to the input (read-only while asking), as after a typed question.
  function rerun(x: Exchange, i?: number) {
    if (askStore.get().asking) return;
    inputRef.current?.focus({ preventScroll: true });
    const shown = x.result?.source;
    if (i === undefined) send(x.question, [], { retry: true, ...(shown ? { rejected: { tool: shown.tool, params: shown.params } } : {}) });
    else choose(x, i);
  }

  async function ask(question: string, history: Exchange[]) {
    if (!question || askStore.get().asking) return;
    setDraft('');
    setActive(-1);
    const done = await send(question, history);
    if (done?.error) setDraft(question);
    const link = done?.result?.outcome === 'navigate' ? done.result.source?.link : undefined;
    if (link) timer.current = setTimeout(() => { if (openRef.current) go(link); }, 400);
  }

  const defaults = [
    'What products are low on stock?',
    'Which batches are expiring soon?',
    'Show recent stock in and out',
    'How many products do we have?',
    'What items are out of stock?',
    'Which products need reorder?',
    'Show recent stock adjustments',
    'What is the total stock value?',
  ];
  const suggestions = (recent.length > 0
    ? [...recent.slice(0, 2), ...defaults.filter((d) => !recent.includes(d))]
    : defaults).slice(0, 8);
  const showRecent = !draft && !asking && !aiOff && suggestions.length > 0;

  function onInputKey(e: KeyboardEvent<HTMLInputElement>) {
    if (showRecent && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const n = suggestions.length;
      const down = e.key === 'ArrowDown';
      setActive((a) => (down ? (a + 1) % n : a <= 0 ? n - 1 : a - 1));
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (showRecent && active >= 0) { ask(suggestions[active], []); return; }
      ask(draft.trim(), exchanges.slice(threadStart));
    } else if (e.key === 'Escape') {
      // handled by dialog keydown
    }
  }

  // Esc closes only this layer (not a dialog underneath, which listens on document); Tab stays inside.
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = [...rootRef.current!.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0];
    const last = items[items.length - 1];
    const at = document.activeElement;
    if (!items.length || (e.shiftKey ? at === first || at === rootRef.current : at === last)) {
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    }
  }

  // Backdrop click closes (but not clicks inside the panel).
  const isBackdrop = (t: EventTarget) => t === rootRef.current;

    return (
    <div ref={rootRef} className={`ask-overlay${open ? ' is-open' : ''}`} role="dialog" aria-modal="true" aria-labelledby="ask-title"
      tabIndex={-1} inert={!open} onKeyDown={onKey}
      onMouseDown={(e) => { pressedBackdrop.current = isBackdrop(e.target); if (pressedBackdrop.current) e.preventDefault(); }}
      onClick={(e) => { if (pressedBackdrop.current && isBackdrop(e.target)) onClose(); }}>
      <aside ref={columnRef} className="ask-panel">
        <div className="ask-panel-head">
          <div>
            <div className="ask-panel-eyebrow">Invex Assistant</div>
            <h2 id="ask-title" ref={promptRef} className="ask-prompt">{aiOff ? 'Ask Invex is off' : 'Ask Invex'}</h2>
            <p className="ask-panel-sub">{aiOff ? 'AI is not configured right now.' : 'Ask about stock, orders, batches, and more.'}</p>
          </div>
          <button type="button" className="ask-close" aria-label="Close" onClick={onClose}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>
          </button>
        </div>

        <div ref={logRef} className="ask-log" aria-live="polite">
          {exchanges.length === 0 && !aiOff && (
            <div className="ask-empty">
              <div className="ask-empty-icon" aria-hidden="true">
                <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M4 17l6-6-6-6"/><path d="M12 19h8"/></svg>
              </div>
              <p className="ask-empty-title">What do you want to know?</p>
              <p className="ask-empty-sub">Try a suggestion below or type your own question.</p>
            </div>
          )}
          {exchanges.map((x, i) => (
            <section key={i} ref={i === exchanges.length - 1 ? lastRef : undefined} className={`ask-entry${i < threadStart ? ' is-dim' : ''}`}>
              <p className="ask-q">{x.question}</p>
              {x.error ? <p className="ask-a is-error">{x.error}</p> : x.result && <Answer x={x} asking={asking} go={go} rerun={rerun} />}
            </section>
          ))}
          {asking && <div className="ask-thinking" aria-hidden="true"><span /><span /><span /></div>}
        </div>

        <div className="ask-composer">
          {!asking && !aiOff && (
            <div className="ask-suggestions" aria-label="Suggestions">
              {suggestions.map((q, i) => (
                <button key={`${q}-${i}`} type="button" className={`ask-suggestion${showRecent && active === i ? ' is-active' : ''}`} onClick={() => ask(q, [])}>
                  {q}
                </button>
              ))}
            </div>
          )}
          <form className="ask-form" onSubmit={(e) => { e.preventDefault(); if (showRecent && active >= 0) ask(recent[active], []); else ask(draft.trim(), exchanges.slice(threadStart)); }}>
            <div className={`ask-line${asking ? ' is-asking' : ''}`}>
              <input ref={inputRef} className="ask-input" type="text" value={draft} maxLength={300} autoComplete="off" spellCheck={false}
                enterKeyHint="send" aria-label="Ask a question" aria-labelledby="ask-title" placeholder={aiOff ? 'Ask Invex is unavailable' : "Ask anything... e.g. 'What items are low on stock?'"}
                readOnly={asking} disabled={aiOff}
                onChange={(e) => { setDraft(e.target.value); setActive(-1); }} onKeyDown={onInputKey} />
            </div>
            <button type="submit" className="ask-send" disabled={aiOff || asking || !draft.trim()} aria-label="Send question">
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M22 2 11 13"/><path d="M22 2 15 22 11 13 2 9z"/></svg>
            </button>
          </form>
          <div className="ask-composer-meta">
            <span>{SHORTCUT} to toggle</span>
            <span>Enter to send</span>
          </div>
        </div>
      </aside>
    </div>
  );
}
