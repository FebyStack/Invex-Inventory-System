import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiJson, refreshSession } from '@/lib/api';
import { WS_BASE } from '@/lib/env';
import { useOnline } from '@/lib/online';
import { can, getToken } from '@/lib/session';
import { timeAgo } from '@/lib/format';

type Notification = { id: number; type: string; severity: string | null; title: string; body: string; link: string | null; created_at: string };

// The WebSocket carries the real signal; the slow poll is a safety net in case it can't connect.
const POLL_MS = 5 * 60_000;
const REFRESH_ON = ['notification:new', 'notification:read', 'notification:read-all'];
const TYPE_LABEL: Record<string, string> = {
  LOW_STOCK: 'Low stock',
  OUT_OF_STOCK: 'Out of stock',
  EXPIRING_BATCH: 'Expiring lot',
  EXPIRED_BATCH: 'Expired lot',
  RESTOCK: 'Restock',
  WRONG_PINS: 'Wrong PINs',
  TRANSFER: 'Transfer',
  BACKUP: 'Backup',
};

// Alerts from before the app's own routes still link to /reports.html#low-stock; the extension is dropped.
// Staff can't open Reports or Sites, so they go to the matching stock list instead.
const toRoute = (n: Notification) => can('analytics.view') || n.type === 'TRANSFER' ? n.link!.replace(/\.html(?=$|[?#])/, '') : n.type === 'RESTOCK' ? '/restock' : n.type.endsWith('_BATCH') ? '/lots' : '/products';

/** A number in the bar of a phone. */
export const BarBadge = ({ n, what }: { n: number; what: string }) => (n > 0 ? <span className="bar-badge"><span className="sr-only">, </span>{n > 99 ? '99+' : n}<span className="sr-only"> {what}</span></span> : null);

/** Header bell with low-stock and expiring-batch alerts, updated live over the /ws socket. `inBar`: Inbox in the bar of a phone. */
export default function NotificationsBell({ inBar }: { inBar?: boolean }) {
  const [items, setItems] = useState<Notification[] | null>(null);
  const [failed, setFailed] = useState(false); // first load failed: say so instead of "Loading…" forever
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const navigate = useNavigate();
  const online = useOnline();

  // A failed fetch keeps the last good list.
  const refresh = useCallback(() =>
    apiJson<any>('/notifications').then((r) => { setItems(r.data ?? []); setFailed(false); }).catch(() => setFailed(true)), []);

  useEffect(() => {
    if (!online) return; // starts again when the server answers
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failed = 0; // connects since the socket was last open: sets the backoff, and means alerts may have been missed
    let stopped = false;

    function reconnect(e?: CloseEvent) {
      if (stopped || timer) return;
      // Capped exponential backoff (1s, 2s, 4s … 30s) so a downed server isn't hammered.
      const delay = Math.min(1000 * 2 ** failed, 30_000);
      failed += 1;
      // 4401: the session ended, or the role or site changed. The API call after it swaps an expired token for a new
      // one, and signs out when the session was ended.
      timer = setTimeout(async () => {
        timer = undefined;
        if (e?.code === 4401) await refreshSession();
        await refresh();
        connect();
      }, delay);
    }

    function connect() {
      const token = getToken();
      if (stopped || !token) return;
      try {
        ws = new WebSocket(WS_BASE, ['invex', token]); // not in the address: those end up in logs
      } catch {
        reconnect();
        return;
      }
      ws.onopen = () => { if (failed > 0) refresh(); failed = 0; };
      ws.onmessage = (e) => {
        try { if (REFRESH_ON.includes(JSON.parse(e.data)?.type)) refresh(); } catch { /* not JSON */ }
      };
      ws.onclose = reconnect;
    }

    refresh().then(connect); // in this order: opened offline, the first request gets the token
    const poll = setInterval(refresh, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(poll);
      clearTimeout(timer);
      ws?.close();
    };
  }, [refresh, online]);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => { if (!anchorRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  function markAllRead() {
    apiJson('/notifications/read-all', { method: 'POST' }).then(() => setItems([])).catch(() => {});
  }

  async function openItem(n: Notification) {
    setOpen(false);
    try { await apiJson(`/notifications/${n.id}/read`, { method: 'POST' }); } catch { /* still navigate */ }
    setItems((list) => list?.filter((x) => x.id !== n.id) ?? list);
    if (n.link) navigate(toRoute(n));
  }

  const unread = !!items?.length;

  return (
    <div className={inBar ? 'bar-inbox' : 'notif-dock'}>
      <span className="notif-anchor" ref={anchorRef}>
        <button type="button" className={inBar ? 'bar-item' : `icon-btn ${unread ? 'has-unread' : ''}`} title={inBar ? undefined : 'Notifications'} aria-label={inBar ? undefined : 'Notifications'} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.73 21a2 2 0 0 1-3.46 0" />
          </svg>
          {inBar ? <><span>Inbox</span><BarBadge n={items?.length ?? 0} what="new" /></> : <span className="dot" />}
        </button>
        <div className={`notif-panel ${open ? 'open' : ''}`} inert={!open}>
          <div className="notif-header">
            <span className="title">{inBar ? 'Inbox' : 'Notifications'}</span>
            <button className="clear-btn" type="button" disabled={!unread} onClick={markAllRead}>Mark all read</button>
          </div>
          <div className="notif-list">
            {!items && failed ? <div className="notif-loading" role="alert">Couldn't load alerts. <button type="button" className="btn btn-ghost btn-sm" onClick={refresh}>Try again</button></div>
              : !items ? <div className="notif-loading">Loading…</div>
              : items.length === 0 ? <div className="notif-empty">No alerts.</div>
              : items.map((n) => (
                <div key={n.id} className={`notif-item severity-${n.severity || 'warning'}`} role="button" tabIndex={0}
                  onClick={() => openItem(n)} onKeyDown={(e) => { if (e.key === 'Enter') openItem(n); }}>
                  <span className="severity-dot" />
                  <div className="body">
                    <div className="item-title">{n.title}</div>
                    <div className="item-body">{n.body}</div>
                    <div className="item-meta">{TYPE_LABEL[n.type] || n.type} · {timeAgo(n.created_at)}</div>
                  </div>
                </div>
              ))}
          </div>
        </div>
      </span>
    </div>
  );
}
