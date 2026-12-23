import { Link } from 'react-router-dom';
import { can } from '@/lib/session';

/** In place of how many there are, while the product is still to be counted today: who counts must not read it. `counted`: that count waits on this device. */
export default function CountFirst({ id, counted }: { id: number; counted?: boolean }) {
  if (counted) return <span className="sub">Counted, not synced yet</span>;
  return can('stock.count') ? <Link to={`/scan/count/${id}`} className="link">Count it first</Link> : <span className="sub">Not counted yet</span>;
}
