import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { eveningDone, isEveningDue } from '@/lib/evening';
import { can, ownerId } from '@/lib/session';
import { Modal } from '@/components/Modal';

/** At 5 PM: did anybody take something without recording it? `busy`: somebody is in the middle of something, so it comes after that. */
export default function EveningCheck({ busy }: { busy: boolean }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (busy || open) return;
    const look = () => { if (isEveningDue(ownerId()) && !document.querySelector('.modal')) setOpen(true); };
    look();
    const timer = setInterval(look, 15_000);
    document.addEventListener('visibilitychange', look); // a phone stops the timer while Invex is in the background
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', look); };
  }, [busy, open]);
  if (!open) return null;
  const close = () => { eveningDone(ownerId()); setOpen(false); };
  const moves = can('stock.move');
  return (
    <Modal title="Is everything recorded?" onClose={close} width={440} scope="evening-check">
      <div className="modal-body">
        <p>{moves ? 'Did you take anything today without scanning it? Record it now, so that the stock is right tomorrow.'
          : 'Did somebody take anything today without scanning it? Ask staff to record it now, so that the stock is right tomorrow.'}</p>
        <Link to="/records" className="link" onClick={close}>See what was recorded today</Link>
      </div>
      <div className="modal-footer">
        <button type="button" className={`btn ${moves ? 'btn-secondary' : 'btn-primary'}`} onClick={close}>{moves ? 'Everything is recorded' : 'OK'}</button>
        {moves && <button type="button" className="btn btn-primary" onClick={() => { close(); navigate('/scan/out'); }}>Record stock out</button>}
      </div>
    </Modal>
  );
}
