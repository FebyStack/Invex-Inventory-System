import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { recordExpired, type ExpiredLot } from '@/lib/expired';
import { syncNow, useSync } from '@/lib/offline/sync';
import { siteDetour } from '@/lib/detour';
import { useStock } from '@/lib/offline/useStock';
import { useOnline } from '@/lib/online';
import { usePhone } from '@/lib/phone';
import { can, isShared, ownerId } from '@/lib/session';
import { todayCards, type Card, type Kind } from '@/lib/today';
import type { Transfer } from '@/lib/transfers';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import ProductPhoto from '@/components/ProductPhoto';
import { Skeleton } from '@/components/Skeleton';
import { AsOf, FirstSite, SitePicker } from '@/components/stock/SiteStock';
import { SyncSheet } from '@/components/SyncStatus';
import { toast } from '@/components/Toast';

const KIND: Record<Kind, string> = { records: 'Needs you', transfer: 'Transfer', count: 'Count today', review: 'To review', low: 'Running low', expired: 'Expired', soon: 'Expires soon' };

/** The first page on a phone: one task fills the screen, a swipe shows the next. A swipe changes nothing; the button of a card opens its page. */
export default function TodayPage() {
  return usePhone() ? <Today /> : <Navigate to="/" replace />;
}

function Today() {
  const navigate = useNavigate();
  const online = useOnline();
  const { snapshot, waiting, error: syncError } = useSync();
  const stock = useStock();
  const shared = isShared();
  const site = snapshot?.site.id;
  /** Without an answer the cards are made from the stock on this device. */
  const ask = <T,>(path: string, wanted: boolean) => () => (online && wanted ? apiJson<{ data: T }>(path).then((r) => r.data) : Promise.resolve(null));
  const transfers = useLoad(ask<Transfer[]>('/transfers?status=requested,in_transit,cancelling,short&limit=200', can('transfers.move')), [online, snapshot]);
  const expired = useLoad(ask<ExpiredLot[]>(`/batches/expired?location_id=${site}`, !!site && !shared), [online, snapshot]);
  const reviews = useLoad(ask<{ waiting: number }>('/reviews/count', can('reviews.decide') && !shared), [online, snapshot]);
  const failed = online ? [transfers, expired, reviews].filter((source) => source.error) : [];
  const noSite = online && !snapshot && can('sites.all'); // asked first, as on every page with stock
  const cards = noSite ? [] : todayCards({ can, shared, me: ownerId(), stock, waiting, transfers: online ? transfers.data : null, expired: online ? expired.data : null, reviews: online ? reviews.data?.waiting ?? null : null });

  const [syncOpen, setSyncOpen] = useState(false);
  const [busy, setBusy] = useState('');
  async function open(card: Card) {
    setBusy(card.key);
    try {
      if (card.lot) return await recordExpired(card.lot, navigate);
      if (!card.to) return setSyncOpen(true);
      if (card.site && can('sites.all')) await siteDetour(card.site, card.to.replace(/\/\d+$/, ''));
      navigate(card.to);
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(''); }
  }

  const list = useRef<HTMLOListElement>(null);
  const [now, setNow] = useState(0);
  const end = cards.length; // the card after the last task
  const at = Math.min(now, end);
  const look = () => {
    const { scrollTop, clientHeight, children } = list.current!;
    setNow([...children].findLastIndex((card) => (card as HTMLElement).offsetTop <= scrollTop + clientHeight / 2));
  };
  // Tasks come in one after the other. The browser keeps the card on the screen; at the first card, a new first card is shown.
  const keys = cards.map((card) => card.key).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the cards change
  useLayoutEffect(() => { if (now === 0) list.current!.scrollTo({ top: 0, behavior: 'instant' }); look(); }, [keys]);
  const show = (index: number) => { const card = list.current!.children[index] as HTMLElement | undefined; if (card) list.current!.scrollTop = card.offsetTop; };
  function onKeyDown(e: KeyboardEvent) {
    const step = { ArrowDown: 1, PageDown: 1, ArrowUp: -1, PageUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    show(at + step);
  }

  return (
    <section className="today" aria-label="Today">
      <header className="today-head">
        <div><h1>Today</h1><p>{online ? stock?.site.name ?? '' : <>Offline. <AsOf /></>}</p></div>
        {stock && can('sites.all') && <SitePicker sites={stock.sites} current={stock.site.id} />}
      </header>
      {failed.length > 0 && <ErrorText message="Some tasks did not load. The others are here." onRetry={() => failed.forEach((source) => source.reload())} />}
      <ol ref={list} className="today-cards" tabIndex={0} aria-label="Tasks" onScroll={look} onKeyDown={(e) => { if (e.target === e.currentTarget) onKeyDown(e); }}>
        {cards.map((card) => (
          <li key={card.key}>
            <article className={`today-card ${card.kind}`}>
              <p className="kind">{KIND[card.kind]}</p>
              {card.product && <ProductPhoto product={card.product} />}
              <h2>{card.title}</h2>
              {card.items && <ul>{card.items.map((item) => <li key={item}>{item}</li>)}</ul>}
              <p>{card.text}</p>
              <button type="button" className="btn btn-primary btn-lg" disabled={!!busy} onClick={() => open(card)}>{busy === card.key ? 'Opening…' : card.button}</button>
            </article>
          </li>
        ))}
        <li>
          {stock || !online && cards.length > 0 ? (
            <article className="today-card">
              <h2>That is everything for today</h2>
              <p>{end ? 'New tasks come here by themselves.' : 'Nothing waits for you. New tasks come here by themselves.'}</p>
            </article>
          ) : !online ? <article className="today-card"><h2>No stock list yet</h2><p>Connect to the internet once, so that this phone gets the stock of your site.</p></article>
            : noSite ? <article className="today-card"><h2>Which site are you at?</h2><p>Then Today shows what waits for you, and what to count there.</p><FirstSite /></article>
            : syncError ? <article className="today-card"><ErrorText message={syncError} onRetry={() => { void syncNow(); }} /></article>
            : <article className="today-card" role="status"><span className="sr-only">Loading your tasks…</span><Skeleton height={180} radius={12} /><Skeleton height={32} radius={8} /><Skeleton height={20} radius={8} /></article>}
        </li>
      </ol>
      {end > 0 && (
        <div className="today-steps" onKeyDown={onKeyDown}>
          <button type="button" className="btn btn-secondary" aria-disabled={at === 0} onClick={() => show(at - 1)}>Previous</button>
          <p role="status">{at < end ? <>{at + 1} of {end}<span className="sr-only">: {cards[at].title}</span></> : 'The end'}</p>
          <button type="button" className="btn btn-secondary" aria-disabled={at === end} onClick={() => show(at + 1)}>Next</button>
        </div>
      )}
      {syncOpen && <SyncSheet onClose={() => setSyncOpen(false)} />}
    </section>
  );
}
