import { lazy, Suspense, useEffect } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAppNavigate } from './hooks/useAppNavigate';
import { BottomNav } from './components/viewer/BottomNav';
import { GlassCartButton } from './components/viewer/GlassCartButton';
import { SideCart } from './components/viewer/SideCart';
import { CartUndoToast } from './components/viewer/CartUndoToast';
import { ThemeProvider } from './contexts/ThemeContext';
import { AuthProvider } from './contexts/AuthContext';
import { CustomerOrderNotePopup } from './components/orders/OrderNotePopup';
import { WinterPopup } from './components/campaign/WinterPopup';
import { FreeDeliveryFloat } from './components/campaign/FreeDelivery';
import { ProductProvider } from './contexts/ProductContext';
import { CampaignProvider } from './contexts/CampaignContext';
import { AdminEditProvider } from './contexts/AdminEditContext';
import { CartProvider } from './contexts/CartContext';
import { WishlistProvider } from './contexts/WishlistContext';
import { WishlistLoginSheet, WishlistToast } from './components/viewer/Wishlist';
import { CheckoutStateProvider } from './features/checkout/useCheckoutState';
import { ToastContainer } from './components/shared/ToastContainer';
import { AnalyticsTracker } from './components/shared/AnalyticsTracker';
import { ProtectedRoute } from './components/shared/ProtectedRoute';
import { ShopDownGate } from './components/shared/ShopDown';
import { InAppBrowserBar } from './components/shared/InAppBrowserBar';
import { GuestOrderClaim } from './components/shared/GuestOrderClaim';
import { PushTracker } from './components/push/PushTracker';
import { AppOffersAsk } from './components/push/AppOffersAsk';
import { InAppInvite } from './components/shared/InAppInvite';
import { CartArrival } from './components/shared/CartArrival';
import { PageTransition } from './components/shared/PageTransition';
import { ResumeLocation } from './components/shared/ResumeLocation';
import { ViewerPage } from './pages/ViewerPage';
import { HomePage } from './pages/HomePage';
import { showsBottomNav, shopRedirectFor, type NavTab } from './lib/bottomNav';
import {
  SearchPage,
  ProductDetailPage,
  ContactExpertPage,
  BookingPage,
  BrandsPage,
  BrandPage,
  CartPage,
  DeliveryDetailsPage,
  OrderSummaryPage,
  OrderSuccessPage,
  AdminAccessPage,
  WholesalerAccessPage,
  AccountPage,
  WishlistPage,
  ComboPage,
  OrdersListPage,
  OrderDetailPage,
  BalancePage,
  WalletPage,
  MySkinPage,
  NotificationsPage,
  NotFoundPage,
  ReturnPolicyPage,
  DeliveryPolicyPage,
  TermsPage,
  PrivacyPolicyPage,
  AboutPage,
  CampaignPage,
} from './lib/routePages';
import { forgetScroll } from './lib/scrollMemory';
import { rememberShopPage } from './lib/loginReturn';
import { useToast } from './hooks/useToast';
import { consumeUpdatedFlag } from './lib/appUpdate';
import './styles/batch70.css';
import './styles/batch71.css';
import './styles/batch72.css';
import './styles/batch78.css';
import './styles/fix167-shop.css';
import './styles/fix174.css';
import './styles/fix174-home.css';
import './styles/fix176.css';
import './styles/fix181.css';

// Admin panel (product editor, CSV import, image editors, banner/bento
// editors, etc.) is the single biggest chunk of this app's JS — a customer
// who never opens /admin should never have to download it (Batch 15 audit /
// Batch 19 Part 1). React.lazy splits it into its own file, fetched only
// when someone actually navigates to /admin.
const AdminPage = lazy(() => import('./pages/AdminPage').then((m) => ({ default: m.AdminPage })));

/**
 * Shown only while a page's file is still downloading — the plain page
 * background, no spinner (Batch 29 Part 7). In-app navigation waits for the
 * file first (lib/routePages.tsx whenRouteReady), so this mostly appears on
 * a direct visit to a page's link, for a moment.
 */
function RouteFallback() {
  return <div className="route-fallback" aria-hidden="true" />;
}

/** Batch 31 Part 7: one quiet "Updated" after the app switched to a new
 *  version (src/lib/appUpdate.ts). */
function AppUpdatedToast() {
  const { showToast } = useToast();
  useEffect(() => {
    if (consumeUpdatedFlag()) showToast('Updated');
  }, [showToast]);
  return null;
}

function AdminPageFallback() {
  return (
    <div className="full-screen-center" aria-label="Loading admin panel">
      <span className="spinner spinner--large" aria-hidden="true" />
    </div>
  );
}

/**
 * Rendered as a sibling of PageTransition, not inside it — a `transform`
 * applied to an ancestor breaks a `position: fixed` descendant's containing
 * block (a standard CSS behaviour), which used to make this bar vanish or
 * jump for the ~350ms a "deeper" slide played (reports/fix-animation-audit.txt
 * "found along the way" #1; reports/batch-21.txt Part 1, point 6).
 *
 * Batch 71: the floating bar on Home, Shop, Search, Brands and a brand page
 * (lib/bottomNav.ts). Tapping the tab you are on (Home or Shop) goes back
 * to the top.
 */
function GlobalBottomNav() {
  const location = useLocation();
  const navigate = useAppNavigate();
  const active: NavTab | null = showsBottomNav(location.pathname);
  if (active === null) return null;
  return (
    <BottomNav
      activeTab={active}
      onTop={() => {
        // Back to the top, and forget the old spot so nothing (a reload, a
        // later Back) can jump down to it again.
        forgetScroll(location.key);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }}
      onAccount={() => navigate('/account', { state: { from: `${location.pathname}${location.search}` } })}
    />
  );
}

/** Batch 71: an old link to the grid (/?cat=..., /?brand=...) opens /shop
 *  with the same query, replacing the history entry. */
function HomeRoute() {
  const location = useLocation();
  const target = shopRedirectFor(location.search);
  if (target !== null) return <Navigate to={target} replace />;
  return <HomePage />;
}

/** Batch 47: remembers the last shop page, so logging in from the account
 *  page returns there. */
function LoginReturnTracker() {
  const location = useLocation();
  useEffect(() => {
    rememberShopPage(`${location.pathname}${location.search}`);
  }, [location.pathname, location.search]);
  return null;
}

export default function App() {
  return (
    <ThemeProvider>
      <ToastContainer>
        {/* Fix 97: back to the last place after the phone dropped the app. */}
        <ResumeLocation />
        <AppUpdatedToast />
        <AuthProvider>
          <ProductProvider>
            <CampaignProvider>
            <CartProvider>
              <WishlistProvider>
              <CheckoutStateProvider>
                <AdminEditProvider>
                  {/* Batch 40 Part 3: a calm "shop is being updated" page
                      while the database can't be reached. */}
                  <ShopDownGate>
                    <AnalyticsTracker />
                    <LoginReturnTracker />
                    {/* Fix 170: a visitor's orders join the account on login. */}
                    <GuestOrderClaim />
                    {/* Batch 52 Part 4: only inside Facebook / Messenger / Instagram. */}
                    <InAppBrowserBar />
                    <InAppInvite />
                    {/* Fix 175: the cart that came along from Messenger. */}
                    <CartArrival />
                    {/* Fix 174: this phone's notifications, kept right quietly. */}
                    <PushTracker />
                    <PageTransition>
                      <Suspense fallback={<RouteFallback />}>
                        <Routes>
                          <Route path="/" element={<HomeRoute />} />
                          {/* Batch 71: the product grid (was Home). */}
                          <Route path="/shop" element={<ViewerPage />} />
                          <Route path="/search" element={<SearchPage />} />
                          {/* Slug-based; the page also resolves a legacy SKU in this slot. */}
                          <Route path="/product/:slug" element={<ProductDetailPage />} />
                          <Route path="/contact" element={<ContactExpertPage />} />
                          {/* Fix 176: the Orb asks, writes, opens WhatsApp. */}
                          <Route path="/book" element={<BookingPage />} />
                          {/* Brands — Batch 26. */}
                          <Route path="/brands" element={<BrandsPage />} />
                          <Route path="/brand/:slug" element={<BrandPage />} />
                          {/* Policy/trust pages — Batch 19 Part 4. /privacy is
                              already registered with Google for login, must stay
                              exactly this path. */}
                          <Route path="/return-policy" element={<ReturnPolicyPage />} />
                          <Route path="/delivery" element={<DeliveryPolicyPage />} />
                          <Route path="/terms" element={<TermsPage />} />
                          <Route path="/privacy" element={<PrivacyPolicyPage />} />
                          <Route path="/about" element={<AboutPage />} />
                          <Route path="/account" element={<AccountPage />} />
                          {/* Batch 51: the customer's saved products. */}
                          <Route path="/wishlist" element={<WishlistPage />} />
                          {/* Batch 52: a combo Naeem shared (only people with the link). */}
                          <Route path="/c/:code" element={<ComboPage />} />
                          {/* Batch 66: a live campaign (timed sale). */}
                          <Route path="/campaign/:slug" element={<CampaignPage />} />
                          <Route path="/orders" element={<OrdersListPage />} />
                          {/* Batch 60: My Wallet (signed-in customers; others go to /account). */}
                          <Route path="/wallet" element={<WalletPage />} />
                          {/* Batch 72: My skin (signed-in customers; others go to /account). */}
                          <Route path="/my-skin" element={<MySkinPage />} />
                          {/* Fix 174: this phone's notification settings (no login needed). */}
                          <Route path="/notifications" element={<NotificationsPage />} />
                          <Route path="/orders/:orderId" element={<OrderDetailPage />} />
                          {/* Fix 94: the due reminder's link (every unpaid order of one customer). */}
                          <Route path="/balance/:token" element={<BalancePage />} />
                          {/* Cart & checkout flow — see src/features/checkout. */}
                          <Route path="/cart" element={<CartPage />} />
                          <Route path="/checkout/delivery" element={<DeliveryDetailsPage />} />
                          <Route path="/checkout/summary" element={<OrderSummaryPage />} />
                          <Route path="/checkout/success" element={<OrderSuccessPage />} />
                          {/* Unlisted sign-in routes — never linked from the public UI. */}
                          <Route path="/admin-access" element={<AdminAccessPage />} />
                          <Route path="/wholesaler-access" element={<WholesalerAccessPage />} />
                          {/* /admin and its pages (Batch 32: /admin/orders/new, …). */}
                          <Route
                            path="/admin/*"
                            element={
                              <ProtectedRoute>
                                <Suspense fallback={<AdminPageFallback />}>
                                  <AdminPage />
                                </Suspense>
                              </ProtectedRoute>
                            }
                          />
                          <Route path="*" element={<NotFoundPage />} />
                        </Routes>
                      </Suspense>
                    </PageTransition>
                    <GlobalBottomNav />
                    <GlassCartButton />
                    {/* Batch 70: the side cart, outside the animated page too. */}
                    <SideCart />
                    <CartUndoToast />
                    {/* Batch 78: the campaign's free delivery bar (only while it applies). */}
                    <FreeDeliveryFloat />
                    <WishlistToast />
                    <WishlistLoginSheet />
                    {/* Batch 65: a note about her order, once per app load. */}
                    <CustomerOrderNotePopup />
                    {/* Fix 74.5: the Winter campaign pop-up, once per campaign. */}
                    <WinterPopup />
                    {/* Fix 175: the installed app asks about offers, twice at most. */}
                    <AppOffersAsk />
                  </ShopDownGate>
                </AdminEditProvider>
              </CheckoutStateProvider>
              </WishlistProvider>
            </CartProvider>
            </CampaignProvider>
          </ProductProvider>
        </AuthProvider>
      </ToastContainer>
    </ThemeProvider>
  );
}
