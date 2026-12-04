import { useCallback, useState } from 'react';
import { AdminFormPage } from '../AdminFormPage';
import { NewOrderForm, type NewOrderFormState, type NewOrderPick } from '../NewOrderForm';
import { formatTaka } from '../../../lib/format';
import { itemsWord } from '../../../lib/newOrderLook';

const FORM_ID = 'new-order-form';

interface NewOrderPageProps {
  onBack: () => void;
  /** After saving: open the new order (its detail on the Orders list). */
  onCreated: (orderId: string) => void | Promise<void>;
  /** Fix 74.1: opened from a customer page (?customer=…&q=…&phone=…). */
  pickCustomer?: NewOrderPick | null;
}

/** Batch 32 Part 3: /admin/orders/new. Batch 63: on a computer Create order
 *  sits in the Delivery and payment card (not the top bar); on a phone the
 *  bottom bar shows "Total · N items" and the total beside it. Fix 72.9:
 *  "Taken for myself" shows the total at cost and Save. */
export function NewOrderPage({ onBack, onCreated, pickCustomer = null }: NewOrderPageProps) {
  const [state, setState] = useState<NewOrderFormState>({ canSave: false, isSaving: false, itemCount: 0, total: 0, ownerUse: false });
  const onState = useCallback((next: NewOrderFormState) => setState(next), []);
  return (
    <AdminFormPage
      title="New order"
      backLabel="Back to orders"
      onBack={onBack}
      testId="new-order-page"
      className="nord-page"
      headerPrimary={false}
      dockLead={
        <div className="nord-dock-lead" data-testid="nord-dock-lead">
          <span>{state.ownerUse ? 'Total at cost' : 'Total'} · {itemsWord(state.itemCount)}</span>
          <b>{formatTaka(state.total)}</b>
        </div>
      }
      primary={{ label: state.ownerUse ? 'Save' : 'Create order', formId: FORM_ID, disabled: !state.canSave, busy: state.isSaving }}
    >
      <NewOrderForm formId={FORM_ID} onState={onState} onCreated={onCreated} pickCustomer={pickCustomer} />
    </AdminFormPage>
  );
}
