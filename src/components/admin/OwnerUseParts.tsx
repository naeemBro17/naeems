// Fix 72.9: the parts of New order for "Taken for myself" and the order
// date — the two-option switch, the date field, the live cost of each line
// and the Past entries sheet (with Undo for the last 7 days).
import { useCallback, useEffect, useMemo, useState } from 'react';
import '../../styles/fix729.css';
import { BottomSheet } from '../shared/BottomSheet';
import { ConfirmDialog } from '../shared/ConfirmDialog';
import { useToast } from '../../hooks/useToast';
import { formatTaka } from '../../lib/format';
import { dhakaToday } from '../../lib/inventory/api';
import {
  fetchOwnerUseEntries,
  orderDateText,
  ownerUseLineAmount,
  quoteOwnerUse,
  undoOwnerUse,
  type OwnerUseEntry,
  type OwnerUseItem,
  type OwnerUseQuoteLine,
} from '../../lib/ownerUse';

export type OrderMode = 'customer' | 'owner';

interface OrderModeSwitchProps {
  mode: OrderMode;
  onMode: (mode: OrderMode) => void;
  onOpenHistory: () => void;
}

/** "For a customer" | "Taken for myself", with "Past entries" under it. */
export function OrderModeSwitch({ mode, onMode, onOpenHistory }: OrderModeSwitchProps) {
  return (
    <div className="own-mode" data-testid="order-mode">
      <div className="adm-segment" role="radiogroup" aria-label="Who is this for">
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'customer'}
          className={`adm-segment__item${mode === 'customer' ? ' adm-segment__item--on' : ''}`}
          onClick={() => onMode('customer')}
          data-testid="order-mode-customer"
        >
          For a customer
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'owner'}
          className={`adm-segment__item${mode === 'owner' ? ' adm-segment__item--on' : ''}`}
          onClick={() => onMode('owner')}
          data-testid="order-mode-owner"
        >
          Taken for myself
        </button>
      </div>
      <button type="button" className="own-mode__history" onClick={onOpenHistory} data-testid="owner-use-history-open">
        Past entries
      </button>
    </div>
  );
}

interface OrderDateFieldProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  error: string | null;
  /** Shown under the field when the date is not today. */
  hint?: string;
}

/** Super Admin: the order date (today by default, never a future day). */
export function OrderDateField({ id, value, onChange, error, hint }: OrderDateFieldProps) {
  const today = dhakaToday();
  return (
    <div className="form-field own-date" data-testid="order-date-field">
      <label className="form-label" htmlFor={id}>
        Order date
      </label>
      <input
        id={id}
        type="date"
        className={`form-input${error ? ' form-input--error' : ''}`}
        value={value}
        max={today}
        onChange={(e) => onChange(e.target.value || today)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || (hint && value !== today) ? `${id}-note` : undefined}
        data-testid="order-date-input"
      />
      {error ? (
        <p className="form-error" id={`${id}-note`} role="alert" data-testid="order-date-error">
          {error}
        </p>
      ) : (
        hint &&
        value !== today && (
          <p className="form-hint" id={`${id}-note`}>
            {hint}
          </p>
        )
      )}
    </div>
  );
}

/**
 * The cost of each line for "Taken for myself", asked from the database a
 * moment after the lines stop changing. `lines` is null while asking.
 */
export function useOwnerUseQuote(items: OwnerUseItem[], enabled: boolean): { lines: OwnerUseQuoteLine[] | null; error: string | null } {
  const key = JSON.stringify(items);
  const [state, setState] = useState<{ key: string; lines: OwnerUseQuoteLine[] | null; error: string | null }>({
    key: '',
    lines: null,
    error: null,
  });
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      void quoteOwnerUse(JSON.parse(key) as OwnerUseItem[]).then((answer) => {
        if (alive) setState({ key, lines: answer.lines, error: answer.error });
      });
    }, 250);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [key, enabled]);
  return state.key === key ? { lines: state.lines, error: state.error } : { lines: null, error: null };
}

/** The line's problem for "Taken for myself", or null. */
export function ownerUseLineProblem(line: OwnerUseQuoteLine | undefined): string | null {
  if (!line) return null;
  if (line.loose_needs_lots) return 'Loose units only while Inventory mode is On. Take whole packs.';
  if (line.missing_price) return 'No buying price. Set it in Inventory → Set buying prices.';
  if (!line.enough) {
    const left = Math.max(0, line.available_units ?? 0);
    return left === 0 ? 'None left in stock' : `Only ${left} ${line.unit} in stock`;
  }
  return null;
}

interface OwnerUseHistorySheetProps {
  isOpen: boolean;
  onClose: () => void;
  /** Called after an Undo (stock changed). */
  onUndone: () => void;
}

/** Past entries: date, products, quantity, cost, note; Undo for 7 days. */
export function OwnerUseHistorySheet({ isOpen, onClose, onUndone }: OwnerUseHistorySheetProps) {
  const { showToast } = useToast();
  const [entries, setEntries] = useState<OwnerUseEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [undoing, setUndoing] = useState<OwnerUseEntry | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    const list = await fetchOwnerUseEntries();
    if (list === null) setFailed(true);
    setEntries(list ?? []);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setEntries(null);
    void load();
  }, [isOpen, load]);

  const confirmUndo = async () => {
    if (!undoing) return;
    const answer = await undoOwnerUse(undoing.entry_id);
    setUndoing(null);
    if (answer.error) {
      showToast(answer.error, 'error');
      return;
    }
    showToast('Undone: the stock is back and the expense is removed');
    onUndone();
    await load();
  };

  return (
    <>
      <BottomSheet isOpen={isOpen} onClose={onClose} title="Taken for myself: past entries">
        <div className="own-history" data-testid="owner-use-history">
          {entries === null ? (
            <p className="own-history__empty">Loading…</p>
          ) : failed ? (
            <p className="own-history__empty">Could not load the past entries.</p>
          ) : entries.length === 0 ? (
            <p className="own-history__empty">Nothing taken for yourself yet.</p>
          ) : (
            <ul className="own-history__list">
              {entries.map((e) => (
                <li key={e.entry_id} className="own-history__row" data-testid="owner-use-entry">
                  <div className="own-history__top">
                    <span className="own-history__date">{orderDateText(e.write_date)}</span>
                    <b className="own-history__cost">{formatTaka(e.total_cost)}</b>
                  </div>
                  <ul className="own-history__lines">
                    {e.lines.map((l, i) => (
                      <li key={i}>
                        <span>{l.label}</span>
                        <span className="own-history__qty">{ownerUseLineAmount(l)}</span>
                      </li>
                    ))}
                  </ul>
                  {(e.note || e.created_by_username) && (
                    <p className="own-history__note">{[e.note, e.created_by_username ? `by ${e.created_by_username}` : null].filter(Boolean).join(' · ')}</p>
                  )}
                  {e.can_undo && (
                    <button type="button" className="adm-btn adm-btn--ghost own-history__undo" onClick={() => setUndoing(e)}>
                      Undo
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </BottomSheet>
      <ConfirmDialog
        isOpen={undoing !== null}
        title="Undo this entry?"
        message={
          undoing
            ? `${formatTaka(undoing.total_cost)} of products from ${orderDateText(undoing.write_date)} go back into stock and the expense is removed.`
            : ''
        }
        confirmLabel="Undo"
        cancelLabel="Keep it"
        danger={false}
        onConfirm={confirmUndo}
        onClose={() => setUndoing(null)}
      />
    </>
  );
}

/** The total cost of the quoted lines (null while any is unknown). */
export function useQuoteTotal(lines: OwnerUseQuoteLine[] | null): number | null {
  return useMemo(() => (lines ? Math.round(lines.reduce((s, l) => s + Number(l.cost), 0) * 100) / 100 : null), [lines]);
}
