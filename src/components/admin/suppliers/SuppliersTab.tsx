import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../../contexts/AuthContext';
import { useToast } from '../../../hooks/useToast';
import { useSwrLoad } from '../../../hooks/useSwrLoad';
import { dhakaToday } from '../../../lib/inventory/api';
import { moneyText } from '../../../lib/money/format';
import type { LoadState } from '../../../lib/payouts';
import { parsePayAmount, previewPayment } from '../../../lib/suppliers/allocate';
import { addSupplier, deleteSupplierPayment, fetchPayAccounts, fetchSuppliersData, paySupplier, setSupplierDetails } from '../../../lib/suppliers/api';
import { summarise, supplierCountry, totalOwed, type SupplierSummary } from '../../../lib/suppliers/summary';
import type { PayAccount, SuppliersData } from '../../../lib/suppliers/types';
import { ConfirmSheet } from '../OrderActionCards';
import { RenameSupplierDialog } from '../inventory/RenameSupplierDialog';
import { AdminPageHeader, EmptyState, SkeletonRows } from '../ui/AdminUi';
import { AddSupplierScreen, PayFormScreen, ReviewScreen, SupplierScreen, SuppliersListScreen, type PayDraft, type SupplierDraft } from './SupplierScreens';
import '../../../styles/batch77-admin.css';

/**
 * Admin → Suppliers (Batch 77). Which screen is open lives in the URL
 * (?tab=suppliers&s=<view>&id=<supplier>), so phone Back and refresh keep
 * the place. Super Admin only: the menu shows it only for the real admin
 * role and every database function checks is_admin() again.
 */
type SupView = 'list' | 'add' | 'edit' | 'supplier' | 'pay';
const VIEWS: readonly SupView[] = ['list', 'add', 'edit', 'supplier', 'pay'];

function useSuppliersNav() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const raw = searchParams.get('s') ?? 'list';
  const view: SupView = (VIEWS as readonly string[]).includes(raw) ? (raw as SupView) : 'list';
  const id = searchParams.get('id');
  const from = searchParams.get('from');

  const open = useCallback(
    (next: SupView, nextId?: string | null, options: { replace?: boolean; from?: string } = {}) => {
      const params = new URLSearchParams(location.search);
      params.set('tab', 'suppliers');
      if (next === 'list') params.delete('s');
      else params.set('s', next);
      if (nextId) params.set('id', nextId);
      else params.delete('id');
      if (options.from) params.set('from', options.from);
      else params.delete('from');
      navigate({ search: `?${params.toString()}` }, { replace: options.replace });
      window.scrollTo(0, 0);
    },
    [location.search, navigate]
  );

  /** Back: the previous screen when there is one, else the list. */
  const back = useCallback(() => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) {
      navigate(-1);
      return;
    }
    open('list', null, { replace: true });
  }, [navigate, open]);

  return { view, id, from, open, back, navigate };
}

export function SuppliersTab() {
  const { session, isAdmin } = useAuth();
  const { showToast } = useToast();
  const { view, id, from, open, back, navigate } = useSuppliersNav();
  const load = useSwrLoad<LoadState<SuppliersData>>(session && isAdmin ? `suppliers:${session.user.id}` : null, fetchSuppliersData, {
    keep: (answer) => answer.kind === 'ready',
  });
  const [deleting, setDeleting] = useState<{ id: string; amount: number } | null>(null);
  const [isRenaming, setIsRenaming] = useState(false);

  const state = load.data;
  const data = state?.kind === 'ready' ? state.data : null;
  const summaries = useMemo(() => (data ? data.suppliers.map(summarise) : []), [data]);

  if (!isAdmin) {
    return <EmptyState icon="lock" title="Only the Super Admin can open Suppliers" />;
  }
  if (state === null) {
    return (
      <section className="sup" aria-label="Suppliers">
        <AdminPageHeader title="Suppliers" />
        <SkeletonRows rows={5} thumb={false} />
      </section>
    );
  }
  if (state.kind === 'no-db') {
    return (
      <section className="sup" aria-label="Suppliers">
        <AdminPageHeader title="Suppliers" />
        <EmptyState icon="alert" title="Run the SQL in reports/batch-77.txt first" />
      </section>
    );
  }
  if (state.kind === 'error' || !data) {
    return (
      <section className="sup" aria-label="Suppliers">
        <AdminPageHeader title="Suppliers" />
        <EmptyState icon="alert" title="Could not load suppliers" hint={state.kind === 'error' ? state.message : undefined} />
      </section>
    );
  }

  const current = id ? summaries.find((s) => s.row.id === id) ?? null : null;

  if (view === 'add' || (view === 'edit' && current)) {
    return (
      <SupplierFormView
        key={`${view}:${id ?? ''}`}
        existing={view === 'edit' ? current : null}
        onBack={back}
        onSaved={async (savedId) => {
          await load.reload();
          if (view === 'edit') back();
          else open('supplier', savedId, { replace: true });
        }}
      />
    );
  }

  if (view === 'pay') {
    return (
      <PayView
        key={id ?? 'any'}
        summaries={summaries}
        startSupplier={current?.row.id ?? ''}
        fixedSupplier={from === 'supplier' && current !== null}
        fresh={!load.fromCopy}
        onBack={back}
        onSaved={async (supplierId) => {
          await load.reload();
          showToast('Payment saved');
          // From the supplier page: back to it. From Home: replace the form
          // with the supplier page. Either way the new payment is on top.
          if (from === 'supplier') navigate(-1);
          else open('supplier', supplierId, { replace: true });
        }}
      />
    );
  }

  if (view === 'supplier' && current) {
    const removing = deleting ? current.row.payments.find((p) => p.id === deleting.id) ?? null : null;
    return (
      <>
        <SupplierScreen
          summary={current}
          onBack={back}
          onPay={() => open('pay', current.row.id, { from: 'supplier' })}
          onSetCountry={() => open('edit', current.row.id)}
          onRename={() => setIsRenaming(true)}
          onDelete={(paymentId) => {
            const p = current.row.payments.find((x) => x.id === paymentId);
            if (p) setDeleting({ id: p.id, amount: p.amount });
          }}
        />
        {isRenaming && (
          <RenameSupplierDialog
            supplierId={current.row.id}
            currentName={current.row.name}
            onClose={() => setIsRenaming(false)}
            onRenamed={async (newName, lots) => {
              setIsRenaming(false);
              await load.reload();
              showToast(`Renamed to ${newName} (${lots} ${lots === 1 ? 'lot' : 'lots'}) — written to the Activity Log`);
            }}
          />
        )}
        <ConfirmSheet
          isOpen={deleting !== null}
          title={`Delete the payment of ${moneyText(deleting?.amount ?? 0)}?`}
          typeToConfirm={String(Math.round(deleting?.amount ?? 0))}
          keepLabel="Keep"
          confirmLabel="Delete"
          danger
          onConfirm={async () => {
            if (!deleting) return;
            const answer = await deleteSupplierPayment(deleting.id, Math.round(deleting.amount));
            if (!answer.ok) {
              showToast(answer.error ?? 'Could not delete', 'error');
              return;
            }
            setDeleting(null);
            await load.reload();
            showToast('Payment deleted — written to the Activity Log');
          }}
          onClose={() => setDeleting(null)}
        >
          <p className="adm-csheet__text">
            {removing ? `${moneyText(removing.amount)} goes back to ${removing.account}. ` : ''}
            The lots go back to exactly what they owed before this payment.
          </p>
        </ConfirmSheet>
      </>
    );
  }

  return (
    <SuppliersListScreen
      summaries={summaries}
      total={totalOwed(data)}
      unlinked={data.unlinked}
      onOpenSupplier={(supplierId) => open('supplier', supplierId)}
      onAdd={() => open('add')}
    />
  );
}

function SupplierFormView({
  existing,
  onBack,
  onSaved,
}: {
  existing: SupplierSummary | null;
  onBack: () => void;
  onSaved: (id: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<SupplierDraft>(() => ({
    name: existing?.row.name ?? '',
    country: existing ? supplierCountry(existing.row.country) : null,
    phone: existing?.row.phone ?? '',
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!draft.country || saving) return;
    setSaving(true);
    setError(null);
    const answer = existing
      ? await setSupplierDetails({ id: existing.row.id, country: draft.country, phone: draft.phone })
      : await addSupplier({ name: draft.name, country: draft.country, phone: draft.phone });
    if (!answer.ok) {
      setSaving(false);
      setError(answer.error ?? 'Could not save the supplier.');
      return;
    }
    await onSaved(existing ? existing.row.id : String(answer.data ?? ''));
  };

  return <AddSupplierScreen mode={existing ? 'edit' : 'add'} draft={draft} onChange={setDraft} onBack={onBack} onSave={() => void save()} saving={saving} error={error} />;
}

function PayView({
  summaries,
  startSupplier,
  fixedSupplier,
  fresh,
  onBack,
  onSaved,
}: {
  summaries: readonly SupplierSummary[];
  startSupplier: string;
  fixedSupplier: boolean;
  /** The numbers are fresh (not the copy shown while loading). */
  fresh: boolean;
  onBack: () => void;
  onSaved: (supplierId: string) => Promise<void>;
}) {
  const today = dhakaToday();
  const [accounts, setAccounts] = useState<PayAccount[] | null>(null);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [draft, setDraft] = useState<PayDraft>({ supplierId: startSupplier, amount: '', accountId: '', date: today, note: '' });
  const [step, setStep] = useState<'form' | 'review'>('form');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetchPayAccounts().then((answer) => {
      if (!alive) return;
      if (answer.kind !== 'ready') {
        setAccountsError(answer.kind === 'error' ? answer.message : 'The Money database step has not been run.');
        return;
      }
      setAccounts(answer.data);
      const cash = answer.data.find((a) => /cash/i.test(a.name)) ?? answer.data[0];
      if (cash) setDraft((d) => (d.accountId ? d : { ...d, accountId: cash.id }));
    });
    return () => {
      alive = false;
    };
  }, []);

  if (accountsError) {
    return (
      <section className="sup" aria-label="Supplier payment">
        <AdminPageHeader title="Supplier payment" onBack={onBack} />
        <EmptyState icon="alert" title="Could not load the accounts" hint={accountsError} />
      </section>
    );
  }
  if (accounts === null) {
    return (
      <section className="sup" aria-label="Supplier payment">
        <AdminPageHeader title="Supplier payment" onBack={onBack} />
        <SkeletonRows rows={5} thumb={false} />
      </section>
    );
  }

  const chosen = summaries.find((s) => s.row.id === draft.supplierId) ?? null;
  const account = accounts.find((a) => a.id === draft.accountId) ?? null;
  const amount = parsePayAmount(draft.amount);

  if (step === 'review' && chosen && account && amount !== null) {
    const preview = previewPayment(chosen.row.opening, chosen.row.lots, chosen.row.payments, { amount, paid_on: draft.date });
    const save = async () => {
      if (saving) return;
      setSaving(true);
      setError(null);
      const answer = await paySupplier({ supplierId: chosen.row.id, amount, accountId: account.id, date: draft.date, note: draft.note });
      if (!answer.ok) {
        // The form stays filled in; the message says what went wrong.
        setSaving(false);
        setError(answer.error ?? 'Could not save the payment.');
        return;
      }
      await onSaved(chosen.row.id);
    };
    return (
      <ReviewScreen
        supplierName={chosen.row.name}
        amount={amount}
        account={account}
        date={draft.date}
        preview={preview}
        onBack={() => {
          setError(null);
          setStep('form');
        }}
        onSave={() => void save()}
        saving={saving}
        error={error}
      />
    );
  }

  return (
    <PayFormScreen
      summaries={summaries}
      fixedSupplier={fixedSupplier}
      draft={draft}
      onChange={setDraft}
      accounts={accounts}
      today={today}
      onBack={onBack}
      onReview={() => {
        setStep('review');
        window.scrollTo(0, 0);
      }}
      canReview={fresh}
    />
  );
}
