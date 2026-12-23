import { useState } from 'react';
import { apiJson } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { changeText, movementLabel, type Movement } from '@/lib/movements';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import { Skeleton } from '@/components/Skeleton';

const SHOWN = 10;

/** What came and went of a product at a site, to understand a count that is off. */
export default function RecentMovements({ product, site }: { product: number; site: number }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="movements" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Recent movements</summary>
      {open && <Movements product={product} site={site} />}
    </details>
  );
}

function Movements({ product, site }: { product: number; site: number }) {
  const { data, error, reload } = useLoad(() => apiJson<{ data: Movement[] }>(`/products/${product}/history?location_id=${site}`).then((r) => r.data), [product, site]);
  if (error) return <ErrorText message={error} onRetry={reload} />;
  if (!data) return <div role="status"><span className="sr-only">Loading…</span><Skeleton height={60} radius={8} /></div>;
  if (!data.length) return <p className="sub">Nothing came or went here yet.</p>;
  return (
    <>
      <ul className="lots">
        {data.slice(0, SHOWN).map((m) => (
          <li key={`${m.source_type}-${m.movement_id}`}><b>{changeText(m)}</b> {movementLabel(m)}<div className="sub">{[m.performed_by, fmtDateTime(m.movement_date)].filter(Boolean).join(' · ')}</div></li>
        ))}
      </ul>
      {data.length > SHOWN && <p className="sub">The last {SHOWN} of {data.length}.</p>}
    </>
  );
}
