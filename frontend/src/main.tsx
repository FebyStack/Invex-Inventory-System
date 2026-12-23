import React from 'react';
import ReactDOM from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import './index.css';
import App from './App';
import { installFormErrors } from '@/lib/formErrors';
import { startOffline } from '@/lib/offline/sync';
import { startUpdates } from '@/lib/offline/updates';

const root = document.getElementById('root');
if (!root) throw new Error('This browser is too old for Invex.'); // old.js says so on the page

installFormErrors();
startOffline();
startUpdates().catch(() => {}); // blocked or not supported: the app then needs a connection to open

// Before the first paint, so the loading and sign-in screens use the chosen theme too.
try { document.body.classList.toggle('light', localStorage.getItem('invex_theme') === 'light'); } catch { /* storage blocked: dark */ }

document.addEventListener('dragstart', (event) => {
  if (event.target instanceof HTMLImageElement) event.preventDefault();
});

// This kind of router lets a form ask before it is left (useBlocker). The routes themselves are in App.
const router = createBrowserRouter([{ path: '*', element: <App /> }]);
// Somebody pressed a notification: the service worker hands its link to the page that is open.
navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.link) void router.navigate(e.data.link); });

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <RouterProvider router={router} />
  </React.StrictMode>,
);
