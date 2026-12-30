import { useEffect, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { dhakaToday, fetchLots, fetchMissingBuyingPrices, fetchShortfalls, lotTotals } from '../../../lib/inventory/api';
import { fetchSummary } from '../../../lib/money/api';
import { moneyText } from '../../../lib/money/format';
import { fetchSuppliersData } from '../../../lib/suppliers/api';
import { summarise, totalOwed } from '../../../lib/suppliers/summary';
import { useAuth } from '../../../contexts/AuthContext';
import type { LotSummary } from '../../../lib/inventory/types';
import type { LoadState } from '../../../lib/payouts';
import { takaWhole, takaExact } from '../../../lib/payouts';
import { useProducts } from '../../../contexts/ProductContext';
import { AdminPageHeader, EmptyState, SkeletonRows } from '../ui/AdminUi';
import { useInvNav } from './invNav';
import { LotForm } from './LotForm';
import { LotDetailView } from './LotDetailView';
import { CompareView } from './CompareView';
import { OpeningStockView } from './OpeningStockView';
import { ShortfallsView } from './ShortfallsView';
import { SalesProfitView } from './SalesProfitView';
import { ModeView } from './ModeView';
import { OffersView } from './OffersView';
import { BuyingListView } from './BuyingListView';
import { StockCheckView } from './StockCheckView';
import { BuyingPricesView } from './BuyingPricesView';
import { AdminIcon } from '../ui/AdminIcon';
import { formatLotDate } from './invFormat';
import '../../../styles/adminInventory.css';
import '../../../styles/fix95-lot.css';
import { useScreenCopy } from '../../../hooks/useScreenCopy';
import { savePageScrollNow, usePersistedState, useRememberPageScroll } from '../../../hooks/useRememberPlace';

/**
 * Admin → Inventory (Batch 38; Batch 39: sales from lots, Sold without
 * stock, Sales profit, the Inventory mode switch). Only "View profit & costs" opens it, and
 * the database shows these numbers to nobody else. Plain screens on
 * purpose: correct numbers first, design later.
 */
export function InventoryTab() {
  const { view, lotId, open, back, href } = useInvNav();
  // Batch 62: Edit product's "+ Add a lot" opens New lot with that product
  // (or option) already added: ?add=<productId>[:<variantId>].
  const [searchParams] = useSearchParams();
  const addKey = searchParams.get('add');

  if (view === 'new') return <LotForm lotId={null} addKey={addKey} onBack={back} onSaved={(id) => open('lot', id, { replace: true })} />;
  if (view === 'edit' && lotId) return <LotForm lotId={lotId} onBack={back} onSaved={(id) => open('lot', id, { replace: true })} />;
  if (view === 'lot' && lotId) return <LotDetailView key={lotId} lotId={lotId} onBack={back} onEdit={() => open('edit', lotId)} onDeleted={() => open('home', undefined, { replace: true })} />;
  if (view === 'compare') return <CompareView onBack={back} />;
  if (view === 'opening') return <OpeningStockView onBack={back} onOpenLot={(id) => open('lot', id)} />;
  if (view === 'shortfalls') return <ShortfallsView onBack={back} />;
  if (view === 'profit') return <SalesProfitView onBack={back} />;
  if (view === 'mode') return <ModeView onBack={back} />;
  if (view === 'offers') return <OffersView onBack={back} />;
  if (view === 'buying') return <BuyingListView onBack={back} />;
  if (view === 'check') return <StockCheckView onBack={back} onOpenLot={(id) => open('lot', id)} />;
  if (view === 'prices') return <BuyingPricesView onBack={back} />;
  return <InventoryHome onOpen={open} lotHref={href} />;
}

type LotFilter = 'all' | 'stock' | 'owed';

const FILTERS: readonly { id: LotFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'stock', label: 'Has stock' },
  { id: 'owed', label: 'Owed' },
];

/** Whole numbers with commas ("3,341"). */
function count(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

/**
 * Fix 95: the Inventory page. Header with the Inventory mode pill and
 * + New lot (the only orange element), four numbers, the tools as a grid,
 * then the lots (a table on a computer, compact cards on a phone). Every
 * number comes from a call that already existed: Stock value is the Money
 * page's own (money_summary), You owe suppliers is the Suppliers tab's own
 * total, Sold without stock and Set buying prices are their screens' lists.
 * A number this person may not read is left out.
 */
function InventoryHome({ onOpen, lotHref }: { onOpen: ReturnType<typeof useInvNav>['open']; lotHref: ReturnType<typeof useInvNav>['href'] }) {
  const { settings, products } = useProducts();
  const { isAdmin, session } = useAuth();
  // Fix 171: the lots and numbers shown last time appear at once, then the
  // fresh ones replace them (this screen only shows and links).
  const copy = session ? `inventory:${session.user.id}` : null;
  const [lots, setLots] = useScreenCopy<LoadState<LotSummary[]> | null>(copy && `${copy}:lots`, null);
  const [stockValue, setStockValue] = useScreenCopy<number | null>(copy && `${copy}:value`, null);
  const [owedTotal, setOwedTotal] = useScreenCopy<number | null>(copy && `${copy}:owed`, null);
  const [owedByLot, setOwedByLot] = useScreenCopy<Map<string, number> | null>(copy && `${copy}:owed-by-lot`, null);
  const [openShortfalls, setOpenShortfalls] = useScreenCopy<number | null>(copy && `${copy}:shortfalls`, null);
  const [missingPrices, setMissingPrices] = useScreenCopy<number | null>(copy && `${copy}:prices`, null);
  // Fix 96 Part D: the filter, the search and the scroll are remembered
  // (Back from a lot finds the list where it was).
  const [filter, setFilter] = usePersistedState<LotFilter>('inventory.lots.filter', 'all');
  const [query, setQuery] = usePersistedState('inventory.lots.query', '');
  // Fix 97: put back while the list and the numbers above it arrive.
  useRememberPageScroll('inventory.lots');

  useEffect(() => {
    let alive = true;
    void fetchLots().then((answer) => {
      if (alive) setLots(answer);
    });
    const today = dhakaToday();
    void fetchSummary(today, today).then((answer) => {
      if (alive && answer.kind === 'ready') setStockValue(Number(answer.data.position.stock_value));
    });
    void fetchShortfalls().then((answer) => {
      if (alive && answer.kind === 'ready') setOpenShortfalls(answer.data.filter((r) => r.status === 'open').length);
    });
    void fetchMissingBuyingPrices().then((answer) => {
      if (alive && answer.kind === 'ready') setMissingPrices(answer.data.length);
    });
    if (isAdmin) {
      void fetchSuppliersData().then((answer) => {
        if (!alive || answer.kind !== 'ready') return;
        setOwedTotal(totalOwed(answer.data));
        const byLot = new Map<string, number>();
        for (const row of answer.data.suppliers) {
          for (const lot of summarise(row).alloc.lots) if (lot.id) byLot.set(lot.id, lot.left);
        }
        setOwedByLot(byLot);
      });
    }
    return () => {
      alive = false;
    };
  }, [isAdmin, setLots, setStockValue, setOwedTotal, setOwedByLot, setOpenShortfalls, setMissingPrices]);

  const list = useMemo(() => (lots?.kind === 'ready' ? lots.data : []), [lots]);
  const modeOn = settings.inventory_mode === 'true';
  const unitsInLots = useMemo(() => list.reduce((sum, lot) => sum + lot.lot_items.reduce((s, i) => s + Number(i.qty_remaining || 0), 0), 0), [list]);
  const productNames = useMemo(() => new Map(products.map((p) => [p.id, p.name.toLowerCase()])), [products]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return list
      .map((lot) => ({ lot, totals: lotTotals(lot.lot_items), owed: lot.kind === 'opening' ? null : (owedByLot?.get(lot.id) ?? null) }))
      .filter(({ lot, totals, owed }) => {
        if (filter === 'stock' && totals.left <= 0) return false;
        if (filter === 'owed' && !(owed !== null && owed > 0.004)) return false;
        if (q === '') return true;
        if (lot.code.toLowerCase().includes(q) || lot.supplier.toLowerCase().includes(q) || lot.country.toLowerCase().includes(q)) return true;
        return lot.lot_items.some((i) => productNames.get(i.product_id)?.includes(q));
      });
  }, [list, filter, query, owedByLot, productNames]);

  const newLot = (
    <button type="button" className="adm-btn adm-btn--primary" onClick={() => onOpen('new')} data-testid="inv-new-lot">
      + New lot
    </button>
  );
  const modePill = (
    <button
      type="button"
      className={`f95-pill${modeOn ? '' : ' f95-pill--off'}`}
      onClick={() => onOpen('mode')}
      title="Open the Inventory mode screen"
      data-testid="inv-mode-note"
    >
      Mode: {modeOn ? 'On' : 'Off'}
    </button>
  );

  const tools: { id: Parameters<typeof lotHref>[0]; label: string; badge?: number | null }[] = [
    { id: 'shortfalls', label: 'Sold without stock', badge: openShortfalls },
    { id: 'buying', label: 'Buying list' },
    { id: 'prices', label: 'Set buying prices', badge: missingPrices },
    { id: 'check', label: 'Stock check' },
    { id: 'offers', label: 'Give an offer' },
    { id: 'profit', label: 'Sales profit' },
    { id: 'compare', label: 'Compare stock' },
    { id: 'opening', label: 'Opening stock' },
  ];

  return (
    <section aria-label="Inventory" className="inv f95">
      <AdminPageHeader title="Inventory" titleAside={modePill} primary={newLot} />

      <div className="f95-stats" data-testid="inv-stats">
        {stockValue !== null && (
          <div className="f95-stat">
            <div className="f95-stat__label">Stock value</div>
            <div className="f95-stat__num" data-testid="inv-stat-value">
              {moneyText(stockValue)}
            </div>
          </div>
        )}
        <div className="f95-stat">
          <div className="f95-stat__label">Units in lots</div>
          <div className="f95-stat__num" data-testid="inv-stat-units">
            {lots?.kind === 'ready' ? count(unitsInLots) : '—'}
          </div>
        </div>
        {owedTotal !== null && (
          <div className="f95-stat">
            <div className="f95-stat__label">You owe suppliers</div>
            <div className={`f95-stat__num${owedTotal > 0 ? ' f95-red' : ''}`} data-testid="inv-stat-owed">
              {moneyText(owedTotal)}
            </div>
          </div>
        )}
        {openShortfalls !== null && (
          <div className="f95-stat">
            <div className="f95-stat__label">Sold without stock</div>
            <div className={`f95-stat__num${openShortfalls > 0 ? ' f95-red' : ''}`} data-testid="inv-stat-shortfalls">
              {count(openShortfalls)}
            </div>
          </div>
        )}
      </div>

      <h2 className="f95-h2">Tools</h2>
      <div className="f95-tools" data-testid="inv-tools">
        {tools.map((tool) => (
          <Link key={tool.id} to={lotHref(tool.id)} className="f95-tool" onClick={() => window.scrollTo(0, 0)}>
            <span>{tool.label}</span>
            {tool.badge !== undefined && tool.badge !== null && tool.badge > 0 && <span className="f95-badge">{count(tool.badge)}</span>}
          </Link>
        ))}
      </div>

      <div className="f95-lothead">
        <h2>Lots</h2>
        <div className="f95-seg" role="group" aria-label="Show lots">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)} data-testid={`inv-filter-${f.id}`}>
              {f.label}
            </button>
          ))}
        </div>
        <div className="f95-search f95-lothead__search">
          <span className="f95-search__icon" aria-hidden="true">
            <AdminIcon name="search" className="adm-icon--sm" />
          </span>
          <input
            type="search"
            className="f95-field f95-input"
            placeholder="Search lot, supplier or product"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search lot, supplier or product"
            data-testid="inv-lot-search"
          />
        </div>
      </div>

      {lots === null ? (
        <SkeletonRows rows={4} thumb={false} />
      ) : lots.kind === 'no-db' ? (
        <EmptyState icon="inventory" title="Inventory is not set up yet" hint="The Batch 38 database step has not been run." />
      ) : lots.kind === 'error' ? (
        <EmptyState icon="alert" title="Could not load lots" hint={lots.message} />
      ) : list.length === 0 ? (
        <EmptyState icon="inventory" title="No lots yet" hint="Click New lot when a shipment arrives, or upload your opening stock." />
      ) : rows.length === 0 ? (
        <EmptyState icon="search" title="No lots match" hint="Try All, or another search." />
      ) : (
        <div className="f95-lots" data-testid="inv-lots">
          <div className="f95-lot f95-lot--head" aria-hidden="true">
            <span>Lot</span>
            <span>Supplier</span>
            <span>Date</span>
            <span>Products</span>
            <span className="f95-lot__num">Left</span>
            <span className="f95-lot__num">Landed</span>
            <span className="f95-lot__num">Owed</span>
          </div>
          {rows.map(({ lot, totals, owed }) => {
            const where = lot.kind === 'opening' ? 'Opening stock' : [lot.supplier, lot.country].filter((s) => s.trim() !== '').join(' · ') || 'No supplier';
            const isOwed = owed !== null && owed > 0.004;
            return (
              // Batch 47: a real link (Ctrl+click / "Open in new tab" work).
              <Link key={lot.id} to={lotHref('lot', lot.id)} className="f95-lot" onClick={() => {
                  savePageScrollNow('inventory.lots');
                  window.scrollTo(0, 0);
                }} data-testid="inv-lot-link">
                <span className="f95-lot__code">
                  {lot.code}
                  {lot.costs_pending && <span className="f95-lot__tag">Costs pending</span>}
                </span>
                <span className="f95-lot__wide">{where}</span>
                <span className="f95-lot__wide">{formatLotDate(lot.lot_date)}</span>
                <span className="f95-lot__wide">
                  {totals.products} · {count(totals.pieces)} pcs
                </span>
                <span className="f95-lot__wide f95-lot__num">{count(totals.left)}</span>
                <span className="f95-lot__num">
                  <b title={takaExact(totals.landedPaisa)}>{takaWhole(totals.landedPaisa)}</b>
                </span>
                <span className="f95-lot__wide f95-lot__num">
                  {owed === null ? <span className="f95-muted">-</span> : isOwed ? <b className="f95-red">{moneyText(owed)}</b> : <span className="f95-muted">Paid</span>}
                </span>
                <span className="f95-lot__sub">
                  {where} · {formatLotDate(lot.lot_date)} · {totals.products} product{totals.products === 1 ? '' : 's'} · {count(totals.pieces)} pcs · {count(totals.left)} left
                  {isOwed && <b className="f95-red"> · Owed {moneyText(owed)}</b>}
                </span>
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}

