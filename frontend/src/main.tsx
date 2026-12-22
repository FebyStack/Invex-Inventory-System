import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './index.css';
import App from './App';
import { installFormErrors } from '@/lib/formErrors';
import { startOffline } from '@/lib/offline/sync';
import { startUpdates } from '@/lib/offline/updates';

installFormErrors();
startOffline();
startUpdates().catch(() => {}); // blocked or not supported: the app then needs a connection to open

// Added from here, not in index.html: there a slow or missing connection would hold back the whole page.
const fonts = document.createElement('link');
fonts.rel = 'stylesheet';
fonts.href = 'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500&display=swap';
document.head.append(fonts);

// Before the first paint, so the loading and sign-in screens use the chosen theme too.
try { document.body.classList.toggle('light', localStorage.getItem('invex_theme') === 'light'); } catch { /* storage blocked: dark */ }

document.addEventListener('dragstart', (event) => {
  if (event.target instanceof HTMLImageElement) event.preventDefault();
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>,
);
