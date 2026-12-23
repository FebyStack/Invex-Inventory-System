import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { chooseSite, useSync } from '@/lib/offline/sync';
import { can } from '@/lib/session';
import { toast } from '@/components/Toast';

/** Opens the count of a product at a site. The device of who works at every site first gets the stock of that one. */
export default function CountLink({ product, site, label, children }: { product: number; site: number; label: string; children: string }) {
  const navigate = useNavigate();
  const { snapshot } = useSync();
  const [busy, setBusy] = useState(false);
  if (!can('stock.count')) return null;
  async function open() {
    setBusy(true);
    try {
      if (can('sites.all') && snapshot?.site.id !== site) await chooseSite(site);
      navigate(`/scan/count/${product}`);
    } catch (e: any) { toast(e.message, 'error'); setBusy(false); }
  }
  return <button type="button" className="btn btn-secondary" disabled={busy} aria-label={`${children}: ${label}`} onClick={open}>{busy ? 'Opening…' : children}</button>;
}
