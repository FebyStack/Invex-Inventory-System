import { useState, type FormEvent } from 'react';
import { fmtRecent } from '@/lib/format';
import type { Incoming } from '@/lib/transfers';
import { Modal } from '@/components/Modal';
import Select from '@/components/Select';
import { cannotCount, whyNot } from './sender';

const sent = (t: Incoming) => `from ${t.from}, sent ${fmtRecent(Date.parse(t.sent_at!))}`;

/** A stock in of something that is on its way here: is it that transfer? The stock must not get it twice. */
export default function OnItsWay({ arrivals, nameOf, reason: before, stays, onReceive, onSeparate, onClose }: {
  arrivals: Incoming[]; nameOf: (id: number) => string; reason: string; /** Other items are on the list too. */ stays: (t: Incoming) => boolean;
  onReceive: (t: Incoming) => void; onSeparate: (reason: string) => void; onClose: () => void;
}) {
  const [picked, setPicked] = useState(arrivals[0].key);
  const [separate, setSeparate] = useState(false);
  const [reason, setReason] = useState(before);
  const t = arrivals.find((a) => a.key === picked)!;
  function submit(e: FormEvent) {
    e.preventDefault();
    e.stopPropagation(); // this form is inside the one of the page, whose Done would ask about the transfer again
    onSeparate(reason.trim());
  }
  if (separate) {
    return (
      <Modal title="Separate delivery" onClose={onClose} width={440}>
        <form onSubmit={submit}>
          <div className="modal-body">
            <div className="form-group">
              <label htmlFor="separate-reason">Where it came from</label>
              <textarea id="separate-reason" className="form-control" rows={2} maxLength={500} required autoFocus aria-describedby="separate-hint" value={reason} onChange={(e) => setReason(e.target.value)} />
              <p className="field-hint" id="separate-hint">An admin will check this. Do not enter patient details.</p>
            </div>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-ghost" onClick={() => setSeparate(false)}>Back</button>
            <button type="submit" className="btn btn-primary">Go on</button>
          </div>
        </form>
      </Modal>
    );
  }
  return (
    <Modal title="Receive the transfer?" onClose={onClose} width={440}>
      <div className="modal-body">
        {arrivals.length === 1 ? <p>On its way here {sent(t)}: <b>{t.product_ids.map(nameOf).join(', ')}</b></p> : (
          <div className="form-group">
            <label htmlFor="which-transfer">These are on their way here. Which one is it?</label>
            <Select id="which-transfer" value={picked} onChange={setPicked} options={arrivals.map((a) => ({ value: a.key, label: `${a.product_ids.map(nameOf).join(', ')} ${sent(a)}` }))} />
          </div>
        )}
        <p>{cannotCount(t) ? whyNot(t) : `If this is that parcel, receive it. Otherwise it is counted twice.${stays(t) ? ' Your other items stay on the stock in list.' : ''}`}</p>
      </div>
      <div className="modal-footer sign-out-choices">
        <button type="button" className="btn btn-secondary btn-lg" onClick={() => setSeparate(true)}>Separate delivery</button>
        {!cannotCount(t) && <button type="button" className="btn btn-primary btn-lg" onClick={() => onReceive(t)}>Receive it</button>}
      </div>
    </Modal>
  );
}
