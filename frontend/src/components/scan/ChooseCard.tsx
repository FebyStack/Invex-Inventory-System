import { fullName } from '@/lib/format';
import type { StockProduct } from '@/lib/offline/db';
import { Modal } from '@/components/Modal';
import ProductPhoto from '@/components/ProductPhoto';

/** The photo can be one of these: somebody compares the boxes. */
export default function ChooseCard({ products, onPick, onNone }: { products: StockProduct[]; onPick: (product: StockProduct) => void; onNone: () => void }) {
  return (
    <Modal title={products.length === 1 ? 'Is this it?' : 'Which one is it?'} onClose={onNone} width={640}>
      <div className="modal-body">
        <p>Compare the name and the strength with the box in your hand.</p>
        <div className="choose-list">
          {products.map((p) => (
            <button key={p.id} type="button" onClick={() => onPick(p)}>
              <ProductPhoto product={p} large />
              <span><span className="match-name">{fullName(p)}</span><span className="sub">{[p.form, p.maker].filter(Boolean).join(', ')}</span></span>
            </button>
          ))}
        </div>
      </div>
      <div className="modal-footer"><button type="button" className="btn btn-secondary btn-lg" onClick={onNone} autoFocus>None of these</button></div>
    </Modal>
  );
}
