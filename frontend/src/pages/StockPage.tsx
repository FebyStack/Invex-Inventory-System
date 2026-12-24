import { useState } from 'react';
import { Link } from 'react-router-dom';
import { fmtDay, fullName } from '@/lib/format';
import type { Snapshot } from '@/lib/offline/db';
import { expiredOf, findProducts, isCounted, isExpired, lotKey } from '@/lib/offline/stock';
import { can } from '@/lib/session';
import CountFirst from '@/components/stock/CountFirst';
import ProductPhoto from '@/components/ProductPhoto';
import Pager from '@/components/Pager';
import StatusBadge, { stockTone } from '@/components/StatusBadge';
import SiteStock, { AsOf } from '@/components/stock/SiteStock';

const PAGE = 50;
const WORDS = { ok: 'In stock', warn: 'Low', danger: 'Out', neutral: '' };

/** What is at this site, from the device: the first page for staff, with or without a connection. */
export default function StockPage() {
  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>Stock</h1><p><AsOf /></p></div>
        <div className="header-actions">
          {can('stock.move') && <><Link to="/scan/in" className="btn btn-secondary">Stock in</Link><Link to="/scan/out" className="btn btn-primary">Stock out</Link></>}
        </div>
      </header>
      <section className="page-shell page-pad stock-list">
        <SiteStock>{(stock) => <StockTable key={stock.site.id} stock={stock} />}</SiteStock>
      </section>
    </>
  );
}

function StockTable({ stock }: { stock: Snapshot }) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  if (!stock.products.length) return <div className="list-empty"><div className="title">No products yet</div><div>Products an admin adds appear here.</div></div>;
  const found = query.trim() ? findProducts(stock.products, query) : stock.products;
  return (
    <>
      <div className="stock-search">
        <div className="search">
          <input type="search" placeholder="Search by name or code" aria-label="Search stock" value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} />
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
        </div>
        <span role="status">{found.length} product{found.length === 1 ? '' : 's'} at {stock.site.name}</span>
      </div>
      {!found.length ? <p className="list-empty">Nothing here matches "{query.trim()}".</p> : (
        <table className="list-table stack-table">
          <thead><tr><th>Product</th><th className="num">On hand</th><th>Level</th><th>Lots</th></tr></thead>
          <tbody>
            {found.slice(page * PAGE, (page + 1) * PAGE).map((p) => {
              const tone = p.on_hand === null ? 'neutral' : stockTone(p.on_hand - expiredOf(p), p);
              return (
                <tr key={p.id}>
                  <td><div className="with-photo"><ProductPhoto product={p} /><div><Link to={`/products/${p.id}`} className="name">{fullName(p)}</Link><div className="sub">{p.sku}</div></div></div></td>
                  <td data-label="On hand" className="num">{p.on_hand === null ? <CountFirst id={p.id} counted={isCounted(stock.counts, p.id)} /> : <>{p.on_hand}{p.unit_of_measure && <span className="unit"> {p.unit_of_measure}</span>}</>}</td>
                  <td data-label="Level">{p.on_hand === null ? <span className="none">—</span> : <StatusBadge tone={tone}>{WORDS[tone]}</StatusBadge>}</td>
                  <td data-label="Lots">
                    {p.lots.length ? (
                      <ul className="lots">
                        {p.lots.map((l) => (
                          <li key={lotKey(l)} className={isExpired(l) ? 'expired' : undefined}>
                            {l.quantity === null ? 'Lot ' : <><b>{l.quantity}</b> in </>}{l.lot}{l.expiry && `, ${isExpired(l) ? 'expired' : 'expires'} ${fmtDay(l.expiry)}`}
                          </li>
                        ))}
                      </ul>
                    ) : <span className="none">—</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <Pager page={page} total={found.length} size={PAGE} onPage={setPage} />
    </>
  );
}
