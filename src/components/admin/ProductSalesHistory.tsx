import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ActionLink } from '../shared/ActionLink';
import { EmptyState, SkeletonRows } from './ui/AdminUi';
import { adminPath } from '../../lib/adminPages';
import { formatTakaBd } from '../../lib/adminNav';
import { ORDER_STATUS_LABELS } from '../../lib/orderStatus';
import type { OrderStatus } from '../../types';
import { fetchProductSalesHistory, type ProductSale } from '../../lib/productSalesHistory';
import { lotCodesLabel, shortDhakaDate } from '../../lib/searchFormat';

type State = { kind: 'loading' } | { kind: 'no-db' } | { kind: 'ready'; rows: ProductSale[] };

/** Fix 74.6: who bought this product, when, in which order, and from which
 *  lot. Read-only; a row opens the order. */
export function ProductSalesHistory({ productId, canSeeCosts }: { productId: string; canSeeCosts: boolean }) {
  const navigate = useNavigate();
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    let alive = true;
    setState({ kind: 'loading' });
    void fetchProductSalesHistory(productId).then((rows) => {
      if (!alive) return;
      setState(rows === null ? { kind: 'no-db' } : { kind: 'ready', rows });
    });
    return () => {
      alive = false;
    };
  }, [productId]);

  if (state.kind === 'loading') {
    return (
      <div className="adm-sales" data-testid="product-sales-history">
        <SkeletonRows rows={4} thumb={false} />
      </div>
    );
  }

  if (state.kind === 'no-db') {
    return (
      <div className="adm-sales" data-testid="product-sales-history">
        <p className="adm-fpage__notice">Sales history needs the Fix 74.6 database update.</p>
      </div>
    );
  }

  if (state.rows.length === 0) {
    return (
      <div className="adm-sales" data-testid="product-sales-history">
        <EmptyState icon="receipt" title="Not sold yet" hint="Every sale of this product will show here, newest first." />
      </div>
    );
  }

  const units = state.rows.reduce((sum, r) => sum + r.quantity, 0);
  const total = state.rows.reduce((sum, r) => sum + r.lineTotal, 0);

  return (
    <div className="adm-sales" data-testid="product-sales-history">
      <p className="adm-sales__summary">
        {state.rows.length} sale{state.rows.length === 1 ? '' : 's'} · {units} sold · {formatTakaBd(total)}
      </p>
      <ul className="adm-sales__list">
        {state.rows.map((row) => {
          const to = adminPath.order(row.orderNumber);
          const lots = canSeeCosts ? lotCodesLabel(row.lotCodes) : null;
          return (
            <li key={row.orderItemId}>
              <ActionLink to={to} onOpen={() => navigate(to)} className="adm-sales__row" data-testid="product-sale-row">
                <span className="adm-sales__main">
                  <span className="adm-sales__name">{row.customerName || 'Customer'}</span>
                  <span className="adm-sales__meta">
                    {row.orderNumber} · {shortDhakaDate(row.createdAt, true)} ·{' '}
                    {ORDER_STATUS_LABELS[row.orderStatus as OrderStatus] ?? row.orderStatus}
                    {row.variantLabel ? ` · ${row.variantLabel}` : ''}
                  </span>
                  {lots && <span className="adm-sales__lot">From lot: {lots}</span>}
                </span>
                <span className="adm-sales__money">
                  <span className="adm-sales__qty">
                    {row.quantity} × {formatTakaBd(row.unitPrice)}
                  </span>
                  <span className="adm-sales__total">{formatTakaBd(row.lineTotal)}</span>
                </span>
              </ActionLink>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
