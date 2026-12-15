import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { reminderOrderId } from '../../../lib/kaarbarOrders';
import { useToast } from '../../../hooks/useToast';
import { useAuth } from '../../../contexts/AuthContext';
import { useProducts } from '../../../contexts/ProductContext';
import { copyToClipboard } from '../../../lib/clipboard';
import { openExternal } from '../../../lib/expertLinks';
import { dhakaToday } from '../../../lib/inventory/api';
import { addDuePayment, deleteDuePayment, fetchCustomerDues, fetchCustomerHistory, fetchDueLink, recordReminder } from '../../../lib/money/api';
import { customerBalanceLink, dayText, moneyText, parseAmount, reminderMessage, reminderWhatsAppUrl } from '../../../lib/money/format';
import type { CustomerDue, CustomerMoneyHistory } from '../../../lib/money/types';
import { usePayAccounts } from './LotPayments';
import { ConfirmSheet } from '../OrderActionCards';
import { CorrectBalanceSheet } from './CorrectBalanceSheet';

function dhakaDayOf(iso: string): string {
  return dayText(dhakaToday(new Date(iso)));
}

/**
 * Fix 74.1: what the due card knows (dues, history), the reminder text and
 * Send / Copy (with their logging) — shared by the profile's money card
 * and the customer page's Reminder button. The reminder opens WhatsApp on
 * `whatsappPhone` (the number picked for WhatsApp; the main number when
 * none is picked); the reminder is still filed under the customer's phone.
 */
export function useDueReminder({
  customerKey,
  name,
  phone,
  orderDue,
  whatsappPhone,
}: {
  customerKey: string;
  name: string;
  phone: string;
  orderDue: number;
  whatsappPhone?: string;
}) {
  const { showToast } = useToast();
  const { settings } = useProducts();
  const [due, setDue] = useState<CustomerDue | null>(null);
  const [history, setHistory] = useState<CustomerMoneyHistory | null>(null);
  const [token, setToken] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [dues, hist, secret] = await Promise.all([
      fetchCustomerDues(),
      fetchCustomerHistory(customerKey, phone),
      fetchDueLink(customerKey),
    ]);
    setDue(dues.get(customerKey) ?? null);
    setHistory(hist);
    setToken(secret);
  }, [customerKey, phone]);

  useEffect(() => {
    void load();
  }, [load]);

  const previous = history?.previous_left ?? 0;
  const sitesDue = due?.order_due ?? orderDue;
  const total = sitesDue + previous;
  // Batch 74: the history still notes the latest unpaid website order
  // (never an old Kaarbar one).
  const orderId = reminderOrderId(sitesDue, due);
  // Fix 94: the link opens the customer's balance page (every unpaid order,
  // old Kaarbar dues as one earlier balance), by the customer's secret.
  const link = token && total > 0 ? customerBalanceLink(window.location.origin, token) : null;
  const text = reminderMessage(settings.due_reminder_template ?? '', {
    name,
    due: total,
    date: dhakaToday(),
    link,
    number: settings.shop_bkash_number ?? '',
  });
  const waUrl = reminderWhatsAppUrl(whatsappPhone || phone, text);

  const send = async () => {
    if (!waUrl) return;
    openExternal(waUrl);
    const answer = await recordReminder({ customerKey, phone, amount: total, orderId, how: 'whatsapp' });
    if (!answer.ok) showToast(answer.error ?? 'The reminder was not written in the history', 'error');
    await load();
  };

  const copy = async () => {
    const ok = await copyToClipboard(text);
    showToast(ok ? 'Message copied' : 'Could not copy', ok ? 'success' : 'error');
    if (ok) {
      await recordReminder({ customerKey, phone, amount: total, orderId, how: 'copied' });
      await load();
    }
  };

  return { due, history, previous, sitesDue, total, text, waUrl, send, copy, load };
}

export type DueReminder = ReturnType<typeof useDueReminder>;

/** Fix 74.1: the reminder message with Send / Copy and the reminders
 *  already sent (the customer page's Reminder sheet). */
export function DueReminderBody({ reminder }: { reminder: DueReminder }) {
  const { history, total, text, waUrl, send, copy } = reminder;
  return (
    <div className="inv-stack money-due" data-testid="customer-due-reminder">
      {total > 0 && (
        <>
          <pre className="money-message" data-testid="customer-reminder-text">
            {text}
          </pre>
          <div className="inv-actions">
            <button type="button" className="adm-btn adm-btn--primary" onClick={() => void send()} disabled={!waUrl} data-testid="customer-send-reminder">
              Send due reminder
            </button>
            <button type="button" className="adm-btn" onClick={() => void copy()} data-testid="customer-copy-reminder">
              Copy message
            </button>
          </div>
          {!waUrl && <p className="inv-muted">This customer has no phone number WhatsApp can use.</p>}
        </>
      )}
      {history && history.reminders.length > 0 && (
        <div className="inv-stack" data-testid="customer-reminders">
          <p className="inv-muted">Reminders</p>
          {history.reminders.map((r) => (
            <p key={r.at} className="money-history">
              Due reminder {r.how === 'whatsapp' ? 'sent' : 'copied'}, {moneyText(r.amount)}, {dhakaDayOf(r.at)}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Batch 41 Part 4: on the customer page (only with "View profit & costs"):
 * what they owe (site orders + previous balance), "Send due reminder"
 * (WhatsApp with the Settings text and a link to their own order page on
 * this site), "Copy message", the reminders already sent, and money
 * received against a previous balance. (Batch 58's "Credit" line is gone:
 * Batch 60 puts money paid above an order into the customer's wallet.)
 * Fix 74.1: it lives on the profile page's MONEY. The reminder message and
 * its history moved to the customer page's Reminder button; the previous
 * balance payment is also offered by its Receive payment button.
 */
export function CustomerDueCard({
  customerKey,
  name,
  phone,
  orderDue,
  showReminder = true,
  whatsappPhone,
}: {
  customerKey: string;
  name: string;
  phone: string;
  /** The site orders' due the page already shows. */
  orderDue: number;
  showReminder?: boolean;
  whatsappPhone?: string;
}) {
  const { showToast } = useToast();
  const accounts = usePayAccounts();
  const reminder = useDueReminder({ customerKey, name, phone, orderDue, whatsappPhone });
  const { history, previous, sitesDue, total, load } = reminder;
  const [paying, setPaying] = useState(false);
  const [amount, setAmount] = useState('');
  const [accountId, setAccountId] = useState('');
  const [date, setDate] = useState(dhakaToday());
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<{ id: string; amount: number } | null>(null);
  const { isAdmin } = useAuth();
  const [correcting, setCorrecting] = useState(false);

  useEffect(() => {
    if (!accountId && accounts.length > 0) setAccountId(accounts[0].id);
  }, [accounts, accountId]);

  if (!history) return null;

  const pay = async (e: FormEvent) => {
    e.preventDefault();
    const value = parseAmount(amount);
    if (value === null || value <= 0) {
      showToast('Type an amount above 0', 'error');
      return;
    }
    setSaving(true);
    const answer = await addDuePayment({ phone, amount: value, accountId, date, note });
    setSaving(false);
    if (!answer.ok) {
      showToast(answer.error ?? 'Could not save', 'error');
      return;
    }
    showToast(`Previous balance paid: ${moneyText(value)}`);
    setPaying(false);
    setAmount('');
    setNote('');
    await load();
  };

  const openCorrect = () => setCorrecting(true);

  const remove = async () => {
    if (!deleting) return;
    const answer = await deleteDuePayment(deleting.id, Math.round(deleting.amount));
    if (!answer.ok) {
      showToast(answer.error ?? 'Could not delete', 'error');
      return;
    }
    setDeleting(null);
    showToast('Payment deleted');
    await load();
  };

  return (
    <div className="adm-ocard inv-stack money-due" data-testid="customer-due-card">
      <h3 className="adm-group__title">TO RECEIVE</h3>
      <div className="inv-line">
        <span>Site orders</span>
        <span>{moneyText(sitesDue)}</span>
      </div>
      {(previous !== 0 || history.previous.length > 0 || history.corrections.length > 0 || (isAdmin && history.phone_key !== null)) && (
        <div className="inv-line money-prev-line">
          <span>Previous balance</span>
          <span className="money-prev-line__amount">
            <span data-testid="customer-previous-balance">{moneyText(previous)}</span>
            {/* Batch 50: Super Admin only — the server checks the role and the password too. */}
            {isAdmin && history.phone_key !== null && (
              <button type="button" className="adm-btn adm-btn--ghost adm-btn--sm" onClick={openCorrect} data-testid="customer-previous-edit">
                Edit
              </button>
            )}
          </span>
        </div>
      )}
      <div className="inv-line inv-line--total">
        <span>Total due</span>
        <b data-testid="customer-total-due">{moneyText(total)}</b>
      </div>

      {showReminder && <DueReminderBody reminder={reminder} />}

      {history.corrections.length > 0 && (
        <div className="inv-stack" data-testid="customer-corrections">
          <p className="inv-muted">Corrections</p>
          {history.corrections.map((c) => (
            <div key={c.id} className="inv-line">
              <span>
                {dhakaDayOf(c.at)}
                {c.note ? ` · ${c.note}` : ''}
                {c.by ? ` · ${c.by}` : ''}
              </span>
              <span>
                {moneyText(c.old_amount)} → {moneyText(c.new_amount)}
              </span>
            </div>
          ))}
        </div>
      )}

      {history.payments.length > 0 && (
        <div className="inv-stack">
          <p className="inv-muted">Previous balance payments</p>
          {history.payments.map((p) => (
            <div key={p.id} className="inv-line">
              <span>
                {dayText(p.date)} · {p.account}
                {p.note ? ` · ${p.note}` : ''}
              </span>
              <span>
                {moneyText(p.amount)}{' '}
                <button type="button" className="adm-btn adm-btn--ghost adm-btn--sm adm-btn--danger-text" onClick={() => setDeleting({ id: p.id, amount: p.amount })}>
                  Delete…
                </button>
              </span>
            </div>
          ))}
        </div>
      )}

      {previous > 0 && !paying && (
        <button type="button" className="adm-btn" onClick={() => setPaying(true)} data-testid="customer-pay-previous">
          Record a payment of the previous balance
        </button>
      )}
      {paying && (
        <form className="inv-stack" onSubmit={pay} noValidate>
          <div className="inv-fields">
            <label className="form-field">
              <span className="form-label">Amount</span>
              <input className="form-input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount received" />
            </label>
            <label className="form-field">
              <span className="form-label">Into</span>
              <select className="form-input" value={accountId} onChange={(e) => setAccountId(e.target.value)} aria-label="Into account">
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="inv-fields">
            <label className="form-field">
              <span className="form-label">Date</span>
              <input className="form-input" type="date" value={date} max={dhakaToday()} onChange={(e) => setDate(e.target.value)} aria-label="Date received" />
            </label>
            <label className="form-field">
              <span className="form-label">Note</span>
              <input className="form-input" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Payment note" />
            </label>
          </div>
          <p className="inv-muted">For site orders, record the payment on the order itself.</p>
          <div className="inv-actions">
            <button type="button" className="adm-btn" onClick={() => setPaying(false)}>
              Cancel
            </button>
            <button type="submit" className="adm-btn" disabled={saving}>
              {saving ? <span className="spinner" aria-hidden="true" /> : 'Save payment'}
            </button>
          </div>
        </form>
      )}

      <CorrectBalanceSheet
        isOpen={correcting}
        phone={phone}
        previous={previous}
        sitesDue={sitesDue}
        onClose={() => setCorrecting(false)}
        onSaved={async (value) => {
          setCorrecting(false);
          showToast(`Previous balance corrected to ${moneyText(value)}`);
          await load();
        }}
      />

      <ConfirmSheet
        isOpen={deleting !== null}
        title={deleting ? `Delete the payment of ${moneyText(deleting.amount)}?` : ''}
        typeToConfirm={deleting ? String(Math.round(deleting.amount)) : undefined}
        keepLabel="Keep"
        confirmLabel="Delete"
        danger
        onConfirm={remove}
        onClose={() => setDeleting(null)}
      >
        <p className="adm-csheet__text">The previous balance goes back up by this amount. Written to the Activity Log.</p>
      </ConfirmSheet>
    </div>
  );
}
