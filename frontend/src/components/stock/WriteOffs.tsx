import { useState } from 'react';
import { apiJson } from '@/lib/api';
import { manilaDay } from '@/lib/offline/stock';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import Select from '@/components/Select';

/** GET /api/reports/write-offs */
type Total = { month: string; location_id: number; location_name: string; reason: 'damaged' | 'expired' | 'lost'; pieces: number };
const REASONS = [['damaged', 'Damaged'], ['expired', 'Expired'], ['lost', 'Lost on the way']] as const;
const monthText = (month: string) => new Date(`${month}-01T00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

/** How many pieces were lost per month and reason, in the last twelve months. This month is in the summary. */
export default function WriteOffs() {
  const [site, setSite] = useState('');
  const { data, error, reload } = useLoad(() => apiJson<{ data: Total[] }>('/reports/write-offs').then((r) => r.data), []);
  if (error) return <ErrorText message={error} onRetry={reload} />;
  if (!data) return null;
  const pieces = (month: string, reason: Total['reason'], at = '') => data.filter((t) => t.month === month && t.reason === reason && (!at || String(t.location_id) === at)).reduce((sum, t) => sum + t.pieces, 0);
  const now = manilaDay().slice(0, 7);
  const said = REASONS.map(([reason, label]) => [pieces(now, reason), label.toLowerCase()] as const).filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`).join(', ');
  const sites = [...new Map(data.map((t) => [String(t.location_id), t.location_name]))];
  return (
    <details className="write-offs">
      <summary>Written off this month: {said || 'nothing'}</summary>
      {!data.length ? <p className="field-hint">Nothing was written off in the last twelve months.</p> : (
        <>
          {sites.length > 1 && <Select ariaLabel="Site" value={site} onChange={setSite} options={[{ value: '', label: 'All sites' }, ...sites.map(([value, label]) => ({ value, label }))]} />}
          <table className="list-table stack-table">
            <thead><tr><th>Month</th>{REASONS.map(([reason, label]) => <th key={reason} className="num">{label}</th>)}</tr></thead>
            <tbody>
              {[...new Set(data.map((t) => t.month))].map((month) => (
                <tr key={month}><td>{monthText(month)}</td>{REASONS.map(([reason, label]) => <td key={reason} data-label={label} className="num">{pieces(month, reason, site)}</td>)}</tr>
              ))}
            </tbody>
          </table>
          <p className="field-hint">In pieces. What was lost on the way is under the site that sent it.</p>
        </>
      )}
    </details>
  );
}
