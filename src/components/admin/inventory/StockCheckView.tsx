import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useProducts } from '../../../contexts/ProductContext';
import { fetchStockCheck, fetchStockGaps } from '../../../lib/inventory/api';
import type { StockCheckRow, StockGapRow } from '../../../lib/inventory/types';
import type { LoadState } from '../../../lib/payouts';
import { adminPath } from '../../../lib/adminPages';
import { AdminPageHeader, EmptyState, SkeletonRows } from '../ui/AdminUi';

/**
 * Batch 45 Part 2: Stock check — read only. Every product / option where
 * the shop's numbers and the lots do not add up, with a plain reason and a
 * link to where it can be fixed. One query, only when this screen opens.
 * Nothing is corrected here.
 * Fix 164: first, every order line whose units are neither taken from a lot
 * nor waiting as "sold without stock" (a gap the shop's number hides), each
 * opening its order. Empty or not set up yet: the list is simply not shown.
 */
export function StockCheckView({ onBack, onOpenLot }: { onBack: () => void; onOpenLot: (id: string) => void }) {
  const { settings } = useProducts();
  const [state, setState] = useState<LoadState<StockCheckRow[]> | null>(null);
  const [gaps, setGaps] = useState<StockGapRow[]>([]);
  const modeOn = settings.inventory_mode === 'true';

  useEffect(() => {
    let alive = true;
    void fetchStockCheck().then((s) => {
      if (alive) setState(s);
    });
    void fetchStockGaps().then((g) => {
      if (alive && g.kind === 'ready') setGaps(g.data.filter((r) => r.kind === 'line' && r.order_number));
    });
    return () => {
      alive = false;
    };
  }, []);

  const numbers = (r: StockCheckRow): string => {
    switch (r.reason_code) {
      case 'shop_differs':
        return `Shop: ${r.shop_number ?? 'not counted'} · Lots: ${r.lot_number ?? 0}`;
      case 'no_lot':
        return `Shop: ${r.shop_number ?? 'in stock (not counted)'} · Lots: none`;
      case 'negative_lot':
        return `Lot ${r.lot_code ?? ''}: ${r.lot_number ?? 0} units left`;
      case 'ledger':
        return `Lot ${r.lot_code ?? ''}: says ${r.shop_number ?? 0} left · movements add up to ${r.lot_number ?? 0}`;
      case 'sold_no_lot':
        return `${r.lot_number ?? 0} units sold with no lot`;
      default:
        return '';
    }
  };

  return (
    <section className="inv" aria-label="Stock check">
      <AdminPageHeader title="Stock check" onBack={onBack} />
      <p className="inv-muted">
        {modeOn
          ? 'Inventory mode is On: the shop’s stock should equal the units left in lots. Nothing here changes anything — fix each line at its link.'
          : 'Inventory mode is Off: the shop’s stock numbers are not taken from lots, so “shop stock differs” lines are expected until it is On.'}
      </p>
      {gaps.length > 0 && (
        <>
          <h2 className="inv-check-title">Sold, but in no lot and not waiting</h2>
          <p className="inv-muted">
            These units left with an order but are not taken from any lot, so the shop still counts them as in stock.
          </p>
          <div className="adm-ocard inv-check-list-card" data-testid="inv-stock-gaps">
            {gaps.map((g) => (
              <Link
                key={`${g.order_id ?? ''}-${g.product_id}-${g.variant_id ?? ''}`}
                className="inv-check-row inv-check-row--link"
                to={adminPath.order(g.order_number as string)}
                data-testid="inv-gap-row"
              >
                <span className="inv-check-row__name">
                  {g.order_number} · {g.label}
                </span>
                <span className="inv-check-row__nums">
                  {g.missing} {g.unit} missing · {g.order_status}
                </span>
              </Link>
            ))}
          </div>
        </>
      )}
      {state === null ? (
        <SkeletonRows rows={5} thumb={false} />
      ) : state.kind === 'no-db' ? (
        <EmptyState icon="inventory" title="Not set up yet" hint="Run the Batch 45 database step first." />
      ) : state.kind === 'error' ? (
        <EmptyState icon="alert" title="Could not check the stock" hint={state.message} />
      ) : state.data.length === 0 ? (
        <EmptyState
          icon="check"
          title={gaps.length > 0 ? 'Shop stock matches the lots' : 'Everything matches'}
          hint="Every product’s shop stock equals what is left in its lots."
        />
      ) : (
        <>
          <p className="inv-muted" data-testid="inv-check-count">
            {state.data.length} line{state.data.length === 1 ? '' : 's'} to look at
          </p>
          <div className="adm-ocard inv-check-list-card" data-testid="inv-stock-check">
            {state.data.map((r, i) => (
              <div key={`${r.reason_code}-${r.product_id}-${r.variant_id ?? ''}-${r.lot_id ?? ''}-${i}`} className="inv-check-row" data-testid="inv-check-row">
                <span className="inv-check-row__name">{r.label}</span>
                <span className="inv-muted">{r.reason}</span>
                <span className="inv-check-row__nums">{numbers(r)}</span>
                <span className="inv-actions">
                  {r.lot_id ? (
                    <button type="button" className="inv-link" onClick={() => onOpenLot(r.lot_id as string)}>
                      Open lot {r.lot_code}
                    </button>
                  ) : (
                    <Link className="inv-link" to={adminPath.editProduct(r.product_id)}>
                      Open product
                    </Link>
                  )}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
