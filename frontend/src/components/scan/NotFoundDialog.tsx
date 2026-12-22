import { useOnline } from '@/lib/online';
import { Modal } from '@/components/Modal';

/** The barcode did not help either: nothing was read (no `code`), or Invex does not know it. */
export default function NotFoundDialog({ code, onRetry, onSearch }: { code?: string; onRetry: () => void; onSearch: () => void }) {
  const online = useOnline();
  return (
    <Modal title={code ? 'Invex does not know this barcode' : 'No barcode found'} onClose={onRetry} width={420}>
      <div className="modal-body">
        {code ? (
          <>
            <p className="mono scanned-code">{code}</p>
            <p>{online ? 'Search for the product by name, and ask an admin to add this barcode to it.' : 'It may have been added after this device last synced. Search for the product by name.'}</p>
          </>
        ) : <p>Try again with the other side of the box, or search for the product by name.</p>}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-secondary btn-lg" onClick={onSearch}>Search by name</button>
        <button type="button" className="btn btn-primary btn-lg" onClick={onRetry} autoFocus>Try again</button>
      </div>
    </Modal>
  );
}
