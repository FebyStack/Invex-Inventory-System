import type { ReactNode, Ref } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { can } from '@/lib/session';
import NotificationsBell, { BarBadge } from '@/components/NotificationsBell';

export type BarLink = { to: string; label: string; icon: ReactNode };

/** The way around on a phone: where to start, Stock, the camera, the messages, and Menu with everything else. `last`: in place of the messages on a shared phone. */
export default function BottomBar({ start, stock, last, waiting, menuOpen, menuButton, onMenu }: { start: BarLink; stock: BarLink; last?: BarLink; /** Behind Menu. */ waiting: number; menuOpen: boolean; menuButton: Ref<HTMLButtonElement>; onMenu: () => void }) {
  const { pathname } = useLocation();
  const link = ({ to, label, icon }: BarLink) => <NavLink to={to} end className="bar-item">{icon}<span>{label}</span></NavLink>;
  return (
    <nav className="bottom-bar" aria-label="Bottom bar" hidden={pathname.startsWith('/scan/')}>
      {link(start)}
      {link(stock)}
      {can('stock.move') && (
        <Link to="/scan/out" className="bar-plus" aria-label="Scan stock">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
        </Link>
      )}
      {last ? link(last) : <NotificationsBell inBar />}
      <button ref={menuButton} type="button" className="bar-item" aria-expanded={menuOpen} onClick={onMenu}>
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 6h18M3 12h18M3 18h18" /></svg>
        <span>Menu</span><BarBadge n={waiting} what="to do" />
      </button>
    </nav>
  );
}
