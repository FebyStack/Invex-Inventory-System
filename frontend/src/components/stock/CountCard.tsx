import { Link } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { can } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import { Skeleton } from '@/components/Skeleton';

type Today = { total: number; done: number };

/** How far each site is with today's counts: the own one, or all for who works at every site. */
export default function CountCard() {
  const { data, error, reload } = useLoad(async () => {
    if (!can('sites.all')) return [{ id: 0, name: '', ...(await apiJson<{ data: Today }>('/counts/today')).data }];
    const sites = (await apiJson<{ data: { id: number; name: string }[] }>('/locations')).data;
    return Promise.all(sites.map(async ({ id, name }) => ({ id, name, ...(await apiJson<{ data: Today }>(`/counts/today?location_id=${id}`)).data })));
  }, []);
  if (error) return <ErrorText message={`Could not load today's counts. ${error}`} onRetry={reload} />;
  if (!data) return <div role="status"><span className="sr-only">Loading today's counts…</span><Skeleton height={72} radius={12} style={{ marginBottom: 24 }} /></div>;
  const sites = data.filter((s) => s.total);
  if (!sites.length) return null;
  const left = sites.some((s) => s.done < s.total);
  return (
    <section className="count-card" aria-labelledby="count-card-title">
      <div>
        <h2 id="count-card-title">Today's counts</h2>
        {sites.map((s) => <p key={s.id}>{s.name && `${s.name}: `}<b>{s.done} of {s.total}</b> done</p>)}
      </div>
      <Link to="/counts" className={`btn ${left ? 'btn-primary' : 'btn-secondary'}`}>{left ? 'Count' : 'See the list'}</Link>
    </section>
  );
}
