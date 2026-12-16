import type { FormEvent } from 'react';
import { useRememberPageScroll } from '../../../hooks/useRememberPlace';
import { moneyText } from '../../../lib/money/format';
import { OPENING_CODE, cleanAmountInput, parsePayAmount, type PaymentPreview } from '../../../lib/suppliers/allocate';
import { sharesText, shortDate, unpaidText, type SupplierSummary } from '../../../lib/suppliers/summary';
import { SUPPLIER_COUNTRIES, type PayAccount, type SupplierCountry } from '../../../lib/suppliers/types';
import { AdminPageHeader, EmptyState } from '../ui/AdminUi';

/*
 * Batch 77: the six Suppliers screens, drawn only from what they are given
 * (no database calls here), so the unit tests render them from made-up
 * data. SuppliersTab loads the data and does the saving.
 * One orange button per screen: Add supplier, Save supplier, Pay supplier,
 * Review, Save payment.
 */

/** ৳13,000, or "Credit ৳500" when the supplier owes Naeem. */
export function owedText(owed: number): string {
  return owed < 0 ? `Credit ${moneyText(-owed)}` : moneyText(owed);
}

function CountryTag({ country }: { country: SupplierCountry | null }) {
  if (!country) return <span className="sup-ctry sup-ctry--unset">Set country</span>;
  return <span className="sup-ctry">{country}</span>;
}

/* ------------------------------------------------------------ 2. list */

export function SuppliersListScreen({
  summaries,
  total,
  unlinked,
  onOpenSupplier,
  onAdd,
}: {
  summaries: readonly SupplierSummary[];
  total: number;
  unlinked: { owed: number; lots: number };
  onOpenSupplier: (id: string) => void;
  onAdd: () => void;
}) {
  // Fix 96 Part D: Back from a supplier finds the list where it was.
  useRememberPageScroll('suppliers.list', true);
  const rows = [...summaries].sort((a, b) => b.owed - a.owed || a.row.name.localeCompare(b.row.name));
  return (
    <section className="sup" aria-label="Suppliers" data-testid="sup-list">
      <AdminPageHeader title="Suppliers" />
      <div className="sup-card">
        <div className="sup-lbl">Total owed</div>
        <div className="sup-big" data-testid="sup-total">
          {owedText(total)}
        </div>
      </div>
      {rows.length === 0 && unlinked.owed === 0 ? (
        <EmptyState icon="suppliers" title="No suppliers yet" hint="Add a supplier here, or type one on a new lot." />
      ) : (
        <div className="sup-card sup-card--list">
          {rows.map((s) => (
            <button key={s.row.id} type="button" className="sup-sup" onClick={() => onOpenSupplier(s.row.id)} data-testid="sup-row">
              <span className="sup-sup__main">
                <span className="sup-sup__name">
                  {s.row.name}
                  <CountryTag country={s.country} />
                </span>
                <small>{unpaidText(s)}</small>
              </span>
              <span className={`sup-owe${s.owed <= 0 ? ' sup-owe--dim' : ''}`}>{s.owed === 0 ? moneyText(0) : owedText(s.owed)}</span>
            </button>
          ))}
          {unlinked.owed !== 0 && (
            <div className="sup-sup sup-sup--static" data-testid="sup-unlinked">
              <span className="sup-sup__main">
                <span className="sup-sup__name">No supplier picked</span>
                <small>
                  {unlinked.lots} {unlinked.lots === 1 ? 'lot' : 'lots'} with no supplier. Pick one on each lot.
                </small>
              </span>
              <span className="sup-owe">{owedText(unlinked.owed)}</span>
            </div>
          )}
        </div>
      )}
      <button type="button" className="adm-btn adm-btn--primary sup-full" onClick={onAdd} data-testid="sup-add">
        Add supplier
      </button>
    </section>
  );
}

/* ---------------------------------------------- 3. add / set country */

export interface SupplierDraft {
  name: string;
  country: SupplierCountry | null;
  phone: string;
}

export function AddSupplierScreen({
  mode,
  draft,
  onChange,
  onBack,
  onSave,
  saving,
  error,
}: {
  /** 'edit' = Set country / phone of a supplier that exists (name fixed). */
  mode: 'add' | 'edit';
  draft: SupplierDraft;
  onChange: (next: SupplierDraft) => void;
  onBack: () => void;
  onSave: () => void;
  saving: boolean;
  error: string | null;
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave();
  };
  const ready = draft.name.trim() !== '' && draft.country !== null && !saving;
  return (
    <section className="sup" aria-label={mode === 'add' ? 'Add supplier' : 'Supplier details'} data-testid="sup-add-screen">
      <AdminPageHeader title={mode === 'add' ? 'Add supplier' : 'Set country'} onBack={onBack} />
      <form onSubmit={submit} noValidate>
        <label className="sup-field">
          <span className="sup-lbl">Name</span>
          {mode === 'add' ? (
            <input
              className="sup-input"
              value={draft.name}
              onChange={(e) => onChange({ ...draft, name: e.target.value })}
              maxLength={120}
              autoComplete="off"
              placeholder="e.g. Sydney supplier"
              data-testid="sup-name"
            />
          ) : (
            <span className="sup-v">{draft.name}</span>
          )}
        </label>
        <div className="sup-field">
          <span className="sup-lbl" id="sup-country-label">
            Country
          </span>
          <div className="sup-opt" role="radiogroup" aria-labelledby="sup-country-label">
            {SUPPLIER_COUNTRIES.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={draft.country === c}
                className={draft.country === c ? 'is-on' : undefined}
                onClick={() => onChange({ ...draft, country: c })}
              >
                {c}
              </button>
            ))}
          </div>
        </div>
        <p className="sup-hint">Every lot you buy from this supplier gets this country automatically. You never type it again.</p>
        <label className="sup-field">
          <span className="sup-lbl">Phone (optional)</span>
          <input
            className="sup-input"
            type="tel"
            inputMode="tel"
            value={draft.phone}
            onChange={(e) => onChange({ ...draft, phone: e.target.value })}
            maxLength={30}
            autoComplete="off"
            placeholder="+61 ..."
            data-testid="sup-phone"
          />
        </label>
        {error && (
          <p className="sup-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="adm-btn adm-btn--primary sup-full" disabled={!ready} data-testid="sup-save">
          {saving ? 'Saving…' : 'Save supplier'}
        </button>
      </form>
    </section>
  );
}

/* ------------------------------------------------------ 4. supplier */

export function SupplierScreen({
  summary,
  onBack,
  onPay,
  onDelete,
  onSetCountry,
  onRename,
}: {
  summary: SupplierSummary;
  onBack: () => void;
  onPay: () => void;
  onDelete: (paymentId: string) => void;
  onSetCountry: () => void;
  /** Fix 95: opens Rename supplier. */
  onRename?: () => void;
}) {
  const { row, alloc, owed, country } = summary;
  const menu = [
    ...(country ? [{ label: 'Change country or phone', onSelect: onSetCountry }] : []),
    ...(onRename ? [{ label: 'Rename', onSelect: onRename }] : []),
  ];
  // The payment typed last is first (a new one shows at the top).
  const payments = [...row.payments].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.paid_on.localeCompare(a.paid_on));
  const lots = alloc.lots.filter((l) => l.id !== null || l.due > 0);
  return (
    <section className="sup" aria-label={row.name} data-testid="sup-page">
      <AdminPageHeader
        title={row.name}
        onBack={onBack}
        subtitle={row.phone ?? undefined}
        titleAside={
          country ? (
            <span className="sup-ctry">{country}</span>
          ) : (
            <button type="button" className="sup-ctry sup-ctry--unset" onClick={onSetCountry} data-testid="sup-set-country">
              Set country
            </button>
          )
        }
        menu={menu.length > 0 ? menu : undefined}
      />
      <div className="sup-card">
        <div className="sup-row">
          <div>
            <div className="sup-lbl">{owed < 0 ? 'Credit with this supplier' : 'Still owed'}</div>
            <div className="sup-big" data-testid="sup-owed">
              {moneyText(Math.abs(owed))}
            </div>
          </div>
          <button type="button" className="adm-btn adm-btn--primary" onClick={onPay} data-testid="sup-pay">
            Pay supplier
          </button>
        </div>
      </div>

      <div className="sup-card">
        <div className="sup-lbl sup-lbl--head">Payments</div>
        {payments.length === 0 ? (
          <p className="sup-empty">No payments yet.</p>
        ) : (
          payments.map((p) => {
            const shares = alloc.shares.get(p.id) ?? [];
            const used = shares.reduce((s, x) => s + Math.round(x.amount * 100), 0) / 100;
            const credit = Math.round((p.amount - used) * 100) / 100;
            const parts = [sharesText(shares, moneyText), credit > 0 ? `${moneyText(credit)} kept as credit` : ''].filter((t) => t !== '');
            return (
              <div key={p.id} className="sup-pay" data-testid="sup-payment">
                <div className="sup-pay__r">
                  <span>{moneyText(p.amount)}</span>
                  <button type="button" className="sup-undo" onClick={() => onDelete(p.id)} aria-label={`Delete the payment of ${moneyText(p.amount)}`}>
                    Delete
                  </button>
                </div>
                <div className="sup-pay__d">
                  {shortDate(p.paid_on)}, from {p.account}.{parts.length > 0 ? ` ${parts.join(', ')}` : ''}
                  {p.note ? ` · ${p.note}` : ''}
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="sup-card">
        <div className="sup-lbl sup-lbl--head">Lots</div>
        {lots.length === 0 ? (
          <p className="sup-empty">No lots from this supplier yet.</p>
        ) : (
          lots.map((l) => (
            <div key={l.id ?? OPENING_CODE} className="sup-lot" data-testid="sup-lot">
              <div className="sup-row">
                <span className="sup-lot__n">{l.code}</span>
                {l.left <= 0 ? <span className="sup-tag sup-tag--ok">Paid</span> : <span className="sup-tag">{moneyText(l.left)} left</span>}
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

/* ------------------------------------------------------ 5. pay form */

export interface PayDraft {
  supplierId: string;
  amount: string;
  accountId: string;
  date: string;
  note: string;
}

export function PayFormScreen({
  summaries,
  fixedSupplier,
  draft,
  onChange,
  accounts,
  today,
  onBack,
  onReview,
  canReview,
}: {
  summaries: readonly SupplierSummary[];
  /** Opened from a supplier page: the supplier is set. */
  fixedSupplier: boolean;
  draft: PayDraft;
  onChange: (next: PayDraft) => void;
  accounts: readonly PayAccount[];
  today: string;
  onBack: () => void;
  onReview: () => void;
  /** False while the numbers are an old copy (fresh ones still loading). */
  canReview: boolean;
}) {
  const chosen = summaries.find((s) => s.row.id === draft.supplierId) ?? null;
  const amount = parsePayAmount(draft.amount);
  const amountBad = draft.amount.trim() !== '' && amount === null;
  const dateBad = draft.date === '' || draft.date > today;
  const ready = canReview && chosen !== null && amount !== null && draft.accountId !== '' && !dateBad;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready) onReview();
  };
  return (
    <section className="sup" aria-label="Supplier payment" data-testid="sup-pay-form">
      <AdminPageHeader title="Supplier payment" onBack={onBack} />
      <form onSubmit={submit} noValidate>
        <label className="sup-field">
          <span className="sup-lbl">Supplier</span>
          <span className="sup-v">
            {fixedSupplier && chosen ? (
              <span>{chosen.row.name}</span>
            ) : (
              <select className="sup-select" value={draft.supplierId} onChange={(e) => onChange({ ...draft, supplierId: e.target.value })} data-testid="sup-pay-supplier">
                <option value="">Pick a supplier…</option>
                {summaries.map((s) => (
                  <option key={s.row.id} value={s.row.id}>
                    {s.row.name}
                  </option>
                ))}
              </select>
            )}
            {chosen && <span className="sup-v__side">{chosen.owed < 0 ? owedText(chosen.owed) : `Owed ${moneyText(chosen.owed)}`}</span>}
          </span>
        </label>
        <label className="sup-field sup-field--amt">
          <span className="sup-lbl">Amount</span>
          <span className="sup-v">
            <span className="sup-amt">
              <span aria-hidden="true">৳</span>
              <input
                className="sup-input sup-input--amt"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                enterKeyHint="done"
                value={draft.amount}
                onChange={(e) => onChange({ ...draft, amount: cleanAmountInput(e.target.value) })}
                placeholder="0"
                aria-invalid={amountBad}
                data-testid="sup-pay-amount"
              />
            </span>
          </span>
        </label>
        {amountBad ? (
          <p className="sup-hint sup-hint--bad" role="alert">
            Type an amount above ৳0, with at most 2 decimals.
          </p>
        ) : (
          <p className="sup-hint">Paying more than owed? The extra stays as your credit with this supplier and is used on the next lot.</p>
        )}
        <div className="sup-field">
          <span className="sup-lbl" id="sup-from-label">
            Paid from
          </span>
          <div className="sup-seg" role="radiogroup" aria-labelledby="sup-from-label">
            {accounts.map((a) => (
              <button
                key={a.id}
                type="button"
                role="radio"
                aria-checked={draft.accountId === a.id}
                className={draft.accountId === a.id ? 'is-on' : undefined}
                onClick={() => onChange({ ...draft, accountId: a.id })}
              >
                {a.name}
              </button>
            ))}
          </div>
        </div>
        <label className="sup-field">
          <span className="sup-lbl">Date</span>
          <input
            className="sup-input"
            type="date"
            value={draft.date}
            max={today}
            onChange={(e) => onChange({ ...draft, date: e.target.value })}
            aria-invalid={dateBad}
            data-testid="sup-pay-date"
          />
        </label>
        <label className="sup-field">
          <span className="sup-lbl">Note (optional)</span>
          <input
            className="sup-input"
            value={draft.note}
            onChange={(e) => onChange({ ...draft, note: e.target.value })}
            maxLength={200}
            autoComplete="off"
            placeholder="e.g. part payment"
            data-testid="sup-pay-note"
          />
        </label>
        <button type="submit" className="adm-btn adm-btn--primary sup-full" disabled={!ready} data-testid="sup-review">
          Review
        </button>
      </form>
    </section>
  );
}

/* --------------------------------------------------------- 6. review */

export function ReviewScreen({
  supplierName,
  amount,
  account,
  date,
  preview,
  onBack,
  onSave,
  saving,
  error,
}: {
  supplierName: string;
  amount: number;
  account: PayAccount;
  date: string;
  preview: PaymentPreview;
  onBack: () => void;
  onSave: () => void;
  saving: boolean;
  error: string | null;
}) {
  return (
    <section className="sup" aria-label="Check payment" data-testid="sup-review-screen">
      <AdminPageHeader title="Check payment" onBack={onBack} />
      <div className="sup-card sup-sum">
        <div className="sup-lbl">Paying {supplierName}</div>
        <div className="sup-sum__a" data-testid="sup-review-amount">
          {moneyText(amount)}
        </div>
        <div className="sup-sum__d">
          from {account.name}, {shortDate(date)}
        </div>
      </div>
      <div className="sup-card">
        <div className="sup-lbl sup-lbl--head">Oldest lot first</div>
        {preview.shares.length === 0 ? (
          <p className="sup-empty">No lot is unpaid, so all of it stays as credit.</p>
        ) : (
          preview.shares.map((s) => {
            const done = s.leftAfter <= 0;
            const pct = s.due > 0 ? Math.min(100, Math.max(0, (s.paidAfter / s.due) * 100)) : 100;
            return (
              <div key={s.id ?? OPENING_CODE} className="sup-lot" data-testid="sup-review-lot">
                <div className="sup-row">
                  <span className="sup-lot__n">{s.code}</span>
                  <span className={`sup-tag${done ? ' sup-tag--ok' : ''}`}>{done ? 'Fully paid' : 'Part paid'}</span>
                </div>
                <div className="sup-lot__d">
                  {moneyText(s.paidAfter)} of {moneyText(s.due)}
                  {done ? '' : `, ${moneyText(s.leftAfter)} left`}
                </div>
                <div className="sup-bar" aria-hidden="true">
                  <i style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })
        )}
      </div>
      <div className="sup-card sup-card--after">
        <div className="sup-after">
          <span>Owed before</span>
          <b>{owedText(preview.owedBefore)}</b>
        </div>
        <div className="sup-after">
          <span>Owed after</span>
          <b data-testid="sup-review-after">{moneyText(Math.max(0, preview.owedAfter))}</b>
        </div>
        {preview.creditAfter > 0 && (
          <div className="sup-after" data-testid="sup-review-credit">
            <span>Credit with this supplier</span>
            <b>{moneyText(preview.creditAfter)}</b>
          </div>
        )}
        <div className="sup-after">
          <span>{account.name} after</span>
          <b data-testid="sup-review-account">{moneyText(account.balance - amount)}</b>
        </div>
      </div>
      {error && (
        <p className="sup-error" role="alert" data-testid="sup-review-error">
          {error}
        </p>
      )}
      <button type="button" className="adm-btn adm-btn--primary sup-full" onClick={onSave} disabled={saving} data-testid="sup-save-payment">
        {saving ? 'Saving…' : 'Save payment'}
      </button>
    </section>
  );
}
