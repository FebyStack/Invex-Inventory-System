import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { clearSession, getUser, needsLocation } from '@/lib/session';
import { apiFetch, NO_LOCATION_EVENT } from '@/lib/api';
import { useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/Modal';
import NoLocationDialog from '@/components/NoLocationDialog';
import NotificationsBell from '@/components/NotificationsBell';
import AskOverlay, { AskTrigger } from '@/components/AskOverlay';

const nav = [
  ['Dashboard','/dashboard','M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z'],
  ['Products','/products','M21 16.5c0 .38-.21.71-.53.88l-7.9 4.44c-.16.12-.36.18-.57.18-.21 0-.41-.06-.57-.18l-7.9-4.44A.991.991 0 0 1 3 16.5v-9c0-.38.21-.71.53-.88l7.9-4.44c.16-.12.36-.18.57-.18.21 0 .41.06.57.18l7.9 4.44c.32.17.53.5.53.88v9z'],
  ['Categories','/categories','M21.41 11.58l-9-9C12.05 2.22 11.55 2 11 2H4c-1.1 0-2 .9-2 2v7c0 .55.22 1.05.59 1.42l9 9c.36.36.86.58 1.41.58.55 0 1.05-.22 1.41-.59l7-7c.37-.36.59-.86.59-1.41 0-.55-.23-1.06-.59-1.42zM5.5 7C4.67 7 4 6.33 4 5.5S4.67 4 5.5 4 7 4.67 7 5.5 6.33 7 5.5 7z'],
  ['Suppliers','/suppliers','M20 8h-3V4H3c-1.1 0-2 .9-2 2v11h2c0 1.66 1.34 3 3 3s3-1.34 3-3h6c0 1.66 1.34 3 3 3s3-1.34 3-3h2v-5l-3-4zM6 18.5c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm12 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm-1.5-8.5l1.96 2.5H17V10h-.5z'],
  ['Locations','/locations','M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z'],
  ['Batches','/batches','M19 3h-1V1h-2v2H8V1H6v2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V8h14v11z'],
  ['Orders','/orders','M16 11V7l5 5-5 5v-4H8v-2h8zM8 13v4l-5-5 5-5v4h8v2H8z'],
  ['Adjustments','/adjustments','M12 2L2 22h20L12 2zm0 3.8l7.2 14.2H4.8L12 5.8zM11 10h2v5h-2v-5zm0 6h2v2h-2v-2z'],
  ['Reports','/reports','M5 9.2h3V19H5zM10.6 5h2.8v14h-2.8zm5.6 8H19v6h-2.8z'],
  ['Forecast','/forecast','M3 17l6-6 4 4 8-8v4h2V3h-8v2h4l-6 6-4-4-8 8z'],
  ['Import/Export','/import-export','M9 16h6v-6h4l-7-7-7 7h4zm-4 2h14v2H5z'],
] as const;

export default function AppLayout() {
  const user = getUser();
  const navigate = useNavigate();
  const [theme, setThemeState] = useState<'dark'|'light'>(() => (document.body.classList.contains('light') ? 'light' : 'dark'));
  const [mobileOpen, setMobileOpen] = useState(false);
  const [noLocation, setNoLocation] = useState(() => needsLocation(user));
  const [askOpen, setAskOpen] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const isAdmin = user?.role === 'super_admin';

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
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 6h18M3 12h18M3 18h18"/></svg>
        </button>
        <div className="mobile-brand"><img draggable={false} src="/assets/logo.png" alt="Invex" /><span>Invex</span></div>
        {!noLocation && <AskTrigger onClick={() => setAskOpen(true)} />}
      </div>
      <div className={`sidebar-overlay ${mobileOpen ? 'open' : ''}`} onClick={() => setMobileOpen(false)} aria-hidden="true" />
      <aside className={`sidebar ${mobileOpen ? 'mobile-open' : ''}`} onMouseEnter={() => setExpanded(true)} onMouseLeave={() => setExpanded(false)}>
        <div className="sidebar-header">
          <button className="mobile-close-btn" onClick={()=>setMobileOpen(false)} aria-label="Close menu"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
          <div className="logo-container"><img draggable={false} src="/assets/logo.png" alt="Invex Logo" className="logo-image" /><div className="logo-text-wrapper"><span className="logo-text">Invex</span><span className="logo-subtitle">Inventory</span></div></div>
        </div>
        <nav className="nav-menu">
          {nav.map(([label,to,d]) => (
            <NavLink key={to} to={to} onClick={()=>setMobileOpen(false)} className={({isActive})=>`nav-item ${isActive?'active':''}`}>
              <svg viewBox="0 0 24 24"><path d={d}/></svg><span className="nav-label">{label}</span>
            </NavLink>
          ))}
          {isAdmin && <><div className="nav-divider" /><div className="nav-section-label">ADMIN</div>
            <NavLink to="/users" onClick={()=>setMobileOpen(false)} className={({isActive})=>`nav-item ${isActive?'active':''}`}><svg viewBox="0 0 24 24"><path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5z"/></svg><span className="nav-label">Users</span><span className="admin-pill">ADMIN</span></NavLink>
            <NavLink to="/activity-log" onClick={()=>setMobileOpen(false)} className={({isActive})=>`nav-item ${isActive?'active':''}`}><svg viewBox="0 0 24 24"><path d="M13 3a9 9 0 1 0 9 9h-2a7 7 0 1 1-7-7V3zm-1 5v5l4 2 .75-1.23L13.5 12V8H12z"/></svg><span className="nav-label">Activity Log</span><span className="admin-pill">ADMIN</span></NavLink>
            <NavLink to="/audit-logs" onClick={()=>setMobileOpen(false)} className={({isActive})=>`nav-item ${isActive?'active':''}`}><svg viewBox="0 0 24 24"><path d="M13 3a9 9 0 1 0 9 9h-2a7 7 0 1 1-7-7V3zm-1 5v5l4 2 .75-1.23L13.5 12V8H12z"/></svg><span className="nav-label">Audit Logs</span><span className="admin-pill">ADMIN</span></NavLink>
          </>}
        </nav>
        <div className="theme-toggle">
          <button data-theme="dark" className={theme==='dark'?'active':''} onClick={()=>setThemeState('dark')}><svg viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg><span className="toggle-label">Dark</span></button>
          <button data-theme="light" className={theme==='light'?'active':''} onClick={()=>setThemeState('light')}><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg><span className="toggle-label">Light</span></button>
        </div>
        <div className="sidebar-footer">
          <div className="nav-divider" style={{margin:0,width:'100%'}} />
          <NavLink to="/profile" onClick={()=>setMobileOpen(false)} className="user-profile-card" style={{textDecoration:'none',color:'inherit'}}>
            <div className="user-avatar">{(user?.full_name||user?.username||'--').split(' ').map(n=>n[0]).join('').slice(0,2).toUpperCase()}</div>
            <div className="user-info"><div className="user-name">{user?.full_name||user?.username||'User'}</div><div className="user-role">{(user?.role||'staff').replace(/_/g,' ')}</div></div>
          </NavLink>
          <button className="logout-btn" onClick={() => setConfirmLogout(true)}><svg viewBox="0 0 24 24"><path d="M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z"/></svg><span>Logout</span></button>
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
    </>
  );
}
