import { useEffect, useId, useRef, useState } from 'react';
import { sectionPath, type AdminSection } from '../../../lib/adminNav';
import { ActionLink } from '../../shared/ActionLink';
import { AdminIcon } from '../ui/AdminIcon';
import type { AdminUiIconName } from '../ui/AdminIcon';
import '../../../styles/batch77-admin.css';

interface Item {
  id: string;
  /** Where the row goes (Money's Add money form unless said). */
  section?: AdminSection;
  /** Batch 77: only for the Super Admin (the real admin role). */
  adminOnly?: boolean;
  /** Small NEW tag after the title. */
  isNew?: boolean;
  icon: AdminUiIconName;
  title: string;
  hint: string;
  params: Record<string, string>;
  testId: string;
}

/** Each one opens Money's Add money form already on that kind, except
 *  Expense (Fix 155: the Expenses page) and Supplier payment (Batch 77:
 *  the Suppliers tab's payment form). */
const ITEMS: readonly Item[] = [
  { id: 'expense', icon: 'receipt', title: 'Expense', hint: 'See, add or upload expenses', params: { m: 'expenses' }, testId: 'home-add-expense' },
  {
    id: 'share',
    icon: 'customers',
    title: 'Profit share',
    hint: "Investor's share, taken from your profit",
    params: { m: 'add', id: 'investor_profit_share' },
    testId: 'home-add-share',
  },
  { id: 'move', icon: 'payouts', title: 'Move money', hint: 'Between cash, bKash and bank', params: { m: 'add', id: 'transfer' }, testId: 'home-add-move' },
  {
    id: 'supplier',
    icon: 'suppliers',
    title: 'Supplier payment',
    hint: 'Pay a supplier what you owe',
    section: 'suppliers',
    adminOnly: true,
    isNew: true,
    params: { s: 'pay' },
    testId: 'home-add-supplier',
  },
];

interface Props {
  onOpen: (section: AdminSection, params?: Record<string, string>) => void;
  /** The real Super Admin role (useAuth().isAdmin): shows Supplier payment. */
  isAdmin: boolean;
  /** "View profit & costs": may open the Expenses page. Without it, Expense
   *  opens the Add money form on Expense (Fix 155). */
  canSeeExpenses: boolean;
}

/** Fix 155: Expense for someone who may add money entries but not see the Expenses page. */
const ADD_EXPENSE_ONLY: Item = { id: 'expense', icon: 'receipt', title: 'Expense', hint: 'Rent, packaging, ads, bills', params: { m: 'add', id: 'expense' }, testId: 'home-add-expense' };

/**
 * Batch 75 Part 1: Home's "Add entry" button and its small menu. Closes on
 * a tap outside, on Escape and after a pick. The rows are real links.
 */
export function AddEntryMenu({ onOpen, isAdmin, canSeeExpenses }: Props) {
  const items = ITEMS.filter((item) => !item.adminOnly || isAdmin).map((item) => (item.id === 'expense' && !canSeeExpenses ? ADD_EXPENSE_ONLY : item));
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent | TouchEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('touchstart', onOutside, { passive: true });
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('touchstart', onOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="hd-add" ref={boxRef}>
      <button
        ref={buttonRef}
        type="button"
        className="adm-btn hd-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((v) => !v)}
        data-testid="home-add-entry"
      >
        Add entry
        <AdminIcon name="chevron-down" className="adm-icon--sm" />
      </button>
      {open && (
        <div className="hd-menu" id={menuId} role="menu" aria-label="Add entry" data-testid="home-add-menu">
          {items.map((item) => (
            <ActionLink
              key={item.id}
              role="menuitem"
              className="hd-menu__item"
              to={sectionPath(item.section ?? 'money', item.params)}
              onOpen={() => {
                setOpen(false);
                onOpen(item.section ?? 'money', item.params);
              }}
              data-testid={item.testId}
            >
              <span className="hd-menu__icon">
                <AdminIcon name={item.icon} />
              </span>
              <span className="hd-menu__text">
                <span className="hd-menu__title">
                  {item.title}
                  {item.isNew && <span className="hd-menu__new">NEW</span>}
                </span>
                <span className="hd-menu__hint">{item.hint}</span>
              </span>
            </ActionLink>
          ))}
        </div>
      )}
    </div>
  );
}
