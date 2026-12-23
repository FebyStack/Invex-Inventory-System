import { Link } from 'react-router-dom';
import { can } from '@/lib/session';
import { Modal } from '@/components/Modal';

const MOVE = [
  { to: '/scan/out', title: 'Stock out', text: 'Used, damaged, expired', icon: 'M12 15V3M7 8l5-5 5 5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' },
  { to: '/scan/in', title: 'Stock in', text: 'What arrives', icon: 'M12 3v12M7 10l5 5 5-5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' },
];
const TRANSFER = [
  { to: '/scan/send', title: 'Send', text: 'To another site', icon: 'M22 2L11 13M22 2l-7 20-4-9-9-4z' },
  { to: '/scan/receive', title: 'Receive', text: 'Count what was sent here', icon: 'M22 12h-6l-2 3h-4l-2-3H2M5.5 5.1L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z' },
];
const COUNT = [{ to: '/scan/count', title: 'Count', text: 'What is on the shelf', icon: 'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2zM9 14l2 2 4-4' }];
/** React's autoFocus does nothing on a link. */
const focus = (link: HTMLAnchorElement | null) => link?.focus();

export default function ActionSheet({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="What do you want to do?" onClose={onClose} width={480}>
      <div className="modal-body action-sheet">
        {[...MOVE, ...(can('transfers.move') ? TRANSFER : []), ...(can('stock.count') ? COUNT : [])].map(({ to, title, text, icon }, i) => (
          <Link key={to} to={to} ref={i === 0 ? focus : undefined} onClick={onClose}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={icon} /></svg>
            <span className="name">{title}</span>
            <span className="sub">{text}</span>
          </Link>
        ))}
      </div>
      <div className="modal-footer"><button type="button" className="btn btn-ghost btn-lg" onClick={onClose}>Cancel</button></div>
    </Modal>
  );
}
