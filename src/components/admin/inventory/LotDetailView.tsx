import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '../../../hooks/useToast';
import { useProducts } from '../../../contexts/ProductContext';
import { takaExact } from '../../../lib/payouts';
import { moneyText } from '../../../lib/money/format';
import { deleteLot, fetchLot, fetchLotDeleteInfo, fetchMovements, fetchOrdersByNumber, fetchReceiptNo, fetchStockUnits, monthYear, packsText, unitName } from '../../../lib/inventory/api';
import type { LotDeleteInfo, LotDetail, StockMovement, StockUnit } from '../../../lib/inventory/types';
import type { LoadState } from '../../../lib/payouts';
import { adminPath } from '../../../lib/adminPages';
import { AdminPageHeader, EmptyState, KebabMenu, SkeletonRows } from '../ui/AdminUi';
import { AdminIcon } from '../ui/AdminIcon';
import { formatLotDate, movementLabel, sourceLabel, taka2 } from './invFormat';
import { LotPaymentsBody, useLotPayments } from '../money/LotPayments';
import { CountryLabel } from './countries';
import { LotReceipts } from './LotReceipts';
import { Thumb, thumbKey, useProductThumbs } from './productThumbs';
import { savePageScrollNow, usePersistedState, useRememberPageScroll } from '../../../hooks/useRememberPlace';
import { useMediaQuery } from '../../../hooks/useMediaQuery';
import '../../../styles/fix95-lot.css';
import '../../../styles/fix96-admin.css';
import '../../../styles/fix102-lot.css';
import '../../../styles/fix166.css';

type MoveFilter = 'all' | 'bought' | 'sold';

const MOVE_FILTERS: { id: MoveFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'bought', label: 'Bought' },
  { id: 'sold', label: 'Sold' },
];

const MARK = { where: 'n66-blue', costs: 'n66-amb', pay: 'n66-grn', products: 'n66-gry' } as const;

/** Fix 166: Stock movements shows the newest 15 first, then "Show all". */
const MOVES_SHOWN = 15;

function Section({
  tone,
  title,
  end,
  testId,
  id,
  className = '',
  children,
}: {
  tone: keyof typeof MARK;
  title: string;
  end?: ReactNode;
  testId?: string;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`f95-sec f96-sec n66-card ${className}`} data-testid={testId} id={id} data-f96-section={title}>
      <div className="n66-h">
        <i className={`n66-mk ${MARK[tone]}`} aria-hidden="true" />
        <h2>{title}</h2>
        {end && <span className="n66-h__end">{end}</span>}
      </div>
      {children}
    </section>
  );
}

function Row({ k, children, big = false }: { k: string; children: ReactNode; big?: boolean }) {
  return (
    <div className="f96-row">
      <span className="f96-k">{k}</span>
      <span className={`f96-v${big ? ' f96-v--big' : ''}`}>{children}</span>
    </div>
  );
}

/**
 * Batch 38 Part 3: one lot — its rows with the cost shared out, its bills,
 * the stock movements and the pieces left. Batch 39: stock and cost are per
 * unit (packs shown for products with a pack size). Batch 45: every lot —
 * the opening lot and lots with sales too — can be edited and deleted (one
 * confirmation that says what will happen; the orders stay). Weight is not
 * part of cost. Receipts are listed by name; a file opens only when tapped.
 * Fix 96: the Fix 95 section look, "Pay now" at the top (the same payment
 * entry as "Add payments"), and every "Sold" movement links to its order.
 * Fix 102: compact — four tiles, then two columns (overview + cost summary,
 * paid + other costs / receipts), then products and stock movements.
 * Fix 166: the approved new layout (tiles; Products and Stock movements |
 * Paid, Costs, Lot overview, Receipts), and the lot's receipt number.
 */
export function LotDetailView({ lotId, onBack, onEdit, onDeleted }: { lotId: string; onBack: () => void; onEdit: () => void; onDeleted: () => void }) {
  const { showToast } = useToast();
  const { refetch: refetchProducts } = useProducts();
  const [lot, setLot] = useState<LoadState<LotDetail | null> | null>(null);
  const [units, setUnits] = useState<Map<string, StockUnit>>(new Map());
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [orderIds, setOrderIds] = useState<Map<string, string>>(new Map());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteInfo, setDeleteInfo] = useState<LotDeleteInfo | null>(null);
  const [moveFilter, setMoveFilter] = usePersistedState<MoveFilter>(`lot.${lotId}.moves`, 'all');
  const pay = useLotPayments(lotId);
  const isWide = useMediaQuery('(min-width: 1180px)');
  const isPhone = !useMediaQuery('(min-width: 768px)');
  const [allMoves, setAllMoves] = useState(false);
  // Fix 166: null = the receipt number column is not there yet (nothing shown).
  const [receiptNo, setReceiptNo] = useState<string | null>(null);
  useEffect(() => {
    void fetchReceiptNo(lotId).then(setReceiptNo);
  }, [lotId]);
  const thumbs = useProductThumbs();

  const load = useCallback(async () => {
    const [detail, stock] = await Promise.all([fetchLot(lotId), fetchStockUnits()]);
    setLot(detail);
    if (stock.kind === 'ready') setUnits(new Map(stock.data.map((u) => [`${u.product_id}:${u.variant_id ?? ''}`, u])));
    if (detail.kind === 'ready' && detail.data) {
      const moves = await fetchMovements(detail.data.lot_items.map((i) => i.id));
      setMovements(moves);
      // Every "Sold" movement keeps its order number; which of them are
      // real orders (a deleted order gets no link).
      setOrderIds(await fetchOrdersByNumber(moves.filter((m) => m.movement_type === 'sale' && m.reference).map((m) => m.reference as string)));
    }
  }, [lotId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Fix 96 Part D: each lot remembers its own scroll (Back from an order).
  useRememberPageScroll(`lot.${lotId}`);

  const data = lot?.kind === 'ready' ? lot.data : null;
  const label = useCallback(
    (productId: string, variantId: string | null) => {
      const unit = units.get(`${productId}:${variantId ?? ''}`);
      return unit ? unitName(unit) : 'Product';
    },
    [units]
  );

  const totals = useMemo(() => {
    if (!data) return null;
    let pieces = 0;
    let left = 0;
    let buyPaisa = 0;
    let otherAlloc = 0;
    for (const i of data.lot_items) {
      pieces += i.qty;
      left += i.qty_remaining;
      buyPaisa += Math.round((Number(i.buy_value_bdt) > 0 ? Number(i.buy_value_bdt) : i.qty * Number(i.unit_price_bdt)) * 100);
      otherAlloc += Number(i.alloc_other_paisa);
    }
    // Old weight bills are history only: they count nowhere.
    const otherBills = data.lot_costs.filter((c) => c.cost_type === 'other').reduce((a, c) => a + Math.round(Number(c.amount_bdt) * 100), 0);
    return { pieces, left, buyPaisa, otherAlloc, otherBills };
  }, [data]);

  const handleDelete = async () => {
    setIsDeleting(true);
    setDeleteError(null);
    const answer = await deleteLot(lotId);
    setIsDeleting(false);
    if (!answer.ok) {
      setDeleteError(answer.error ?? 'Could not delete the lot.');
      return;
    }
    await refetchProducts();
    showToast('Lot deleted');
    onDeleted();
  };

  if (lot === null) {
    return (
      <section className="inv" aria-label="Lot">
        <AdminPageHeader title="Lot" onBack={onBack} />
        <SkeletonRows rows={5} thumb={false} />
      </section>
    );
  }
  if (!data || !totals) {
    return (
      <section className="inv" aria-label="Lot">
        <AdminPageHeader title="Lot" onBack={onBack} />
        <EmptyState icon="alert" title="Lot not found" hint={lot.kind === 'error' ? lot.message : 'It may have been deleted.'} />
      </section>
    );
  }

  const isOpening = data.kind === 'opening';
  const askDelete = () => {
    setConfirmDelete(true);
    setDeleteInfo(null);
    void fetchLotDeleteInfo(lotId).then(setDeleteInfo);
  };
  const otherOk = totals.otherAlloc === totals.otherBills;
  const otherCosts = data.lot_costs.filter((c) => c.cost_type === 'other');
  const unitsLeaving = deleteInfo?.units_left ?? Math.max(totals.left, 0);
  const soldOrders = deleteInfo?.orders ?? null;
  const owed = pay.data && !isOpening ? pay.data.owed : 0;
  // The tiles: the same payment rows and owed amount "Paid for this lot" shows.
  const paidTotal = pay.data ? pay.data.rows.reduce((sum, r) => sum + r.amount, 0) : null;
  const owedTo = data.supplier.trim() || 'the supplier';

  const payNow = () => {
    pay.start();
    const el = document.getElementById('f96-lot-pay');
    if (el) {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    }
  };

  const filteredMoves = [...movements].reverse().filter((m) =>
    moveFilter === 'all' ? true : moveFilter === 'sold' ? m.movement_type === 'sale' : m.movement_type === 'purchase' || m.movement_type === 'opening'
  );
  const shownMoves = allMoves ? filteredMoves : filteredMoves.slice(0, MOVES_SHOWN);

  const tiles = (
    <div className="f102-tiles n66-tiles" data-testid="f102-tiles">
      <div className="n66-tile">
        <small>Landed cost</small>
        <b>{takaExact(totals.buyPaisa + totals.otherAlloc)}</b>
      </div>
      <div className="n66-tile">
        <small>Units left</small>
        <b>
          {totals.left} <span>of {totals.pieces}</span>
        </b>
      </div>
      <div className="n66-tile">
        <small>Paid</small>
        <b>{paidTotal !== null ? moneyText(paidTotal) : '-'}</b>
      </div>
      <div className={`n66-tile${owed > 0 ? ' n66-tile--owed' : ''}`}>
        <small>{isOpening ? 'Still owed' : `Still owed to ${owedTo}`}</small>
        <b>{!pay.data ? '-' : owed > 0 ? moneyText(owed) : 'Paid in full'}</b>
      </div>
    </div>
  );

  const productLines = data.lot_items.map((i) => {
    const unit = units.get(`${i.product_id}:${i.variant_id ?? ''}`);
    const word = unit?.stock_unit ?? 'pcs';
    const pack = Math.max(1, Number(i.pack_size) || 1);
    const per = pack > 1 ? word : 'piece';
    const name = label(i.product_id, i.variant_id);
    const counted = (n: number) => (pack > 1 ? `${n} ${word}` : String(n));
    const left =
      i.qty_remaining <= 0 ? (
        <span className="n66-tag" data-testid="f96-sold-out">
          Sold out
        </span>
      ) : (
        <span data-testid="f96-left">{counted(i.qty_remaining)}</span>
      );
    const buy = `${!isOpening && data.currency !== 'BDT' ? `${data.currency} ${Number(i.unit_price_foreign)} = ` : ''}${taka2(Number(i.unit_price_bdt))}`;
    // What applies only to some rows: small grey text under the name.
    const extras = [
      pack > 1 ? `Packs of ${pack}: ${packsText(i.qty_remaining, word, pack)} left` : '',
      pack > 1 && (i.entry_unit === 'pack' || isOpening) ? `Typed per pack ${taka2(Number(i.unit_price_foreign))}` : '',
      Number(i.alloc_other_bdt) !== 0 ? `Other share ${taka2(Number(i.alloc_other_bdt))}` : '',
      isOpening && i.opening_source ? `Source ${sourceLabel(i.opening_source)}` : '',
    ].filter((t) => t !== '');
    const thumb = <Thumb url={thumbs.get(thumbKey(i.product_id, i.variant_id)) ?? null} name={name} />;
    if (isPhone) {
      return (
        <div key={i.id} className="n66-mv n66-pline" data-testid="inv-detail-item">
          {thumb}
          <div className="n66-pline__main">
            <div className="n66-nm">{name}</div>
            <div className="n66-sb">
              Bought {counted(i.qty)} · {i.qty_remaining <= 0 ? left : <>Left {left}</>} · Buy {buy}
            </div>
            {extras.length > 0 && <div className="n66-sb">{extras.join(' · ')}</div>}
          </div>
          <div className="n66-rt n66-pline__end">
            <span data-testid="inv-landed-unit">{taka2(Number(i.landed_unit_cost_bdt))}</span>
            <small>{i.expiry_date ? monthYear(i.expiry_date) : `per ${per}`}</small>
          </div>
        </div>
      );
    }
    return (
      <div key={i.id} className="n66-p2" data-testid="inv-detail-item">
        {thumb}
        <div className="n66-p2__name">
          <div className="n66-nm">{name}</div>
          {extras.length > 0 && <div className="n66-sb">{extras.join(' · ')}</div>}
        </div>
        <div className="n66-p2__n">{counted(i.qty)}</div>
        <div className="n66-p2__n">{left}</div>
        <div className="n66-p2__n">{buy}</div>
        <div className="n66-p2__n">
          <span data-testid="inv-landed-unit">{taka2(Number(i.landed_unit_cost_bdt))}</span>
          {pack > 1 && <small>per {per}</small>}
        </div>
        <div className="n66-p2__n">{i.expiry_date ? monthYear(i.expiry_date) : '-'}</div>
      </div>
    );
  });

  const productsCard = (
    <Section tone="products" title={`Products (${data.lot_items.length})`} testId="f96-lot-products" className={isPhone ? '' : 'n66-ptbl'}>
      {!isPhone && (
        <div className="n66-p2 n66-p2--hd" aria-hidden="true">
          <span />
          <span>Product</span>
          <span className="n66-p2__n">Bought</span>
          <span className="n66-p2__n">Left</span>
          <span className="n66-p2__n">Buy</span>
          <span className="n66-p2__n">Landed cost</span>
          <span className="n66-p2__n">Expiry</span>
        </div>
      )}
      {productLines}
    </Section>
  );

  const paidCard = pay.data && (
    <Section tone="pay" title="Paid for this lot" id="f96-lot-pay">
      <LotPaymentsBody pay={pay} isOpening={isOpening} />
    </Section>
  );

  const costsCard = (
    <Section tone="costs" title="Costs" testId="inv-lot-totals">
      <Row k={`Buy price (${totals.pieces} unit${totals.pieces === 1 ? '' : 's'})`}>{takaExact(totals.buyPaisa)}</Row>
      {!isOpening &&
        otherCosts.map((c) => (
          <Row key={c.id} k={[c.note || 'Other cost', c.cost_date ? formatLotDate(c.cost_date) : ''].filter((t) => t !== '').join(' · ')}>
            {takaExact(Math.round(Number(c.amount_bdt) * 100))}
          </Row>
        ))}
      <Row k="Landed cost" big>
        {takaExact(totals.buyPaisa + totals.otherAlloc)}
      </Row>
      {totals.otherBills > 0 && !otherOk && <p className="n66-bad n66-gap-s">Allocated total does not match the lot total. Open Edit and save again.</p>}
    </Section>
  );

  const overviewCard = (
    <Section tone="where" title="Lot overview" testId="inv-lot-details">
      {!isOpening && (
        <>
          <Row k="Supplier">{data.supplier.trim() || '-'}</Row>
          <Row k="Country">{data.country.trim() ? <CountryLabel text={data.country} /> : '-'}</Row>
        </>
      )}
      <Row k="Date">{formatLotDate(data.lot_date)}</Row>
      <Row k={isOpening ? 'Kind' : 'Kind · Currency'}>
        {isOpening ? 'Opening stock' : `${sourceLabel(data.source_type)} · ${data.currency}${data.currency !== 'BDT' ? ` at ৳${data.exchange_rate}` : ''}`}
      </Row>
      <Row k="Created by">{data.created_by_username || '-'}</Row>
      {data.costs_pending && <Row k="Costs pending">Some bills have not arrived yet</Row>}
      {data.notes && <p className="n66-sb n66-gap-s n66-notes">{data.notes}</p>}
    </Section>
  );

  const receiptsCard = (
    <Section tone="products" title="Receipts" end={receiptNo ? <span data-testid="n66-lot-receipt-no">No. {receiptNo}</span> : undefined}>
      <LotReceipts lotId={lotId} />
    </Section>
  );

  const movesCard = (
    <Section tone="products" title="Stock movements" testId="inv-movements">
      <div className="n66-filters" role="group" aria-label="Show movements">
        {MOVE_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            className="n66-fchip"
            aria-pressed={moveFilter === f.id}
            onClick={() => setMoveFilter(f.id)}
            data-testid={`f96-moves-${f.id}`}
          >
            {f.label}
          </button>
        ))}
      </div>
      {shownMoves.length === 0 ? (
        <p className="n66-sb">None.</p>
      ) : (
        shownMoves.map((m) => {
          const item = data.lot_items.find((i) => i.id === m.lot_item_id);
          const isIn = m.qty > 0;
          const orderNumber = m.movement_type === 'sale' && m.reference && orderIds.has(m.reference) ? m.reference : null;
          return (
            <div key={m.id} className="n66-mv" data-testid="f96-move" data-type={m.movement_type}>
              <span className={`n66-dt ${isIn ? 'n66-dt--in' : 'n66-dt--out'}`} aria-hidden="true">
                {isIn ? '+' : '−'}
              </span>
              <div className="n66-mv__main">
                <div className="n66-nm">
                  {movementLabel(m.movement_type)}
                  {item ? ` · ${label(item.product_id, item.variant_id)}` : ''}
                </div>
                <div className="n66-sb">
                  {formatLotDate(m.created_at.slice(0, 10))}
                  {m.reason ? ` · ${m.reason}` : ''}
                  {orderNumber && (
                    <>
                      {' · '}
                      <Link
                        className="n66-lk"
                        to={adminPath.order(orderNumber)}
                        state={{ fromList: true }}
                        onClick={() => savePageScrollNow(`lot.${lotId}`)}
                        data-testid="f96-move-order"
                      >
                        Order {orderNumber}
                      </Link>
                    </>
                  )}
                </div>
              </div>
              <span className={`n66-mv__q ${isIn ? 'n66-grn-t' : 'n66-red'}`}>{isIn ? `+${m.qty}` : `-${Math.abs(m.qty)}`}</span>
            </div>
          );
        })
      )}
      {!allMoves && filteredMoves.length > MOVES_SHOWN && (
        <button type="button" className="n66-blk n66-gap-s" onClick={() => setAllMoves(true)} data-testid="n66-moves-all">
          Show all ({filteredMoves.length})
        </button>
      )}
    </Section>
  );

  const viewSite = () => window.open('/', '_blank', 'noopener');

  return (
    <section className="inv f95 f96-lot n66 n66-lotview" aria-label={`Lot ${data.code}`} data-testid="f96-lot-view">
      <div className="f102-view">
        <header className="n66-top">
          <button type="button" className="adm-icon-btn adm-icon-btn--plain" onClick={onBack} aria-label="Back">
            <AdminIcon name="chevron-left" />
          </button>
          <h1>Lot {data.code}</h1>
          <div className="n66-top__end">
            {owed > 0 && (
              <button type="button" className="n66-btn n66-btn--pri" onClick={payNow} data-testid="f96-pay-now">
                Pay now
              </button>
            )}
            {!isPhone && (
              <Link to="/" target="_blank" rel="noopener" className="n66-btn">
                View site <AdminIcon name="external" className="adm-icon--sm" />
              </Link>
            )}
            <button type="button" className="n66-btn" onClick={onEdit} data-testid="f96-edit-lot">
              Edit lot
            </button>
            {isPhone ? (
              <KebabMenu
                label={`More for lot ${data.code}`}
                items={[
                  { label: 'View site', icon: 'external', onSelect: viewSite },
                  { label: 'Delete lot', icon: 'trash', danger: true, onSelect: askDelete },
                ]}
              />
            ) : (
              <button type="button" className="n66-btn n66-btn--dan" onClick={askDelete} data-testid="f96-delete-lot">
                Delete lot
              </button>
            )}
          </div>
        </header>

        {confirmDelete && (
          <div className="adm-ocard inv-stack inv-danger-box n66-gap-under" role="alertdialog" aria-label="Delete lot">
            <p data-testid="inv-delete-text">
              Delete lot <b>{data.code}</b>? {unitsLeaving} unit{unitsLeaving === 1 ? '' : 's'} leave stock.
              {soldOrders !== null && soldOrders > 0
                ? ` ${soldOrders} order${soldOrders === 1 ? ' was' : 's were'} sold from this lot. The orders stay.`
                : ''}
              {deleteInfo && deleteInfo.receipts > 0 ? ` Its ${deleteInfo.receipts} receipt${deleteInfo.receipts === 1 ? ' is' : 's are'} deleted too.` : ''} This can&apos;t be undone.
            </p>
            {deleteError && <p className="inv-error">{deleteError}</p>}
            <div className="inv-actions">
              <button type="button" className="adm-btn adm-btn--danger" onClick={() => void handleDelete()} disabled={isDeleting} data-testid="inv-delete-lot">
                {isDeleting ? <span className="spinner" aria-hidden="true" /> : 'Delete lot'}
              </button>
              <button type="button" className="adm-btn adm-btn--ghost" onClick={() => setConfirmDelete(false)}>
                Keep it
              </button>
            </div>
          </div>
        )}

        {tiles}

        {isWide ? (
          <div className="n66-new">
            <div className="n66-col">
              {productsCard}
              {movesCard}
            </div>
            <div className="n66-col">
              {paidCard}
              {costsCard}
              {overviewCard}
              {receiptsCard}
            </div>
          </div>
        ) : (
          <div className="n66-col">
            {productsCard}
            {paidCard}
            {costsCard}
            {movesCard}
            {overviewCard}
            {receiptsCard}
          </div>
        )}
      </div>
    </section>
  );
}
