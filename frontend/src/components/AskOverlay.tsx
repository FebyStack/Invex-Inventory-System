import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { NO_LOCATION_EVENT } from '@/lib/api';
import { askStore, choose, getAskInfo, send, startThread, type Exchange } from '@/lib/ask';

const FOCUSABLE = 'input:not([disabled]), button:not([disabled]), summary, a[href], [tabindex]:not([tabindex="-1"])';
const platform = (navigator as Navigator & { userAgentData?: { platform: string } }).userAgentData?.platform ?? navigator.platform;
const SHORTCUT = /mac|iphone|ipad/i.test(platform) ? '⌘K' : 'Ctrl+K';
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** First question: "Unsa'y atong pangutana?". After that, a follow-up prompt in the language of the last answer. */
const promptLine = (exchanges: Exchange[]) => {
  if (exchanges.length === 0) return "Unsa'y atong pangutana?";
  return exchanges[exchanges.length - 1].result?.lang === 'en' ? 'What else?' : "Unsa'y laing pangutana?";
};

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

type AnswerProps = { x: Exchange; asking: boolean; go: (to: string) => void; rerun: (x: Exchange, i?: number) => void };

function Answer({ x, asking, go, rerun }: AnswerProps) {
  const result = x.result!;
  const { source, columns, rows } = result;
  const ceb = result.lang === 'ceb';
  const ran = result.via !== null && (result.outcome === 'answered' || result.outcome === 'no_rows');
  const help = result.via === 'help' || source?.tool === 'general_help';
  const numeric = columns.map((c) => rows.some((r) => cell(r[c.key])) && rows.every((r) => !cell(r[c.key]) || NUMERIC.test(cell(r[c.key]))));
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
          <p className="ask-meta">
            <span className="ask-label">{source.label}</span>
            {Object.entries(source.params).map(([k, v]) => <span key={k}>{k}: {String(v ?? '')}</span>)}
          </p>
          {rows.length > 0 && (
            <div className="ask-scroll" tabIndex={0} role="region" aria-label={source.label}>
              <table>
                <thead><tr>{columns.map((c, j) => <th key={c.key} scope="col" className={numeric[j] ? 'is-num' : undefined}>{humanise(c.label)}</th>)}</tr></thead>
                <tbody>
                  {rows.map((row, i) => (
                    <tr key={i}>
                      {columns.map((c) => <td key={c.key} className={NUMERIC.test(cell(row[c.key])) ? 'is-num' : undefined}>{cell(row[c.key])}</td>)}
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
              <a className="ask-open" href={source.link} onClick={(e) => { e.preventDefault(); go(source.link!); }}>Open {source.label} →</a>
            )}
          </p>
        </div>
      )}
      {(result.aiWritten || result.sql || ran) && (
        <div className="ask-after">
          {result.aiWritten && (
            <p className="ask-ai">{ceb ? 'Gisulat sa AI' : 'AI-written'}{!help && (ceb ? ' · tan-awa ang table' : ' · check the table')}</p>
          )}
          {result.sql && (
            <details className="ask-sql">
              <summary>{ceb ? 'Ipakita ang query' : 'Show query'}</summary>
              <pre>{result.sql}</pre>
            </details>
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
  const columnRef = useRef<HTMLDivElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<HTMLHeadingElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastRef = useRef<HTMLElement>(null);
  const openRef = useRef(open);
  const shown = useRef(exchanges.length);
  const pressedBackdrop = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // On open: new thread, prompt line at a third of the height, recent questions and AI state fetched. On close: focus
  // back to the opener (the focused field or button, else the visible trigger; Safari does not focus a clicked button).
  useLayoutEffect(() => {
    openRef.current = open;
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    startThread();
    // Earlier exchanges sit above the prompt line. Layout offsets, not scrollIntoView: the column is still transformed.
    if (rootRef.current && promptRef.current && logRef.current) rootRef.current.scrollTop = promptRef.current.offsetTop - logRef.current.offsetTop;
    let current = true;
    getAskInfo().then((info) => {
      if (!current) return;
      setAiOff(!info.ai_configured);
      setRecent(info.recent);
      setActive(-1);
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

  // The no-location pop-up takes over; this layer must not sit on top of it.
  useEffect(() => {
    if (!open) return;
    window.addEventListener(NO_LOCATION_EVENT, onClose);
    return () => window.removeEventListener(NO_LOCATION_EVENT, onClose);
  }, [open, onClose]);

  // A question just sent moves up to where the prompt line sits.
  useLayoutEffect(() => {
    if (exchanges.length > shown.current) lastRef.current?.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
    shown.current = exchanges.length;
  }, [exchanges.length]);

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

  const showRecent = !draft && !asking && !aiOff && recent.length > 0;

  function onInputKey(e: KeyboardEvent<HTMLInputElement>) {
    if (showRecent && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const n = recent.length;
      const down = e.key === 'ArrowDown';
      setActive((a) => (down ? (a + 1) % n : a <= 0 ? n - 1 : a - 1));
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (showRecent && active >= 0) ask(recent[active], []);
      else ask(draft.trim(), exchanges.slice(threadStart));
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

  // The empty space around the column is the backdrop (not the scrollbar). Close only when the press started there
  // too, so a text selection released outside does not close it; a press there also leaves focus where it is.
  const isBackdrop = (t: EventTarget) => t === rootRef.current || t === columnRef.current;

  return (
    <div ref={rootRef} className={`ask-overlay${open ? ' is-open' : ''}`} role="dialog" aria-modal="true" aria-labelledby="ask-title"
      tabIndex={-1} inert={!open} onKeyDown={onKey}
      onMouseDown={(e) => {
        pressedBackdrop.current = isBackdrop(e.target) && e.clientX < e.currentTarget.clientWidth;
        if (pressedBackdrop.current) e.preventDefault();
      }}
      onClick={(e) => { if (pressedBackdrop.current && isBackdrop(e.target)) onClose(); }}>
      <div ref={columnRef} className="ask-column">
        <div ref={logRef} className="ask-log" aria-live="polite">
          {exchanges.map((x, i) => (
            <section key={i} ref={i === exchanges.length - 1 ? lastRef : undefined} className={`ask-entry${i < threadStart ? ' is-dim' : ''}`}>
              <p className="ask-q">{x.question}</p>
              {x.error ? <p className="ask-a is-error">{x.error}</p> : x.result && <Answer x={x} asking={asking} go={go} rerun={rerun} />}
            </section>
          ))}
        </div>
        <h2 id="ask-title" ref={promptRef} className="ask-prompt">{aiOff ? 'Naka-off ang Ask Invex.' : promptLine(exchanges)}</h2>
        <div className={`ask-line${asking ? ' is-asking' : ''}`}>
          {/* Read-only (not disabled) while asking, so the input keeps focus and Esc / Tab still work. */}
          <input ref={inputRef} className="ask-input" type="text" value={draft} maxLength={300} autoComplete="off" spellCheck={false}
            enterKeyHint="send" aria-labelledby="ask-title" role="combobox" aria-autocomplete="list" aria-expanded={showRecent}
            aria-controls={showRecent ? 'ask-recent' : undefined}
            aria-activedescendant={showRecent && active >= 0 ? `ask-recent-${active}` : undefined}
            readOnly={asking} disabled={aiOff}
            onChange={(e) => { setDraft(e.target.value); setActive(-1); }} onKeyDown={onInputKey} />
          {asking && <span className="ask-caret" aria-hidden="true" />}
        </div>
        {showRecent && (
          <ul id="ask-recent" className="ask-recent" role="listbox" aria-label="Ulahing mga pangutana" onMouseDown={(e) => e.preventDefault()}>
            {recent.map((q, i) => (
              <li key={q} id={`ask-recent-${i}`} role="option" aria-selected={i === active} onClick={() => ask(q, [])}>{q}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
