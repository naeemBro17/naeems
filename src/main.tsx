import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { unstable_HistoryRouter as HistoryRouter } from 'react-router-dom';
import App from './App';
import { appHistory } from './lib/appHistory';
import { pageForPath, preloadShopPages } from './lib/routePages';
import { trackInputModality } from './lib/inputModality';
import { dropOtherVersions } from './lib/swrCache';
import { prunePlaces } from './lib/placeMemory';
import { installChunkReload } from './lib/chunkReload';
import { captureArrival } from './lib/push';
import './styles/tokens.css';
import './styles/app.css';
import './styles/orderTracking.css';
import './styles/batch51.css';
import './styles/wishlist.css';
import './styles/batch52.css';
import './styles/batch60.css';
import './styles/batch64.css';
import './styles/batch65.css';
import './styles/batch66.css';
import './styles/fix74-5.css';
import './styles/fix74-6.css';
import './styles/batch75-1.css';
import './styles/orderStatus.css';
// Fix 91: FOLLOW US in the shop footer.
import './styles/fix91-footer.css';
// Fix 149: the Delivery Details page (all under .dd).
import './styles/fix149-delivery.css';
// Fix 175: the Messenger invitation, the glass question, the login sheet.
import './styles/fix175.css';
// Fix 72.1: last, after app.css (App.tsx's own stylesheets load before it).
import './styles/fix72-1.css';

// Fix 174: a tapped notification or "Open in Chrome": read what came with the
// address and take it out again before anything else sees it.
captureArrival();

// Batch 62: saved screen copies from another app version are removed.
dropOtherVersions();

// Fix 97: remembered places older than 3 hours (or past the newest 80) go.
prunePlaces();

// Fix 101: a code file from the previous version that is gone after a new
// deploy (admin and PDF code are no longer pre-downloaded) reloads the page
// once instead of breaking the screen.
installChunkReload();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root not found');
}

// Hands scroll position on Back/Forward entirely to the app instead of the
// browser's own guess — in an SPA, the browser decides that BEFORE React
// has rendered the new page's real content, so its restored position and
// React's actual layout routinely disagree and visibly fight each other
// (see reports/batch-18.txt Part 6). lib/appHistory.ts saves each entry's
// position as it's left, and PageTransition's ScrollRestorer puts it back
// before the returned-to page's first frame paints.
if ('scrollRestoration' in window.history) {
  window.history.scrollRestoration = 'manual';
}

// Batch 34 Part 5: keyboard or finger — decides whether focus rings show.
trackInputModality();

// Batch 29 Part 7: a direct visit to a page's link starts that page's own
// file downloading right away, alongside the main one, instead of after it.
void pageForPath(window.location.pathname)
  ?.preload()
  .catch(() => undefined);

// Batch 33: the old photo cache could hold broken answers it could not see
// (see vite.config.ts) — the worker now uses a new one, so drop the old.
if (typeof caches !== 'undefined') {
  void caches.delete('supabase-storage-images').catch(() => undefined);
}

createRoot(rootElement).render(
  <StrictMode>
    {/* Same as BrowserRouter, but on a history object this app owns — see
        lib/appHistory.ts for why every Back has to pass through it first. */}
    <HistoryRouter history={appHistory}>
      <App />
    </HistoryRouter>
  </StrictMode>
);

// Then, once the first page is up and the phone is idle, the other shop
// pages (product page first) so every tap opens at once.
preloadShopPages();

// Batch 31 Part 7: the offline helper (service worker) and quick, safe app
// updates — registered after the page has loaded, never before first paint.
const startUpdates = () =>
  void import('./lib/appUpdateStart')
    .then(({ startAppUpdates }) => startAppUpdates((onChange) => appHistory.listen(() => onChange())))
    .catch(() => undefined);
if (document.readyState === 'complete') startUpdates();
else window.addEventListener('load', startUpdates, { once: true });
