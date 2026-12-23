import { Link, useParams } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { codeText } from '@/lib/barcode';
import { fullName } from '@/lib/format';
import type { Barcode } from '@/lib/offline/db';
import { useSync } from '@/lib/offline/sync';
import type { Levels } from '@/lib/offline/stock';
import { useOnline } from '@/lib/online';
import { can, isShared } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import ProductLabels from '@/components/ProductLabels';
import ProductPhoto from '@/components/ProductPhoto';
import { Skeleton } from '@/components/Skeleton';

/** GET /api/products/:id */
export type ProductDetails = {
  id: number; name: string; strength: string | null; form: string | null; maker: string | null; sku: string;
  category_id: number; category_name?: string | null; supplier_id: number | null; unit_price: string;
  unit_of_measure: string | null; notes: string | null; track_expiry: boolean; is_controlled: boolean;
  has_photos: boolean; photo_version: string | null; barcodes: Barcode[];
  /** Other products with one of these barcodes. */
  shared_barcodes: { code: string; id: number; name: string; strength: string | null }[];
  /** Every site this person sees. */
  levels: (Levels & { location_id: number; location_name: string })[];
};

/** What the device keeps is enough to show a product; the rest comes from the server. */
type Shown = Pick<ProductDetails, 'id' | 'name' | 'strength' | 'form' | 'maker' | 'sku' | 'unit_of_measure' | 'track_expiry' | 'is_controlled' | 'photo_version' | 'barcodes'> & Partial<ProductDetails & Levels>;

/** One product as it looks on the shelf: both photos, its barcodes and its settings. Everyone can see it. */
export default function ProductPage() {
  const { id } = useParams();
  const online = useOnline();
  const { snapshot } = useSync();
  const shared = isShared(); // shows what is on the device, with a connection too
  const { data, error, reload } = useLoad(() => (shared ? Promise.resolve(null) : apiJson<{ data: ProductDetails }>(`/products/${encodeURIComponent(id!)}`).then((r) => r.data)), [id, online]);
  const product: Shown | undefined = data?.id === Number(id) ? data : online && !shared ? undefined : snapshot?.products.find((p) => p.id === Number(id));

  if (!product) return (
    <section className="page-shell page-pad">
      <h1 className="sr-only">Product</h1>
      {shared ? <p className="list-empty">This product is not on this device.</p>
        : error ? <ErrorText message={online ? error : 'This needs the internet: the product is not on this device.'} onRetry={reload} />
        : <div role="status"><span className="sr-only">Loading…</span><Skeleton width={240} height={24} style={{ marginBottom: 16 }} /><Skeleton height={320} radius={12} /></div>}
    </section>
  );
  const levels = product.levels ?? (snapshot ? [{ location_id: snapshot.site.id, location_name: snapshot.site.name, low_level: product.low_level ?? 0, fill_level: product.fill_level ?? 0 }] : []);
  const facts: [string, string | null | undefined][] = [
    ['Strength', product.strength], ['Form', product.form], ['Maker', product.maker], ['Invex code', product.sku], ['Category', product.category_name],
    ['Counted in', product.unit_of_measure], ['Lot and expiry', product.track_expiry ? 'Tracked' : 'Not tracked'],
    ['Controlled', product.is_controlled ? 'Yes: always scan the barcode' : 'No'], ['Notes', product.notes],
  ];
  const alsoOn = (code: string) => product.shared_barcodes?.filter((o) => o.code === code)
    ?? snapshot!.products.filter((p) => p.id !== product.id && p.barcodes.some((b) => b.code === code));
  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>{fullName(product)}</h1><p>{[product.form, product.maker].filter(Boolean).join(', ') || product.sku}</p></div>
        <div className="header-actions">
          {!shared && <Link to={`/stock-history?product_id=${product.id}`} className="btn btn-secondary">History</Link>}
          {can('products.edit') && <><Link to="/products/new" className="btn btn-secondary">New product</Link><Link to={`/products/${product.id}/edit`} className="btn btn-primary">Edit</Link></>}
        </div>
      </header>
      <section className="page-shell page-pad product-page">
        <div className="photo-pair">
          {(['front', 'back'] as const).map((side) => (
            <figure key={side}><ProductPhoto product={product} side={side} large /><figcaption>{side === 'front' ? 'Front' : 'Back'}</figcaption></figure>
          ))}
          {!product.photo_version ? <p className="field-hint">No photos yet.{can('products.edit') && ' Press Edit to add them.'}</p>
            : !online && <p className="field-hint" role="status">Without the internet you see the small photo of the front.</p>}
        </div>
        <div>
          <dl className="facts">{facts.map(([label, value]) => value && <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
          <h2>Restock levels</h2>
          <dl className="facts">{levels.map((l) => (
            <div key={l.location_id}><dt>{l.location_name}</dt><dd>{l.fill_level ? `Low ${l.low_level}, fill up to ${l.fill_level}` : 'Not on the restock list'}</dd></div>
          ))}</dl>
          <h2>Barcodes</h2>
          {product.barcodes?.length ? (
            <ul className="barcode-list">
              {product.barcodes.map((b) => <li key={b.id}><span className="mono">{codeText(b.code)}</span><span>{b.pack_size ? `${b.pack_size} inside` : 'Asked at the first scan'}</span>
                {alsoOn(b.code).length > 0 && <p className="also-on">Also on {alsoOn(b.code).map((o, i) => <span key={o.id}>{i > 0 && ', '}<Link to={`/products/${o.id}`}>{fullName(o)}</Link></span>)}. A scan asks which one it is.</p>}
              </li>)}
            </ul>
          ) : <p className="field-hint">None yet.</p>}
          {can('products.edit') && !shared && <ProductLabels product={product} />}
        </div>
      </section>
    </>
  );
}
