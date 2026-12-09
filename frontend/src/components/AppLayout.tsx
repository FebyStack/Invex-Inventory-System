import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { clearSession, getUser, isSuperAdmin, needsLocation } from '@/lib/session';
import { apiFetch, NO_LOCATION_EVENT } from '@/lib/api';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ConfirmDialog } from '@/components/Modal';
import NoLocationDialog from '@/components/NoLocationDialog';
import NotificationsBell from '@/components/NotificationsBell';
import { Toaster } from '@/components/Toast';
import AskOverlay, { AskTrigger } from '@/components/AskOverlay';

/** One outline icon family (Lucide paths, 24px grid, stroke drawn by sidebar.css). */
const Icon = ({ children }: { children: ReactNode }) => <svg viewBox="0 0 24 24" aria-hidden="true">{children}</svg>;
const icons = {
  dashboard: <><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></>,
  products: <><path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/><path d="M12 22V12M3.3 7l8.7 5 8.7-5M7.5 4.27l9 5.15"/></>,
  categories: <><path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r="1"/></>,
  batches: <><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M22 17.65l-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65M22 12.65l-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/></>,
  orders: <><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M12 11h4M12 16h4M8 11h.01M8 16h.01"/></>,
  adjustments: <path d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4"/>,
  suppliers: <><path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2M15 18H9M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/></>,
  locations: <><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/></>,
  reports: <path d="M3 3v16a2 2 0 0 0 2 2h16M18 17V9M13 17V5M8 17v-3"/>,
  forecast: <path d="M22 7l-8.5 8.5-5-5L2 17M16 7h6v6"/>,
  importExport: <path d="M21 16l-4 4-4-4M17 20V4M3 8l4-4 4 4M7 4v16"/>,
  users: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/><circle cx="9" cy="7" r="4"/></>,
  logs: <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2"/>,
  profile: <><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></>,
  moon: <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/>,
  sun: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></>,
  logout: <path d="M16 17l5-5-5-5M21 12H9M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>,
  chevrons: <path d="M7 15l5 5 5-5M7 9l5-5 5 5"/>,
};

type NavGroup = { label?: string; adminOnly?: boolean; items: [label: string, to: string, icon: keyof typeof icons][] };
/** Same list for every role; `adminOnly` groups mirror the super_admin-only routes in App.tsx. */
const groups: NavGroup[] = [
  { items: [['Dashboard', '/dashboard', 'dashboard']] },
  { label: 'Catalog', items: [['Products', '/products', 'products'], ['Categories', '/categories', 'categories'], ['Batches', '/batches', 'batches']] },
  { label: 'Operations', items: [['Orders', '/orders', 'orders'], ['Adjustments', '/adjustments', 'adjustments'], ['Suppliers', '/suppliers', 'suppliers'], ['Locations', '/locations', 'locations']] },
  { label: 'Insights', items: [['Reports', '/reports', 'reports'], ['Forecast', '/forecast', 'forecast']] },
  { label: 'Data', items: [['Import/Export', '/import-export', 'importExport']] },
  { label: 'Admin', adminOnly: true, items: [['Users', '/users', 'users'], ['Logs', '/logs', 'logs']] },
];

export default function AppLayout() {
  const user = getUser();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [theme, setThemeState] = useState<'dark'|'light'>(() => {
    try { const saved = localStorage.getItem('invex_theme'); if (saved === 'light' || saved === 'dark') return saved; } catch {}
    return document.body.classList.contains('light') ? 'light' : 'dark';
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [noLocation, setNoLocation] = useState(() => needsLocation(user));
  const [askOpen, setAskOpen] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const isAdmin = isSuperAdmin(user);
  const name = user?.full_name || user?.username || 'User';
  const initials = (user?.full_name || user?.username || '--').split(' ').map((n) => n[0]).join('').slice(0, 2).toUpperCase();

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
  useEffect(() => { setMenuOpen(false); }, [pathname]);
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
    if (noLocation) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setAskOpen((o) => !o); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [noLocation]);
  // While the sidebar is hovered open, `body.sidebar-expanded` makes the page give it room (style.css), as the old
  // sidebar.js did, instead of the sidebar covering the content. Cleared when the layout goes away (sign-out).
  const setExpanded = (on: boolean) => document.body.classList.toggle('sidebar-expanded', on);
  useEffect(() => () => { document.body.classList.remove('sidebar-expanded'); }, []);

  async function logout() {
    try { await apiFetch('/auth/logout', { method:'POST' }); } catch {}
    clearSession();
    navigate('/login');
  }

  return (
    <>
    <div className="min-h-screen flex" inert={noLocation}>
      <div className="mobile-topbar">
        <button className="mobile-menu-btn" onClick={() => setMobileOpen(true)} aria-label="Open menu">
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 6h18M3 12h18M3 18h18"/></svg>
        </button>
        <div className="mobile-brand"><img draggable={false} src="/assets/logo.png" alt="Invex" /><span>Invex</span></div>
        {!noLocation && <AskTrigger onClick={() => setAskOpen(true)} />}
      </div>
      <div className={`sidebar-overlay ${mobileOpen ? 'open' : ''}`} onClick={() => setMobileOpen(false)} aria-hidden="true" />
      <aside className={`sidebar ${mobileOpen ? 'mobile-open' : ''} ${menuOpen ? 'menu-open' : ''}`} onMouseEnter={() => setExpanded(true)} onMouseLeave={() => { setExpanded(false); setMenuOpen(false); }}>
        <div className="sidebar-header">
          <button className="mobile-close-btn" onClick={()=>setMobileOpen(false)} aria-label="Close menu"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
          <div className="logo-container"><img draggable={false} src="/assets/logo.png" alt="Invex Logo" className="logo-image" /><div className="logo-text-wrapper"><span className="logo-text">Invex</span></div></div>
        </div>
        <nav className="nav-menu" aria-label="Main">
          {groups.filter((g) => !g.adminOnly || isAdmin).map((g, i) => (
            <div className="nav-group" key={g.label ?? i} role="group" aria-label={g.label}>
              {g.label && <div className="nav-section-label" aria-hidden="true">{g.label}</div>}
              {g.items.map(([label, to, icon]) => (
                <NavLink key={to} to={to} title={label} onClick={() => setMobileOpen(false)} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
                  <Icon>{icons[icon]}</Icon><span className="nav-label">{label}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer" ref={menuRef}>
          {menuOpen && (
            <div className="user-menu" role="menu" aria-label="Account">
              <NavLink to="/profile" role="menuitem" className="user-menu-item" onClick={() => setMobileOpen(false)}><Icon>{icons.profile}</Icon><span>Profile</span></NavLink>
              <button role="menuitem" className="user-menu-item" onClick={() => setThemeState(theme === 'dark' ? 'light' : 'dark')}>
                <Icon>{theme === 'dark' ? icons.sun : icons.moon}</Icon><span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
              </button>
              <div className="user-menu-sep" />
              <button role="menuitem" className="user-menu-item danger" onClick={() => { setMenuOpen(false); setConfirmLogout(true); }}><Icon>{icons.logout}</Icon><span>Log out</span></button>
            </div>
          )}
          <button className="user-profile-card" aria-haspopup="menu" aria-expanded={menuOpen} aria-label={`Account menu for ${name}`} onClick={() => setMenuOpen((o) => !o)}>
            <div className="user-avatar" aria-hidden="true">{initials}</div>
            <div className="user-info"><div className="user-name">{name}</div><div className="user-role">{(user?.role || 'staff').replace(/_/g, ' ')}</div></div>
            <svg className="user-chevron" viewBox="0 0 24 24" aria-hidden="true">{icons.chevrons}</svg>
          </button>
        </div>
      </aside>
      {/* Pages stay unmounted while blocked, so nothing behind the pop-up calls the API. */}
      <main className="main-content">{noLocation ? null : <><AskTrigger onClick={() => setAskOpen(true)} /><NotificationsBell /><Outlet /></>}</main>
    </div>
    <AskOverlay open={askOpen} onClose={() => setAskOpen(false)} />
    {confirmLogout && (
      <ConfirmDialog
        title="Log out"
        text="Are you sure you want to log out? You'll need to sign in again to access Invex."
        confirmLabel="Log out"
        danger
        onConfirm={logout}
        onClose={() => setConfirmLogout(false)}
      />
    )}
    {noLocation && <NoLocationDialog onSignOut={logout} />}
    <Toaster />
    </>
  );
}
