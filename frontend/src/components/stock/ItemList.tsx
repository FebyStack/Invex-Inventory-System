import type { ReactNode } from 'react';
import { fullName } from '@/lib/format';
import type { StockProduct } from '@/lib/offline/db';
import ProductPhoto from '@/components/ProductPhoto';
import Stepper from './Stepper';

export type ItemRow = { key: number; product_id: number; quantity: string; /** What the server refused about it. */ error?: string };

/** The items of a record being made: name, quantity, Remove, and under them whatever this kind of record needs (`detail`). */
export default function ItemList<T extends ItemRow>({ rows, now, products, onChange, onRemove, pieces, detail }: {
  rows: T[]; /** The line that was scanned last: on a phone it is the card over the camera. */ now?: number; products: StockProduct[]; onChange: (key: number, change: Partial<T>) => void; onRemove: (key: number) => void;
  /** For a line that is one labelled box: no more than `max`, or always all of it. */
  pieces?: (row: T) => { max?: number; fixed?: boolean };
  detail: (row: T, product: StockProduct) => ReactNode;
}) {
  return (
    <ul className="item-list">
      {rows.map((row) => {
        const product = products.find((p) => p.id === row.product_id);
        const { max, fixed } = pieces?.(row) ?? {};
        const name = product ? fullName(product) : 'This product is no longer in Invex';
        return (
          <li key={row.key} aria-label={name} className={row.key === now ? 'now' : undefined}>
            <div className="item-head">
              {product && <ProductPhoto product={product} />}
              <div className="item-name"><span className="name">{name}</span>{product && <span className="sub">{product.sku}</span>}</div>
              <button type="button" className="btn btn-ghost btn-sm" aria-label={`Remove ${name}`} onClick={() => onRemove(row.key)}>Remove</button>
            </div>
            <div className="item-body">
              {fixed ? <b className="box-pieces" id={`quantity-${row.key}`}>{row.quantity}</b>
                : <Stepper id={`quantity-${row.key}`} label={`Quantity of ${name}`} value={row.quantity} max={max}
                  onChange={(quantity) => onChange(row.key, { quantity, error: undefined } as Partial<T>)} />}
              {product?.unit_of_measure && <span className="unit">{product.unit_of_measure}</span>}
              {product && detail(row, product)}
            </div>
            {row.error && <p className="field-error" role="alert">{row.error}</p>}
          </li>
        );
      })}
    </ul>
  );
}
