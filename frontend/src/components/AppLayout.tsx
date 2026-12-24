import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { can, getUser, isShared, needsLocation, type Capability } from '@/lib/session';
import { apiJson, NO_LOCATION_EVENT, REVIEWS_EVENT } from '@/lib/api';
import { useOnline } from '@/lib/online';
import { usePhone } from '@/lib/phone';
import { Restock, useLoadRestock } from '@/lib/restock';
import { useLoad } from '@/lib/useLoad';
import { guideDue, guideSeen, tellGuideSeen } from '@/lib/guideSeen';
import { roleLabel } from '@/lib/format';
import { useSync } from '@/lib/offline/sync';
import { TRANSFERS_EVENT } from '@/lib/transfers';
import { endDetour } from '@/lib/detour';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import BottomBar, { type BarLink } from '@/components/BottomBar';
import EveningCheck from '@/components/EveningCheck';
import Guide from '@/components/Guide';
import HomeScreenNotice from '@/components/HomeScreenNotice';
import NoLocationDialog from '@/components/NoLocationDialog';
import PageNotes from '@/components/PageNotes';
import NotificationsBell from '@/components/NotificationsBell';
import AskOverlay, { AskTrigger } from '@/components/AskOverlay';
import ModeBar from '@/components/scan/ModeBar';
import PlusButton from '@/components/scan/PlusButton';
import SignOutDialog from '@/components/SignOutDialog';
import { SyncLabel, SyncSheet } from '@/components/SyncStatus';
import UpdateBar from '@/components/UpdateBar';
import { canInstall, install } from '@/lib/offline/updates';

/** One outline icon family (Lucide paths, 24px grid, stroke drawn by sidebar.css). */
const Icon = ({ children }: { children: ReactNode }) => <svg viewBox="0 0 24 24" aria-hidden="true">{children}</svg>;
const icons = {
  today: <><path d="M3 2h18M3 22h18"/><rect x="3" y="6" width="18" height="12" rx="2"/></>,
  dashboard: <><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></>,
  stock: <><path d="M3 9l9-6 9 6v12H3z"/><path d="M7 21v-8h10v8M7 17h10"/></>,
  stockOut: <path d="M12 15V3M7 8l5-5 5 5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>,
  stockIn: <path d="M12 3v12M7 10l5 5 5-5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>,
  counts: <><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M9 14l2 2 4-4"/></>,
  transfers: <path d="M17 3l4 4-4 4M21 7H7M7 21l-4-4 4-4M3 17h14"/>,
  restock: <><circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.6 12.2a1 1 0 0 0 1 .8h9.2a1 1 0 0 0 1-.8L20.5 8H6"/></>,
  reviews: <path d="M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>,
  products: <><path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/><path d="M12 22V12M3.3 7l8.7 5 8.7-5M7.5 4.27l9 5.15"/></>,
  categories: <><path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r="1"/></>,
  batches: <><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M22 17.65l-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65M22 12.65l-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/></>,
  records: <><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M12 11h4M12 16h4M8 11h.01M8 16h.01"/></>,
  suppliers: <><path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2M15 18H9M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/></>,
  locations: <><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/></>,
  reports: <path d="M3 3v16a2 2 0 0 0 2 2h16M18 17V9M13 17V5M8 17v-3"/>,
  forecast: <path d="M22 7l-8.5 8.5-5-5L2 17M16 7h6v6"/>,
  importExport: <path d="M21 16l-4 4-4-4M17 20V4M3 8l4-4 4 4M7 4v16"/>,
  install: <path d="M12 3v12M7 10l5 5 5-5M4 21h16"/>,
  devices: <><rect x="4" y="2" width="16" height="20" rx="2"/><path d="M12 18h.01"/></>,
  users: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/><circle cx="9" cy="7" r="4"/></>,
  logs: <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2"/>,
  links: <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>,
  system: <path d="M22 12h-4l-3 9L9 3l-3 9H2"/>,
  guide: <><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01"/></>,
  profile: <><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></>,
  moon: <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/>,
  sun: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></>,
  logout: <path d="M16 17l5-5-5-5M21 12H9M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>,
  chevrons: <path d="M7 15l5 5 5-5M7 9l5-5 5 5"/>,
};

type NavItem = [label: string, to: string, icon: keyof typeof icons, needs?: Capability];
/** `needs` mirrors the route guards in App.tsx: nobody sees a link they cannot open. */
const navGroups = (phone: boolean): { label?: string; items: NavItem[] }[] => [
  { items: [...(phone ? [['Today', '/today', 'today', 'stock.move'] satisfies NavItem] : []), ['Dashboard', '/dashboard', 'dashboard'], ['Stock', '/stock', 'stock'], ['Restock', '/restock', 'restock'], ['Stock out', '/scan/out', 'stockOut', 'stock.move'], ['Stock in', '/scan/in', 'stockIn', 'stock.move'], ['Counts', '/counts', 'counts'], ['Transfers', '/transfers', 'transfers'], ['To review', '/reviews', 'reviews', 'sites.all']] },
  { label: 'Catalog', items: [['Products', '/products', 'products'], ['Categories', '/categories', 'categories'], ['Lots', '/lots', 'batches']] },
  { label: 'Operations', items: [['Records', '/records', 'records'], ['Suppliers', '/suppliers', 'suppliers'], ['Sites', '/locations', 'locations', 'sites.all']] },
  { label: 'Insights', items: [['Reports', '/reports', 'reports', 'analytics.view'], ['Forecast', '/forecast', 'forecast', 'analytics.view']] },
  { label: 'Data', items: [[can('products.edit') ? 'Import/Export' : 'Export', '/import-export', 'importExport']] },
  { label: 'Admin', items: [[can('users.admins') ? 'Accounts' : 'Staff', '/users', 'users', 'users.staff'], ['Shared iPads', '/devices', 'devices', 'devices.manage'], ['Cabinet links', '/cabinet-links', 'links', 'products.edit'], ['Logs', '/logs', 'logs', 'logs.view'], ['System', '/system', 'system', 'system.view']] },
];
/** All there is on a shared device; the server refuses the rest there. */
const SHARED_LINKS = ['/today', '/stock', '/restock', '/scan/out', '/scan/in', '/counts', '/transfers', '/records'];

/** Pages with a camera or a Save bar where the + would be: no + there. */
const OWN_BUTTONS = /^\/(scan\/|transfers\/new$|products\/(new|\d+\/edit)$)/;

export default function AppLayout() {
  const user = getUser();
  const shared = isShared();
  const phone = usePhone();
  const { pathname } = useLocation();
  const [theme, setThemeState] = useState<'dark'|'light'>(() => {
    try { const saved = localStorage.getItem('invex_theme'); if (saved === 'light' || saved === 'dark') return saved; } catch {}
    return document.body.classList.contains('light') ? 'light' : 'dark';
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [noLocation, setNoLocation] = useState(() => needsLocation(user));
  const [askOpen, setAskOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [guide, setGuide] = useState(guideDue);
  useEffect(tellGuideSeen, []);
  const online = useOnline();
  const reviews = useLoad(() => (can('sites.all') && online ? apiJson('/reviews/count').then((r) => r.data.waiting as number) : Promise.resolve(null)), [pathname, online]);
  const recount = reviews.reload;
  const restock = useLoadRestock(!noLocation);
  useEffect(() => { window.addEventListener(REVIEWS_EVENT, recount); return () => window.removeEventListener(REVIEWS_EVENT, recount); }, [recount]);
  const { snapshot } = useSync();
  // Also after every sync: a send or a count of this device changes it.
  const transfers = useLoad(() => (can('transfers.move') && online && !noLocation ? apiJson('/transfers/count').then((r) => r.data.to_do as number) : Promise.resolve(null)), [pathname, online, noLocation, snapshot]);
  const recountTransfers = transfers.reload;
  useEffect(() => { window.addEventListener(TRANSFERS_EVENT, recountTransfers); return () => window.removeEventListener(TRANSFERS_EVENT, recountTransfers); }, [recountTransfers]);
  const badges: Record<string, [n: number | null, what: string]> = { '/transfers': [transfers.data, 'to do'], '/reviews': [reviews.data, 'waiting'], '/restock': [restock.toOrder, 'to order'] };
  const menuRef = useRef<HTMLDivElement>(null);
  const account = useRef<HTMLButtonElement>(null);
  const openMenu = useRef<HTMLButtonElement>(null);
  /** A dialog gives the focus back to what had it, and the menu it was opened from is gone by then; on a phone the sidebar too. */
  function openGuide() {
    (openMenu.current?.getClientRects().length ? openMenu : account).current?.focus();
    setMenuOpen(false); setMobileOpen(false); setGuide(true);
  }
  const groups = navGroups(phone).map((g) => ({ ...g, items: g.items.filter(([, to, , needs]) => (!needs || can(needs)) && (!shared || SHARED_LINKS.includes(to))) })).filter((g) => g.items.length);
  const links = groups.flatMap((g) => g.items);
  const barLink = (to: string): BarLink => { const [label, , icon] = links.find((l) => l[1] === to)!; return { to, label, icon: <Icon>{icons[icon]}</Icon> }; };
  const name = user?.device?.name || user?.full_name || user?.username || 'User';
  const initials = name.split(' ').map((n) => n[0]).join('').slice(0, 2).toUpperCase();

  useEffect(() => {
    const show = () => setNoLocation(true);
    window.addEventListener(NO_LOCATION_EVENT, show);
    return () => window.removeEventListener(NO_LOCATION_EVENT, show);
  }, []);

  useEffect(() => { document.body.classList.toggle('light', theme === 'light'); try { localStorage.setItem('invex_theme', theme); } catch {} }, [theme]);
  useEffect(() => { document.body.style.overflow = mobileOpen ? 'hidden' : ''; return () => { document.body.style.overflow = ''; }; }, [mobileOpen]);
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMobileOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mobileOpen]);
  // Account menu: closes on outside click, Escape, or navigation.
  useEffect(() => { setMenuOpen(false); endDetour(pathname); }, [pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setMenuOpen(false); } };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey, true); };
  }, [menuOpen]);
  // Ctrl+K / ⌘K opens and closes Ask Invex over any page; not behind the no-location pop-up.
  useEffect(() => {
    if (noLocation || shared) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setAskOpen((o) => !o); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [noLocation, shared]);
  return (
    <>
    <div className="min-h-screen flex" inert={noLocation}>
      <div className="mobile-topbar">
        {!phone && <button ref={openMenu} className="mobile-menu-btn" onClick={() => setMobileOpen(true)} aria-label="Open menu">
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 6h18M3 12h18M3 18h18"/></svg>
        </button>}
        <div className="mobile-brand"><img draggable={false} src="/icons/icon-192.png" alt="Invex" /><span aria-hidden="true">Invex</span></div>
        {!noLocation && <><SyncLabel onClick={() => setSyncOpen(true)} />{!shared && <AskTrigger onClick={() => setAskOpen(true)} />}</>}
      </div>
      <div className={`sidebar-overlay ${mobileOpen ? 'open' : ''}`} onClick={() => setMobileOpen(false)} aria-hidden="true" />
      <aside className={`sidebar ${mobileOpen ? 'mobile-open' : ''} ${menuOpen ? 'menu-open' : ''}`} inert={phone && !mobileOpen}>
        <div className="sidebar-header">
          <button className="mobile-close-btn" onClick={()=>setMobileOpen(false)} aria-label="Close menu"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
          <div className="logo-container"><img draggable={false} src="/icons/icon-192.png" alt="Invex Logo" className="logo-image" /><div className="logo-text-wrapper"><span className="logo-text">Invex</span></div></div>
        </div>
        <nav className="nav-menu" aria-label="Main">
          {groups.map((g, i) => (
            <div className="nav-group" key={g.label ?? i} role="group" aria-label={g.label}>
              {g.label && <div className="nav-section-label" aria-hidden="true">{g.label}</div>}
              {g.items.map(([label, to, icon]) => (
                <NavLink key={to} to={to} end title={label} onClick={() => setMobileOpen(false)} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
                  <Icon>{icons[icon]}</Icon><span className="nav-label">{label}</span>
                  {!!badges[to]?.[0] && <span className="nav-badge"><span className="sr-only">, </span>{badges[to][0]}<span className="sr-only"> {badges[to][1]}</span></span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer" ref={menuRef}>
          {menuOpen && (
            <div className="user-menu" role="menu" aria-label="Account">
              {!shared && <NavLink to="/profile" role="menuitem" className="user-menu-item" onClick={() => setMobileOpen(false)}><Icon>{icons.profile}</Icon><span>Profile</span></NavLink>}
              <button role="menuitem" className="user-menu-item" onClick={openGuide}><Icon>{icons.guide}</Icon><span>Guide</span></button>
              <button role="menuitem" className="user-menu-item" onClick={() => setThemeState(theme === 'dark' ? 'light' : 'dark')}>
                <Icon>{theme === 'dark' ? icons.sun : icons.moon}</Icon><span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
              </button>
              {canInstall() && <button role="menuitem" className="user-menu-item" onClick={() => { setMenuOpen(false); install(); }}><Icon>{icons.install}</Icon><span>Install Invex</span></button>}
              {!shared && <>
                <div className="user-menu-sep" />
                <button role="menuitem" className="user-menu-item danger" onClick={() => { setMenuOpen(false); setSigningOut(true); }}><Icon>{icons.logout}</Icon><span>Log out</span></button>
              </>}
            </div>
          )}
          <button ref={account} className="user-profile-card" aria-haspopup="menu" aria-expanded={menuOpen} aria-label={`Menu for ${name}`} onClick={() => setMenuOpen((o) => !o)}>
            <div className="user-avatar" aria-hidden="true">{initials}</div>
            <div className="user-info"><div className="user-name">{name}</div><div className="user-role">{shared ? user?.location_name : roleLabel(user?.role)}</div></div>
            <svg className="user-chevron" viewBox="0 0 24 24" aria-hidden="true">{icons.chevrons}</svg>
          </button>
        </div>
      </aside>
      {/* Pages stay unmounted while blocked, so nothing behind the pop-up calls the API. */}
      <main className="main-content">{noLocation ? null : <><SyncLabel onClick={() => setSyncOpen(true)} />{!shared && <><AskTrigger onClick={() => setAskOpen(true)} />{!phone && <NotificationsBell />}</>}<PageNotes /><HomeScreenNotice /><Restock value={restock}><Outlet /></Restock></>}</main>
    </div>
    <AskOverlay open={askOpen} onClose={() => setAskOpen(false)} />
    {guide && !noLocation && <Guide onClose={() => { setGuide(false); guideSeen(); }} />}
    {!noLocation && <EveningCheck busy={guide || askOpen || mobileOpen || menuOpen || OWN_BUTTONS.test(pathname)} />}
    {syncOpen && <SyncSheet onClose={() => setSyncOpen(false)} />}
    {noLocation && !signingOut && <NoLocationDialog onSignOut={() => setSigningOut(true)} />}
    {signingOut && <SignOutDialog onClose={() => setSigningOut(false)} />}
    {!noLocation && phone && <BottomBar start={barLink(can('stock.move') ? '/today' : '/dashboard')} stock={barLink('/stock')} last={shared ? barLink('/records') : undefined}
      waiting={(transfers.data ?? 0) + (reviews.data ?? 0)} menuOpen={mobileOpen} menuButton={openMenu} onMenu={() => setMobileOpen(true)} />}
    {!noLocation && phone && pathname.startsWith('/scan/') && <ModeBar />}
    {!noLocation && !phone && can('stock.move') && !OWN_BUTTONS.test(pathname) && <PlusButton />}
    <UpdateBar />
    </>
  );
}
