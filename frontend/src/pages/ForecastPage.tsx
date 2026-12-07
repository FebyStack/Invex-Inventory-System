import { useEffect, useState } from 'react';
import { ApiError, apiJson } from '@/lib/api';
import { downloadFile } from '@/lib/download';
import { getUser, isSuperAdmin } from '@/lib/session';
import Select from '@/components/Select';
import { Skeleton } from '@/components/Skeleton';
import { ErrorText } from '@/components/Modal';
import StatusBadge, { type Tone } from '@/components/StatusBadge';
import '@/styles/forecast.css';
import ExportButton from '@/components/ExportButton';

const FORECAST_TONE: Record<string, Tone> = { ok: 'ok', soon: 'warn', urgent: 'danger', neutral: 'neutral' };

type ForecastRow = {
  product_id: number;
  location_id: number;
  product_name: string;
  location_name: string;
  sku: string;
  unit_of_measure: string;
  on_hand: number;
  avg_daily_usage: number | null;
  days_left: number | null;
  runs_out_on: string | null;
  suggested_reorder: number | null;
};
type Summary = { summary: string; generated_at: string };
type Forecast = { rows: ForecastRow[]; enabled: boolean; entry: Summary | null };
type Location = { id: number; name: string };

const horizons = [7, 14, 30, 60, 90];
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

function stockStatus(row: ForecastRow) {
  if (row.avg_daily_usage === null) return { label: 'Not enough history yet', tone: 'neutral' };
  if (row.avg_daily_usage === 0) return { label: 'No recent use', tone: 'neutral' };
  if (row.days_left !== null && row.days_left <= 7) return { label: 'Urgent', tone: 'urgent' };
  if (row.days_left !== null && row.days_left <= 14) return { label: 'Soon', tone: 'soon' };
  return { label: 'OK', tone: 'ok' };
}

function ForecastResults({ query, horizon, showLocation }: { query: string; horizon: number; showLocation: boolean }) {
  const [data, setData] = useState<Forecast | null>(null);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [generating, setGenerating] = useState(false);
  const [attempt, setAttempt] = useState(0); // bumped by "Try again"

  useEffect(() => {
    let current = true;
    setLoadError('');
    Promise.all([
      apiJson<{ data: ForecastRow[]; ai_configured: boolean }>(`/forecast?${query}`),
      apiJson<{ data: Summary | null }>(`/forecast/summary?${query}`),
    ]).then(([forecast, summary]) => {
      if (current) setData({ rows: forecast.data, enabled: forecast.ai_configured, entry: summary.data });
    }).catch((error: Error) => {
      if (current) setLoadError(error.message);
    });
    return () => { current = false; };
  }, [query, attempt]);

  async function generate() {
    setGenerating(true);
    setActionError('');
    try {
      const result = await apiJson<{ data: Summary }>('/forecast/summary', {
        method: 'POST',
        body: JSON.stringify(Object.fromEntries(new URLSearchParams(query))),
      });
      setData(previous => previous && { ...previous, entry: result.data });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'SUMMARY_TOO_RECENT' && error.data?.data) {
        const entry: Summary = error.data.data;
        setData(previous => previous && { ...previous, entry });
      }
      setActionError((error as Error).message);
    } finally {
      setGenerating(false);
    }
  }

  async function exportForecast(format: 'csv' | 'xlsx') {
    setActionError('');
    try {
      await downloadFile(`/export/forecast?${query}&format=${format}`, `forecast.${format}`);
    } catch (error) {
      setActionError((error as Error).message);
    }
  }

  if (loadError) return <div className="page-pad"><ErrorText message={`Couldn't load the forecast. ${loadError}`} onRetry={() => setAttempt((a) => a + 1)} /></div>;

  return (
    <>
      {!data && !loadError && (
        <section className="forecast-summary" aria-label="AI summary" aria-hidden="true">
          <div style={{width:'100%'}}>
            <Skeleton width={110} height={14} style={{marginBottom:12}} />
            <Skeleton width="70%" height={12} style={{marginBottom:10}} />
            <Skeleton width="45%" height={10} />
          </div>
          <Skeleton width={110} height={36} radius={6} />
        </section>
      )}
      {data && (
        <section className="forecast-summary" aria-label="AI summary">
          <div>
            <h2>AI summary</h2>
            <p aria-live="polite">{data.entry?.summary ?? (data.enabled ? 'Generate a summary of stock risks and reorder priorities.' : 'AI summary is off.')}</p>
            {data.enabled && <small>Product names and sales figures are sent to Groq when you ask for a summary.</small>}
          </div>
          {data.enabled && (
            <button className="btn" type="button" disabled={generating || !data.rows.some(row => row.avg_daily_usage !== null)} onClick={() => void generate()}>
              {generating ? 'Generating…' : data.entry ? 'Regenerate' : 'Generate'}
            </button>
          )}
        </section>
      )}
      <ErrorText message={actionError} />
      <div className="list-wrap" aria-busy={!data} style={{ padding: 0 }}>
        <table className="list-table">
          <thead><tr><th>Product</th><th className="num">On hand</th><th className="num">Used/day</th><th>Runs out</th><th className="num">Reorder</th><th>Status</th></tr></thead>
          <tbody>
            {!data && Array.from({length:6}).map((_,row) => (
              <tr key={row} aria-hidden="true" className="skel-row">
                <td><div style={{minHeight:30}}><Skeleton width="68%" height={12} style={{marginBottom:8}} /><Skeleton width="45%" height={10} /></div></td>
                <td><Skeleton width={72} height={12} /></td>
                <td><Skeleton width={44} height={12} /></td>
                <td><div style={{minHeight:30}}><Skeleton width={80} height={12} style={{marginBottom:8}} /><Skeleton width={96} height={10} /></div></td>
                <td><Skeleton width={36} height={12} /></td>
                <td><Skeleton width={110} height={24} radius={999} /></td>
              </tr>
            ))}
            {data?.rows.length === 0 && <tr><td colSpan={6}>No stock records for this location.</td></tr>}
            {data?.rows.map(row => {
              const { label, tone } = stockStatus(row);
              return (
                <tr key={`${row.product_id}-${row.location_id}`}>
                  <td><strong>{row.product_name}</strong><small>{showLocation ? `${row.sku} · ${row.location_name}` : row.sku}</small></td>
                  <td className="num">{row.on_hand} {row.unit_of_measure}</td>
                  <td className="num">{row.avg_daily_usage ?? '—'}</td>
                  <td>{row.runs_out_on && row.days_left !== null ? <>{row.days_left === 0 ? 'Today' : `In ${row.days_left} days`}<small>{dateFormat.format(new Date(row.runs_out_on))}</small></> : '—'}</td>
                  <td className="num">{row.suggested_reorder ?? '—'}</td>
                  <td><StatusBadge tone={FORECAST_TONE[tone]}>{label}</StatusBadge></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {data && (
        <div className="forecast-footer">
          <p>Suggested reorder quantities cover the next {horizon} days based on outbound order history.</p>
          <div className="forecast-actions forecast-export-actions">
            <ExportButton format="csv" onClick={() => void exportForecast('csv')} />
            <ExportButton format="xlsx" onClick={() => void exportForecast('xlsx')} />
          </div>
        </div>
      )}
    </>
  );
}

export default function ForecastPage() {
  const [user] = useState(getUser);
  const allLocations = isSuperAdmin(user);
  const [locationId, setLocationId] = useState('');
  const [horizon, setHorizon] = useState(30);
  const [locations, setLocations] = useState<Location[]>([]);
  const [locationName, setLocationName] = useState('');
  const [locationError, setLocationError] = useState('');

  useEffect(() => {
    let current = true;
    const load = allLocations
      ? apiJson<{ data: Location[] }>('/locations').then(result => { if (current) setLocations(result.data); })
      : apiJson<{ user: { location_name?: string } }>('/auth/me').then(result => { if (current) setLocationName(result.user.location_name ?? ''); });
    load.catch((error: Error) => { if (current) setLocationError(error.message); });
    return () => { current = false; };
  }, [allLocations]);

  const query = new URLSearchParams({ horizon: String(horizon), location_id: locationId }).toString();
  return (
    <>
      <header className="top-header forecast-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Planning &middot; Demand</span></div>
          <h1>Forecast</h1>
          <p>Stock outlook and reorder suggestions</p>
        </div>
        <div className="forecast-actions">
          <label className="forecast-control">Location
            <Select
              value={locationId}
              disabled={!allLocations}
              onChange={setLocationId}
              options={[{ value: '', label: allLocations ? 'All locations' : (locationName || 'Assigned location') }, ...locations.map((location) => ({ value: String(location.id), label: location.name }))]}
              ariaLabel="Location"
            />
          </label>
          <label className="forecast-control">Horizon
            <Select
              value={String(horizon)}
              onChange={(v) => setHorizon(Number(v))}
              options={horizons.map((days) => ({ value: String(days), label: `${days} days` }))}
              ariaLabel="Horizon"
            />
          </label>
        </div>
      </header>
      <section className="page-shell forecast-page">
        <ErrorText message={locationError} />
        <ForecastResults key={query} query={query} horizon={horizon} showLocation={allLocations && !locationId} />
      </section>
    </>
  );
}
