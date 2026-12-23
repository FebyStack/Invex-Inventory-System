import { useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { needsHomeScreen } from '@/lib/homeScreen';
import { lastAnswer, useOnline } from '@/lib/online';
import { can } from '@/lib/session';

/** Around every page whose data is not on the device: without a connection it says so instead of failing. */
export default function OnlinePage() {
  return <Gate key={useLocation().pathname} />;
}

function Gate() {
  const online = useOnline();
  const [opened] = useState(() => performance.now());
  // A page that has loaded stays when the connection drops, with whatever is typed in it.
  if (online || lastAnswer() > opened) return <Outlet />;
  return (
    <section className="needs-internet">
      <h1>This page needs the internet</h1>
      <p>It opens by itself when the connection is back. {needsHomeScreen() || !can('stock.move') ? 'Stock and Restock can be read' : 'Stock, Restock, Stock out, Stock in, Count, Send and Receive work'} without it.</p>
      <Link to="/stock" className="btn btn-primary">Go to Stock</Link>
    </section>
  );
}
