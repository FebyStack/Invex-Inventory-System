import { NavLink } from 'react-router-dom';
import { modesFor } from '@/lib/modes';
import { can } from '@/lib/session';

/** At the bottom of the camera on a phone. With items on the list, the page asks before it goes to another mode. */
export default function ModeBar() {
  return (
    <nav className="mode-bar" aria-label="What you scan for">
      {modesFor(can).map(({ to, label }) => <NavLink key={to} to={to}>{label}</NavLink>)}
    </nav>
  );
}
