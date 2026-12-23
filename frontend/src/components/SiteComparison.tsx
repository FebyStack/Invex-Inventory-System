import { apiJson } from '@/lib/api';
import { fmtDay } from '@/lib/format';
import { accuracyText } from '@/lib/system';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import Select from '@/components/Select';
import { TableSkeletonRows } from '@/components/Skeleton';
import { useState } from 'react';

// Field names follow GET /api/reports/site-comparison.
type Row = {
  location_id: number; location_name: string; received: number; used: number; other: number; written_off: number;
  counts: number; counts_matched: number; transfers: number; transfers_short: number;
};
const n = (value: number) => value.toLocaleString('en-US');

/** What each site used, received and lost in the same period, next to each other. `site`: only this one. */
export default function SiteComparison({ site }: { site: string }) {
  const [days, setDays] = useState('30');
  const { data, error, reload } = useLoad(() => apiJson<{ data: { days: number; from: string; to: string; sites: Row[] } }>(`/reports/site-comparison?days=${days}`).then((r) => r.data), [days]);
  const rows = data?.sites.filter((s) => !site || String(s.location_id) === site);
  return (
    <>
      <div className="report-actions">
        <Select style={{ maxWidth: 170 }} ariaLabel="Period" value={days} onChange={setDays} options={['7', '30', '90'].map((d) => ({ value: d, label: `Last ${d} days` }))} />
        {data && <span className="field-hint">{fmtDay(data.from)} to {fmtDay(data.to)}</span>}
      </div>
      <ErrorText message={error} onRetry={reload} />
      {(rows || !error) && !(rows && !rows.length) && (
        <div className="table-container">
          <table className="stack-table compare-table">
            <thead><tr><th>Site</th><th className="num">Received</th><th className="num">Used</th><th className="num">Other</th><th className="num">Written off</th><th className="num">Counts right</th><th className="num">Transfers short</th></tr></thead>
            <tbody>
              {!rows && <TableSkeletonRows rows={2} cols={[{ w: '60%' }, ...Array.from({ length: 6 }, () => ({ w: 50, right: true }))]} />}
              {rows?.map((s) => (
                <tr key={s.location_id}>
                  <td className="name">{s.location_name}</td>
                  <td className="num" data-label="Received">{n(s.received)}</td>
                  <td className="num" data-label="Used">{n(s.used)}</td>
                  <td className="num" data-label="Other">{n(s.other)}</td>
                  <td className="num" data-label="Written off">{n(s.written_off)}</td>
                  <td className="num" data-label="Counts right"><div>{accuracyText(s)}{s.counts > 0 && <div className="sub">{n(s.counts_matched)} of {n(s.counts)}</div>}</div></td>
                  <td className="num" data-label="Transfers short">{s.transfers ? `${n(s.transfers_short)} of ${n(s.transfers)}` : 'No transfers'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows?.length === 0 && <div className="empty-state">No sites yet.</div>}
      <p className="field-hint">In pieces, without what was undone. Received is stock in, without transfers. Other is what was taken out with the reason Other. Written off is damaged, expired and lost on the way. Counts right: how many counts were as Invex expected. A transfer is at both of its sites, so do not add these up.</p>
    </>
  );
}
