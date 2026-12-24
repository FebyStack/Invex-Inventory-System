import { useState, type ReactNode } from 'react';
import { apiJson } from '@/lib/api';
import { fmtRecent } from '@/lib/format';
import type { Site, Snapshot } from '@/lib/offline/db';
import { chooseSite, count, syncNow, useSync } from '@/lib/offline/sync';
import { useStock } from '@/lib/offline/useStock';
import { useOnline } from '@/lib/online';
import { can } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import Select from '@/components/Select';
import { Skeleton } from '@/components/Skeleton';

/** Gives a page the stock kept on this device, and first gets it (or asks an admin for the site) when there is none. */
export default function SiteStock({ children }: { children: (stock: Snapshot) => ReactNode }) {
  const stock = useStock();
  const { error } = useSync();
  const online = useOnline();
  if (stock) return (
    <>
      {can('sites.all') && <SitePicker sites={stock.sites} current={stock.site.id} />}
      {children(stock)}
    </>
  );
  if (!online) return <p className="list-empty">This device has no stock list yet. Connect to the internet once to get it.</p>;
  if (can('sites.all')) return <FirstSite />;
  if (error) return <ErrorText message={error} onRetry={() => { void syncNow(); }} />;
  return <div role="status"><span className="sr-only">Loading the stock…</span><Skeleton height={56} radius={8} style={{ marginBottom: 12 }} /><Skeleton height={220} radius={8} /></div>;
}

export function FirstSite() {
  const { data, error, reload } = useLoad(() => apiJson<{ data: Site[] }>('/locations').then((r) => r.data), []);
  if (error) return <ErrorText message={error} onRetry={reload} />;
  if (!data) return <Skeleton height={56} radius={8} />;
  if (!data.length) return <p className="list-empty">There are no sites yet. Add one on the Sites page.</p>;
  return <SitePicker sites={data} />;
}

/** For people who work with every site: the device keeps the stock of one of them at a time. */
export function SitePicker({ sites, current }: { sites: Site[]; current?: number }) {
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function choose(id: number) {
    if (id === current) return;
    setBusy(true); setError('');
    try { await chooseSite(id); } catch (e: any) { setError(e.message); }
    setBusy(false);
  }
  return (
    <div className="site-picker form-group">
      <label htmlFor="stock-site">Site</label>
      <Select id="stock-site" value={current ? String(current) : ''} placeholder="Choose a site" disabled={busy || !online} onChange={(v) => choose(Number(v))}
        options={sites.map((s) => ({ value: String(s.id), label: s.name }))} />
      <p className="field-hint" role="status">{busy ? 'Getting the stock of this site…' : !online ? 'Changing the site needs the internet.' : !current ? 'This device keeps the stock of one site.' : ''}</p>
      <ErrorText message={error} />
    </div>
  );
}

/** "As of 2:05 PM", and whether waiting records are already counted. */
export function AsOf() {
  const { syncedAt, waiting, snapshot } = useSync();
  if (!syncedAt || !snapshot) return null;
  return <>As of {fmtRecent(syncedAt)}{waiting.length > 0 && `, with ${count(waiting.length)} waiting on this device`}</>;
}
