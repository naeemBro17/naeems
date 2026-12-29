import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { adminPath } from '../../../lib/adminPages';
import { sectionPath, type AdminSection } from '../../../lib/adminNav';
import { moneyText } from '../../../lib/money/format';
import { ORDER_STATUS_LABELS } from '../../../lib/orderStatus';
import { StatusDot } from '../../orders/orderStatusStyle';
import { fetchRecentOrders, type RecentOrder } from '../../../lib/homeRecentOrders';
import { orderWhen } from '../../../lib/homeDash';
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
    <div className="adm-ocard hd-card n66-card" data-testid="home-recent-orders">
      <div className="hd-card__head n66-h">
        <i className="n66-mk n66-gry" aria-hidden="true" />
        <h2 className="hd-card__title">Recent orders</h2>
        <ActionLink className="n66-lk n66-h__end" to={sectionPath('orders')} onOpen={() => onOpen('orders')}>
          All orders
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
        <div className="hd-orders n66-ro" role="table" aria-label="Recent orders">
          {rows.map((o) => {
            const to = adminPath.order(o.orderNumber);
            return (
              <ActionLink key={o.id} className="n66-at n66-ro__row" role="row" to={to} onOpen={() => open(o.orderNumber)} data-testid="home-order-row">
                <span role="cell" className="n66-ro__main">
                  <span className="n66-ro__name">{o.customerName || 'No name'}</span>
                  <span className="n66-sb">
                    {orderWhen(o.createdAt)} · <StatusDot status={o.status} /> {ORDER_STATUS_LABELS[o.status] ?? o.status} · {o.orderNumber}
                    {o.items === null ? '' : ` · ${o.items} item${o.items === 1 ? '' : 's'}`}
                  </span>
                </span>
                <b role="cell" className="n66-ro__total">
                  {moneyText(o.total)}
                </b>
              </ActionLink>
            );
          })}
        </div>
      )}
    </div>
  );
}
