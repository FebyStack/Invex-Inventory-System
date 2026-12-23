import { useState } from 'react';
import type { StockProduct } from '@/lib/offline/db';
import { Modal } from '@/components/Modal';
import ProductPhoto from '@/components/ProductPhoto';

/** What Invex thinks the photo shows. Nothing goes on the list before somebody says that it is right. */
export default function MatchCard({ product, onYes, onNo }: { product: StockProduct; onYes: () => void; onNo: () => void }) {
  const [side, setSide] = useState<'front' | 'back'>('front');
  const other = side === 'front' ? 'back' : 'front';
  return (
    <Modal title="Is this it?" onClose={onNo} width={440}>
      <div className="modal-body match-card">
        <button type="button" className="match-photo" onClick={() => setSide(other)}>
          <ProductPhoto product={product} side={side} large />
          <span>Show the {other}</span>
        </button>
        <p className="match-name">{product.name}</p>
        {product.strength && <p className="match-strength">{product.strength}</p>}
        <p className="field-hint">{[product.form, product.maker].filter(Boolean).join(', ')}</p>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-secondary btn-lg" onClick={onNo}>No</button>
        <button type="button" className="btn btn-primary btn-lg" onClick={onYes} autoFocus>Yes, this is it</button>
      </div>
    </Modal>
  );
}
