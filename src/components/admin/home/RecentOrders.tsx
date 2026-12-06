import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { adminPath } from '../../../lib/adminPages';
import { sectionPath, type AdminSection } from '../../../lib/adminNav';
import { moneyText } from '../../../lib/money/format';
import { ORDER_STATUS_LABELS } from '../../../lib/orderStatus';
import { StatusDot } from '../../orders/orderStatusStyle';
import { fetchRecentOrders, type RecentOrder } from '../../../lib/homeRecentOrders';
import { initials, orderWhen } from '../../../lib/homeDash';
import { ActionLink } from '../../shared/ActionLink';

interface Props {
  onOpen: (section: AdminSection, params?: Record<string, string>) => void;
}

/**
 * Batch 75 Part 1: the five newest website orders. Computer: a small table;
 * phone: one row per order. Each row opens the order.
 */
export function RecentOrders({ onOpen }: Props) {
  const navigate = useNavigate();
  const [rows, setRows] = useState<RecentOrder[] | null | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    void fetchRecentOrders(5).then((answer) => {
      if (alive) setRows(answer);
    });
    return () => {
      alive = false;
    };
  }, []);

  const open = (orderNumber: string) => navigate(adminPath.order(orderNumber), { state: { fromList: true } });

  return (
    <div className="adm-ocard hd-card" data-testid="home-recent-orders">
      <div className="hd-card__head">
        <h2 className="hd-card__title">Recent orders</h2>
        <ActionLink className="adm-btn adm-btn--ghost adm-btn--sm" to={sectionPath('orders')} onOpen={() => onOpen('orders')}>
          View all
        </ActionLink>
      </div>
      {rows === undefined ? (
        <div className="hd-list-loading" role="status" aria-label="Loading">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} />
          ))}
        </div>
      ) : rows === null ? (
        <p className="inv-error" role="alert">
          Could not load the orders.
        </p>
      ) : rows.length === 0 ? (
        <p className="hd-empty">No orders yet.</p>
      ) : (
        <div className="hd-orders" role="table" aria-label="Recent orders">
          <div className="hd-orders__head" role="row">
            <span role="columnheader">Order</span>
            <span role="columnheader">Customer</span>
            <span role="columnheader">Items</span>
            <span role="columnheader">Status</span>
            <span role="columnheader" className="hd-num">
              Total
            </span>
          </div>
          {rows.map((o) => {
            const to = adminPath.order(o.orderNumber);
            return (
              <ActionLink key={o.id} className="hd-orders__row" role="row" to={to} onOpen={() => open(o.orderNumber)} data-testid="home-order-row">
                <span role="cell" className="hd-orders__no">
                  <b>{o.orderNumber}</b>
                  <small>{orderWhen(o.createdAt)}</small>
                </span>
                <span role="cell" className="hd-orders__who">
                  <span className="hd-avatar" aria-hidden="true">
                    {initials(o.customerName)}
                  </span>
                  <span className="hd-orders__name">{o.customerName || 'No name'}</span>
                </span>
                <span role="cell" className="hd-orders__items">
                  {o.items === null ? '' : `${o.items} item${o.items === 1 ? '' : 's'}`}
                </span>
                <span role="cell">
                  <span className={`hd-status hd-status--${o.status}`}>
                    <StatusDot status={o.status} />
                    {ORDER_STATUS_LABELS[o.status] ?? o.status}
                  </span>
                </span>
                <span role="cell" className="hd-num hd-orders__total">
                  {moneyText(o.total)}
                </span>
              </ActionLink>
            );
          })}
        </div>
      )}
    </div>
  );
}
