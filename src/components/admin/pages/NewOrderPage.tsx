import { useCallback, useState } from 'react';
import { AdminFormPage } from '../AdminFormPage';
import { NewOrderForm, type NewOrderFormState, type NewOrderPick } from '../NewOrderForm';

const FORM_ID = 'new-order-form';

interface NewOrderPageProps {
  onBack: () => void;
  /** After saving: open the new order (its detail on the Orders list). */
  onCreated: (orderId: string) => void | Promise<void>;
  /** Fix 74.1: opened from a customer page (?customer=…&q=…&phone=…). */
  pickCustomer?: NewOrderPick | null;
}

/** Batch 32 Part 3: /admin/orders/new. Fix 96: the form draws its own
 *  Create order — in the Summary card on a computer, in a bottom bar with
 *  the total and the reason it can't be created yet on a phone — so the
 *  page has no docked button. "Discard draft" opens a fresh form. */
export function NewOrderPage({ onBack, onCreated, pickCustomer = null }: NewOrderPageProps) {
  const [, setState] = useState<NewOrderFormState>({ canSave: false, isSaving: false, itemCount: 0, total: 0, ownerUse: false });
  const onState = useCallback((next: NewOrderFormState) => setState(next), []);
  const [formKey, setFormKey] = useState(0);
  return (
    <AdminFormPage title="New order" backLabel="Back to orders" onBack={onBack} testId="new-order-page" className="nord-page" headerPrimary={false}>
      <NewOrderForm
        key={formKey}
        formId={FORM_ID}
        onState={onState}
        onCreated={onCreated}
        pickCustomer={pickCustomer}
        onReset={() => setFormKey((k) => k + 1)}
      />
    </AdminFormPage>
  );
}
