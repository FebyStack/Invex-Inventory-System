import { useOnline } from '@/lib/online';
import { Modal } from '@/components/Modal';

/** The barcode did not help either: nothing was read (no `code`), or Invex does not know it. `why`: Invex knows it, and it cannot be used here: a label, or with a `title` something else. */
export default function NotFoundDialog({ code, why, title, onRetry, onSearch }: { code?: string; why?: string; title?: string; onRetry: () => void; onSearch: () => void }) {
  const online = useOnline();
  return (
    <Modal title={title ?? (why ? 'This label cannot be used' : code ? 'Invex does not know this barcode' : 'No barcode found')} onClose={onRetry} width={420}>
      <div className="modal-body">
        {code ? (
          <>
            <p className="mono scanned-code">{code}</p>
            <p>{why ?? (online ? 'Search for the product by name, and ask an admin to add this barcode to it.' : 'It may have been added after this device last synced. Search for the product by name.')}</p>
          </>
        ) : <p>Try again with the other side of the box, or search for the product by name.</p>}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-secondary btn-lg" onClick={onSearch}>Search by name</button>
        <button type="button" className="btn btn-primary btn-lg" onClick={onRetry} autoFocus>{why ? 'Scan another box' : 'Try again'}</button>
      </div>
    </Modal>
  );
}
