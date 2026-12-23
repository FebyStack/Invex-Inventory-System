import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './index.css';
import App from './App';
import { installFormErrors } from '@/lib/formErrors';

installFormErrors();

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
