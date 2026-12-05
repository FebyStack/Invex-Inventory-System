import { useEffect, useState } from 'react';
import { apiJson } from '@/lib/api';

type Props = { title: string; endpoint: string };
export default function SimplePage({ title, endpoint }: Props) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [, setRaw] = useState<any>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    (async () => {
      setError('');
      try {
        const json = await apiJson<any>(endpoint);
        const data = json.data ?? json;
        setRaw(data);
        setRows(Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : null);
      } catch (e:any) { setError(e.message || 'Failed to load'); }
    })();
  }, [endpoint]);

  const cols = rows && rows.length ? Object.keys(rows[0]).slice(0, 7) : [];
  return (
    <>
      <header className="top-header"><div className="header-title"><h1>{title}</h1><p>Connected to backend endpoint <code>{endpoint}</code></p></div></header>
      <section>
        {error && <div style={{marginBottom:16,color:'var(--danger)'}}>{error}</div>}
        <div className="list-wrap">
          {rows ? (
            <table className="list-table"><thead><tr>{cols.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>
              {rows.length ? rows.slice(0,50).map((r,i)=><tr key={i}>{cols.map(c=><td key={c}>{String(r?.[c] ?? '')}</td>)}</tr>) : <tr><td colSpan={cols.length||1}>No data.</td></tr>}
            </tbody></table>
          ) : <div style={{padding:16}} aria-hidden="true"><div className="skel" style={{height:18,width:'40%',marginBottom:12}} /><div className="skel" style={{height:120}} /></div>}
        </div>
      </section>
    </>
  );
}
