import { Link } from 'react-router-dom';
import { Modal } from '@/components/Modal';

const ACTIONS = [
  { to: '/scan/out', title: 'Stock out', text: 'Used, damaged, expired', icon: 'M12 15V3M7 8l5-5 5 5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' },
  { to: '/scan/in', title: 'Stock in', text: 'What arrives', icon: 'M12 3v12M7 10l5 5 5-5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' },
];
/** React's autoFocus does nothing on a link. */
const focus = (link: HTMLAnchorElement | null) => link?.focus();

export default function ActionSheet({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="What do you want to do?" onClose={onClose} width={480}>
      <div className="modal-body action-sheet">
        {ACTIONS.map(({ to, title, text, icon }, i) => (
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
