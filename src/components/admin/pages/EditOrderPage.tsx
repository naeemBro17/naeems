import { useCallback, useEffect, useState } from 'react';
import { AdminFormPage } from '../AdminFormPage';
import { EditOrderForm, type EditOrderState } from '../EditOrderForm';
import { useAuth } from '../../../contexts/AuthContext';
import { fetchAdminOrderDetail, fetchOrderIdByNumber } from '../../../lib/adminData';
import { fetchOrderPayments, type OrderPayment } from '../../../lib/payments';
import { formatTaka } from '../../../lib/format';
import { itemsWord } from '../../../lib/newOrderLook';
import type { OrderWithDetails } from '../../../types';

const FORM_ID = 'edit-order-form';

interface EditOrderPageProps {
  orderNumber: string;
  onBack: () => void;
  /** After saving (or when nothing changed): back to the order. */
  onDone: (orderId: string, orderNumber: string) => void;
}

/** Batch 32 Part 3: /admin/orders/:orderNumber/edit. */
export function EditOrderPage({ orderNumber, onBack, onDone }: EditOrderPageProps) {
  const { isAdmin, can } = useAuth();
  const [order, setOrder] = useState<OrderWithDetails | null>(null);
  const [payments, setPayments] = useState<OrderPayment[] | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing'>('loading');
  const [state, setState] = useState<EditOrderState>({ canSave: false, isSaving: false, total: null, items: 0 });
  const onState = useCallback((next: EditOrderState) => setState(next), []);
  // Fix 169: the order date sits in the top bar; the form draws it there.
  const [dateSlot, setDateSlot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const id = await fetchOrderIdByNumber(orderNumber);
      const [detail, pays] = id ? await Promise.all([fetchAdminOrderDetail(id), fetchOrderPayments(id)]) : [null, null];
      if (!alive) return;
      setOrder(detail);
      setPayments(pays);
      setStatus(detail ? 'ready' : 'missing');
    })();
    return () => {
      alive = false;
    };
  }, [orderNumber]);

  return (
    <AdminFormPage
      title={`Edit ${orderNumber}`}
      backLabel="Back to the order"
      onBack={onBack}
      testId="edit-order-page"
      className="nord-page e69-page"
      headerExtra={<span className="e69-date" ref={setDateSlot} />}
      headerPrimary={false}
      dockLead={
        state.total !== null ? (
          <div className="e69-lead" data-testid="edit-order-dock">
            <small>New total · {itemsWord(state.items)}</small>
            <b>{formatTaka(state.total)}</b>
          </div>
        ) : undefined
      }
      primary={
        order ? { label: 'Save changes', formId: FORM_ID, disabled: !state.canSave, busy: state.isSaving } : undefined
      }
    >
      {status === 'loading' && (
        <div className="adm-fpage__notice" role="status" aria-label="Loading">
          <span className="spinner spinner--large" aria-hidden="true" />
        </div>
      )}
      {status === 'missing' && <p className="adm-fpage__notice">Order {orderNumber} was not found.</p>}
      {order && (
        <EditOrderForm
          order={order}
          isAdmin={isAdmin === true}
          formId={FORM_ID}
          onState={onState}
          dateSlot={dateSlot}
          payments={payments}
          canAddPayment={can('change_order_status')}
          onUnchanged={() => onDone(order.id, order.order_number)}
          onSaved={() => onDone(order.id, order.order_number)}
        />
      )}
    </AdminFormPage>
  );
}
