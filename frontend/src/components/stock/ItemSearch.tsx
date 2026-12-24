import { useId, useState, type KeyboardEvent } from 'react';
import { productNumber } from '@/lib/barcode';
import { labelCode } from '@/lib/scan';
import { fullName } from '@/lib/format';
import type { StockProduct } from '@/lib/offline/db';
import { findProducts } from '@/lib/offline/stock';
import { usePhone } from '@/lib/phone';
import ProductPhoto from '@/components/ProductPhoto';

const MAX = 8;

/** Finds a product on the device by name or code. Enter also takes the number under a barcode or on an Invex label. */
export default function ItemSearch({ products, onHand = true, onPick, onCode }: { products: StockProduct[]; /** Say how many are here. */ onHand?: boolean; onPick: (product: StockProduct) => void; /** A barcode number or label code typed by hand. */ onCode: (raw: string) => void }) {
  const id = useId();
  const phone = usePhone();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const found = query.trim() ? findProducts(products, query) : [];
  const shown = found.slice(0, MAX);
  const isCode = !!(productNumber(query) || labelCode(query));

  function pick(product: StockProduct) {
    onPick(product);
    setQuery(''); setActive(0);
    if (phone) leave();
  }
  /** On a phone it is on the screen only while somebody is in it (styles/phone.css). */
  const leave = () => (document.activeElement as HTMLElement | null)?.blur();
  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Enter') { // never submits the form around it
      e.preventDefault();
      if (shown[active]) pick(shown[active]);
      else if (isCode) { onCode(query); setQuery(''); }
    }
    else if (e.key === 'Escape') setQuery('');
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(active + 1, shown.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(active - 1, 0)); }
  }

  return (
    <div className="item-search form-group">
      {phone && <button type="button" className="btn btn-ghost" onClick={leave}>Close</button>}
      <label htmlFor="item-search">Search by name</label>
      <input id="item-search" type="text" className="form-control" placeholder="Name, Invex code or number under a barcode" autoComplete="off" autoCapitalize="none" spellCheck={false} enterKeyHint="done"
        role="combobox" aria-expanded={shown.length > 0} aria-controls={`${id}-list`} aria-autocomplete="list" aria-activedescendant={shown.length ? `${id}-${active}` : undefined}
        value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }} onKeyDown={onKeyDown} />
      <div id={`${id}-list`} role="listbox" aria-label="Products" className="item-search-list" hidden={!shown.length} onMouseDown={phone ? (e) => e.preventDefault() : undefined}>
        {shown.map((p, i) => (
          <div key={p.id} id={`${id}-${i}`} role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onClick={() => pick(p)}>
            <ProductPhoto product={p} />
            <span className="item-found"><span className="name">{fullName(p)}</span><span className="sub">{p.sku}</span></span>
            {onHand && p.on_hand !== null && <span className="on-hand">{p.on_hand} here</span>}
          </div>
        ))}
      </div>
      <p className="field-hint" role="status">
        {query.trim() && !found.length && isCode ? 'Press Enter to look up this code.'
          : query.trim() && !found.length ? `Nothing here is called "${query.trim()}". Check the spelling, or ask an admin to add the product.`
          : found.length > MAX ? `${found.length} products match. Type more to narrow it down.` : ''}
      </p>
    </div>
  );
}
