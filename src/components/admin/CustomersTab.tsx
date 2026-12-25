import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readSwr, writeSwr } from '../../lib/swrCache';
import { bdPhoneKey, phoneSearchCore } from '../../lib/phone';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useUrlParam } from '../../hooks/useUrlParams';
import { pageScroller, useRememberScroll } from '../../hooks/useRememberPlace';
import { useAuth } from '../../contexts/AuthContext';
import { fetchCustomersV3, type CustomerRow } from '../../lib/adminData';
import { AdminIcon } from './ui/AdminIcon';
import { adminPath, isNewTabClick, openInNewTab } from '../../lib/adminPages';
import { isTestCustomer, isTestViewer } from '../../lib/testData';
import { formatTakaBd } from '../../lib/adminNav';
import { ADMIN_SEARCH_DELAY_MS, AdminPageHeader, AdminSearch, AdminThemeButton, ChipRow, EmptyState, SkeletonRows } from './ui/AdminUi';
import { CustomerTagChips } from './CustomerNotes';
import { fetchCustomerNotes, knownTags, type CustomerNote } from '../../lib/brandAdmin';
import { fetchCustomerDues } from '../../lib/money/api';
import type { CustomerDue } from '../../lib/money/types';
import { balanceView, prettyPhone, type BalanceView } from '../../lib/customerBalance';
import { fetchCustomerLogins, fetchCustomerWallets, type CustomerLogin } from '../../lib/customerProfileApi';
import { CustomerAvatar } from './customers/CustomerAvatar';
import { CustomerAmount } from './customers/CustomerAmount';
import '../../styles/fix74-1.css';
import '../../styles/fix74-3.css';
import '../../styles/fix74-4.css';

// Batch 32 Part 4: hidden customers only with "Hidden"; "Due" (also from
// Admin Home's due row) shows everyone who still owes money, hidden or not,
// so its count matches Home's. Fix 74.1 adds "In advance" and "Settled"
// (Naeem's colours: red / green / grey).
type ShowFilter = 'all' | 'due' | 'advance' | 'settled' | 'hidden';
const SHOW_FILTERS: readonly ShowFilter[] = ['all', 'due', 'advance', 'settled', 'hidden'];

type SortKey = 'recent' | 'orders' | 'spent' | 'due' | 'joined' | 'name';
const SORT_KEYS: readonly SortKey[] = ['recent', 'orders', 'spent', 'due', 'joined', 'name'];

const TAG_CHIP = 'tag:';

function dayMonth(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short' });
}

/** Fix 74.1: "01712-345678 · last 3 Dec" under the name. */
function rowSub(c: CustomerRow): string {
  if (!c.last_order_at) return 'No orders yet';
  return `${c.phone ? prettyPhone(bdPhoneKey(c.phone) ?? c.phone) : 'No number'} · last ${dayMonth(c.last_order_at)}`;
}

/** Fix 74.1: the sort choices behind a small icon button, so the search
 *  box keeps the whole width on a phone (it used to be cut to "Sear"). */
function SortButton({
  sort,
  options,
  onChange,
}: {
  sort: SortKey;
  options: { id: SortKey; label: string }[];
  onChange: (key: SortKey) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const current = options.find((o) => o.id === sort)?.label ?? '';
  return (
    <div className="cx-sort" ref={box}>
      <button
        type="button"
        className="cx-sort__btn"
        aria-label={`Sort customers: ${current}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        data-testid="customer-sort"
      >
        <AdminIcon name="sort" />
      </button>
      {open && (
        <div className="cx-sort__menu" role="menu" aria-label="Sort customers">
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              role="menuitemradio"
              aria-checked={o.id === sort}
              className="cx-sort__opt"
              onClick={() => {
                onChange(o.id);
                setOpen(false);
              }}
            >
              {o.label}
              {o.id === sort && <AdminIcon name="check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Admin → Customers (Batch 25 Part 4; Fix 74.1 layout). Each row: photo
 * (Google photo or initials), name, "phone · last 3 Dec", tags, and with
 * "View profit & costs" the balance with one word under it — red "to
 * receive", green "in advance", grey "settled". Needs "View customers".
 */
interface CustomersTabProps {
  /** Fix 74.4: on a computer the list sits beside the open customer. */
  split?: boolean;
  /** The open customer's key: that row is highlighted. */
  selectedKey?: string | null;
  /** Goes up when the open customer page changed money, so the list reads its numbers again. */
  refresh?: number;
}

export function CustomersTab({ split = false, selectedKey = null, refresh = 0 }: CustomersTabProps) {
  const { staff, isAdmin, can, session } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  // Batch 32 Part 3: the profile is a page of its own; Back returns here
  // with the search, sort and scroll kept.
  // Fix 74.4: beside the open customer, a row keeps the list's search and filters in the address and replaces the
  // open customer (so Back does not walk through every customer you looked at).
  const rowPath = (key: string) => {
    if (!split) return adminPath.customer(key);
    const params = new URLSearchParams(location.search);
    params.delete('tab');
    const rest = params.toString();
    return `${adminPath.customer(key)}${rest ? `?${rest}` : ''}`;
  };
  const openCustomer = (key: string) => navigate(rowPath(key), { state: { fromList: true }, replace: split && selectedKey !== null });
  // Batch 31 Part 3: the automatic tests' own customers stay out of the
  // list for real staff (the test logins still see them).
  const hideTestCustomers = !isTestViewer(staff);
  // Batch 62: the last copy of the list shows at once; fresh replaces it.
  const copyKey = session ? `admin-customers:${session.user.id}` : null;
  const [copy] = useState(() => (copyKey ? readSwr<{ rows: CustomerRow[]; canManage: boolean }>(copyKey)?.data ?? null : null));
  const [rows, setRows] = useState<CustomerRow[]>(() => copy?.rows ?? []);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(copy === null);
  // Fix 96 Part D: the list's scroll is remembered (filters live in the URL).
  // Fix 97: in the computer's split view the list scrolls in its own box.
  const sectionRef = useRef<HTMLElement>(null);
  const listScroller = useCallback(
    () => (split ? sectionRef.current?.closest<HTMLElement>('.cx-split__list') ?? null : pageScroller()),
    [split]
  );
  useRememberScroll(split ? 'customers.split' : 'customers.list', listScroller);
  const [search, setSearch] = useUrlParam<string>('cq', '');
  const [sort, setSort] = useUrlParam<SortKey>('csort', 'recent', SORT_KEYS);
  const [tagFilter, setTagFilter] = useUrlParam<string>('ctag', '');
  const [show, setShow] = useUrlParam<ShowFilter>('cshow', 'all', SHOW_FILTERS);
  const [canManage, setCanManage] = useState(copy?.canManage ?? false);
  // Private notes and tags (Batch 26): staff only, read with "View
  // customers", changed with "Edit customer notes".
  const [notes, setNotes] = useState<Map<string, CustomerNote>>(() => new Map());

  // Fix 74.1: Google photos (read once with the list, kept like the list).
  const loginKey = session ? `admin-customer-logins:${session.user.id}` : null;
  const [logins, setLogins] = useState<Map<string, CustomerLogin>>(() => {
    const saved = loginKey ? readSwr<[string, CustomerLogin][]>(loginKey)?.data : null;
    return new Map(saved ?? []);
  });

  useEffect(() => {
    let alive = true;
    void fetchCustomerNotes().then((map) => {
      if (alive) setNotes(map);
    });
    void fetchCustomerLogins().then((map) => {
      if (!alive) return;
      setLogins(map);
      if (loginKey && map.size > 0) writeSwr(loginKey, [...map.entries()]);
    });
    return () => {
      alive = false;
    };
  }, [loginKey]);

  const tags = useMemo(() => knownTags(notes), [notes]);

  // Batch 41 Part 4: with "View profit & costs" the due also counts a
  // customer's previous balance (opening dues from Kaarbar). Fix 74.1:
  // and the wallet, for the green "in advance".
  const [moneyDues, setMoneyDues] = useState<Map<string, CustomerDue>>(() => new Map());
  const [wallets, setWallets] = useState<Map<string, number>>(() => new Map());
  const canSeeMoney = can('view_profit_costs');
  useEffect(() => {
    if (!canSeeMoney) return;
    let alive = true;
    void Promise.all([fetchCustomerDues(), fetchCustomerWallets()]).then(([map, walletMap]) => {
      if (!alive) return;
      setMoneyDues(map);
      setWallets(walletMap);
    });
    return () => {
      alive = false;
    };
  }, [canSeeMoney, refresh]);

  useEffect(() => {
    let alive = true;
    void fetchCustomersV3().then((result) => {
      if (!alive) return;
      setRows(result.rows);
      setError(result.error);
      setCanManage(result.canManage);
      setIsLoading(false);
      if (copyKey && !result.error) writeSwr(copyKey, { rows: result.rows, canManage: result.canManage });
    });
    return () => {
      alive = false;
    };
  }, [copyKey, refresh]);

  const showMoney = rows.some((r) => r.total_spent !== null);
  // Batch 30: what each customer still owes (registered or phone-only).
  const showDue = rows.some((r) => r.total_due !== null);
  const notesFor = (c: CustomerRow) => (c.id ? (notes.get(c.id)?.tags ?? []) : []);
  const dueOf = (c: CustomerRow): number => (c.total_due ?? 0) + (moneyDues.get(c.key)?.previous_left ?? 0);
  const viewOf = (c: CustomerRow): BalanceView =>
    balanceView({ due: dueOf(c), credit: moneyDues.get(c.key)?.credit ?? 0, wallet: wallets.get(c.key) ?? 0 });
  const toneOf = (c: CustomerRow) => viewOf(c).tone;

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    const real = hideTestCustomers ? rows.filter((r) => !isTestCustomer({ name: r.full_name, email: r.email })) : rows;
    const shown = real.filter((r) =>
      show === 'hidden'
        ? r.hidden
        : show === 'due'
          ? dueOf(r) > 0
          : show === 'advance'
            ? !r.hidden && toneOf(r) === 'advance'
            : show === 'settled'
              ? !r.hidden && toneOf(r) === 'settled'
              : !r.hidden
    );
    const tagged = tagFilter
      ? shown.filter((r) => notesFor(r).some((t) => t.toLowerCase() === tagFilter.toLowerCase()))
      : shown;
    const list = term
      ? tagged.filter(
          (r) =>
            r.full_name.toLowerCase().includes(term) ||
            r.email.toLowerCase().includes(term) ||
            r.phone.replace(/\s/g, '').includes(term.replace(/\s/g, '')) ||
            (phoneSearchCore(term).length >= 3 && phoneSearchCore(r.phone).includes(phoneSearchCore(term)))
        )
      : tagged;
    const sorted = [...list];
    const time = (iso: string | null) => (iso ? new Date(iso).getTime() : 0);
    sorted.sort((a, b) => {
      // Batch 41 Part 4: "To receive" lists the largest due first.
      if (show === 'due') return dueOf(b) - dueOf(a);
      if (show === 'advance') return viewOf(b).amount - viewOf(a).amount;
      switch (sort) {
        case 'orders':
          return b.order_count - a.order_count;
        case 'spent':
          return (b.total_spent ?? 0) - (a.total_spent ?? 0);
        case 'due':
          return dueOf(b) - dueOf(a);
        case 'joined':
          return time(b.joined_at) - time(a.joined_at);
        case 'name':
          return (a.full_name || a.email).localeCompare(b.full_name || b.email);
        default:
          return time(b.last_order_at) - time(a.last_order_at) || time(b.joined_at) - time(a.joined_at);
      }
    });
    return sorted;
  }, [rows, search, sort, tagFilter, notes, hideTestCustomers, show, moneyDues, wallets]);

  const realRows = hideTestCustomers ? rows.filter((r) => !isTestCustomer({ name: r.full_name, email: r.email })) : rows;
  const shownRows = realRows.filter((r) => !r.hidden);
  const hiddenCount = realRows.filter((r) => r.hidden).length;
  const dueCount = realRows.filter((r) => dueOf(r) > 0).length;
  const advanceCount = canSeeMoney ? shownRows.filter((r) => toneOf(r) === 'advance').length : 0;
  const settledCount = canSeeMoney ? shownRows.filter((r) => toneOf(r) === 'settled').length : 0;
  const redOnes = visible.filter((r) => dueOf(r) > 0);
  const dueTotal = redOnes.reduce((s, r) => s + Math.max(dueOf(r), 0), 0);
  const canAdd = canManage && (isAdmin === true || can('create_orders') || can('manage_customers'));
  // Fix 74.4: Add is a quiet outlined button now (it was orange): orange is for one main action per screen.
  const addButton = canAdd ? (
    <button
      type="button"
      className="adm-btn adm-btn--ghost"
      onClick={() => navigate(adminPath.newCustomer(), { state: { fromList: true } })}
      aria-label="Add customer"
    >
      <AdminIcon name="plus" />
      {split ? (
        <span>Add</span>
      ) : (
        <>
          <span className="adm-only-mobile">Add</span>
          <span className="adm-only-desktop">Add customer</span>
        </>
      )}
    </button>
  ) : undefined;

  const sortOptions: { id: SortKey; label: string }[] = [
    { id: 'recent', label: 'Last order' },
    { id: 'orders', label: 'Most orders' },
    ...(showMoney ? [{ id: 'spent' as const, label: 'Most spent' }] : []),
    ...(showDue ? [{ id: 'due' as const, label: 'Most due' }] : []),
    { id: 'joined', label: 'Newest' },
    { id: 'name', label: 'Name A–Z' },
  ];

  // One row of chips: All, To receive, In advance, Settled, the tags, Hidden.
  const chips = [
    { id: 'all', label: 'All' },
    ...(showDue ? [{ id: 'due', label: 'To receive', count: dueCount }] : []),
    ...(canSeeMoney ? [{ id: 'advance', label: 'In advance', count: advanceCount }] : []),
    ...(canSeeMoney ? [{ id: 'settled', label: 'Settled', count: settledCount }] : []),
    ...tags.map((t) => ({ id: `${TAG_CHIP}${t}`, label: t })),
    ...(canManage ? [{ id: 'hidden', label: 'Hidden', count: hiddenCount }] : []),
  ];
  const activeChip = tagFilter ? `${TAG_CHIP}${tagFilter}` : show;
  const pickChip = (id: string) => {
    if (id.startsWith(TAG_CHIP)) {
      const tag = id.slice(TAG_CHIP.length);
      setTagFilter(tagFilter === tag ? '' : tag);
      setShow('all');
      return;
    }
    setTagFilter('');
    setShow(id as ShowFilter);
  };

  return (
    <section ref={sectionRef} aria-label="Customers" className={`adm-customers${split ? ' cx-lpane' : ''}`}>
      {split ? (
        <header className="cx-lhead">
          <h1 className="cx-lhead__title">Customers</h1>
          <span className="cx-lhead__tools">
            <AdminThemeButton variant="ghost" />
            {addButton}
          </span>
        </header>
      ) : (
        <AdminPageHeader title="Customers" primary={addButton} />
      )}

      <div className="cx-filter">
        <AdminSearch
          value={search}
          onChange={setSearch}
          placeholder="Search name or phone"
          label="Search customers"
          delayMs={ADMIN_SEARCH_DELAY_MS}
        />
        <SortButton sort={sort} options={sortOptions} onChange={setSort} />
      </div>

      {chips.length > 1 && <ChipRow label="Show customers" active={activeChip} onSelect={pickChip} chips={chips} />}

      {showDue && !isLoading && redOnes.length > 0 && (
        <p className="cx-total" data-testid="customers-to-receive-total">
          <span>
            To receive from {redOnes.length} customer{redOnes.length === 1 ? '' : 's'}
          </span>
          <b>{formatTakaBd(dueTotal)}</b>
        </p>
      )}

      {isLoading ? (
        <SkeletonRows rows={8} thumb={false} />
      ) : error ? (
        <EmptyState icon="alert" title={error} />
      ) : rows.length === 0 ? (
        <EmptyState icon="customers" title="No customers yet" hint="Shoppers appear here after they sign in at checkout or you enter an order for them." />
      ) : visible.length === 0 ? (
        <EmptyState icon="search" title={tagFilter ? 'No customer has that tag' : 'No customer matches that search'} />
      ) : (
        <div className="adm-list cx-list" role="list" aria-label="Customers">
          {visible.map((c) => {
            const name = c.full_name || c.email || c.phone;
            const view = viewOf(c);
            return (
              <div
                key={c.key}
                role="listitem"
                className={`adm-crow2${selectedKey === c.key ? ' adm-crow2--on' : ''}`}
                data-testid="customer-row"
                onClick={(e) => (isNewTabClick(e) ? openInNewTab(adminPath.customer(c.key)) : openCustomer(c.key))}
              >
                {/* Batch 47: a real link (Ctrl+click / "Open in new tab" work). */}
                <Link
                  to={rowPath(c.key)}
                  state={{ fromList: true }}
                  replace={split && selectedKey !== null}
                  aria-current={selectedKey === c.key ? 'true' : undefined}
                  className="adm-lrow__open cx-row"
                  onClick={(e) => e.stopPropagation()}
                >
                  <CustomerAvatar name={name} photoUrl={logins.get(c.key)?.photoUrl ?? null} size={46} />
                  <span className="cx-row__body">
                    <span className="cx-row__main">
                      <span className="cx-row__name cx-row__line">
                        <span className="cx-row__nm" data-testid="customer-row-name">
                          {name}
                        </span>
                        {notesFor(c).length > 0 && <CustomerTagChips tags={notesFor(c).slice(0, 1)} />}
                        {notesFor(c).length > 1 && <span className="adm-ctag">+{notesFor(c).length - 1}</span>}
                        {c.hidden && (
                          <span className="adm-tag adm-crow__hidden" data-testid="customer-hidden-tag">
                            Hidden
                          </span>
                        )}
                      </span>
                      <span className="cx-row__sub">{rowSub(c)}</span>
                    </span>
                    {canSeeMoney && showDue && (
                      <span data-testid={view.tone === 'due' ? 'customer-due' : undefined}>
                        <CustomerAmount view={view} />
                      </span>
                    )}
                  </span>
                </Link>
              </div>
            );
          })}
        </div>
      )}
      {visible.length > 0 && (
        <p className="adm-list-foot">
          {visible.length} of {rows.length} customer{rows.length === 1 ? '' : 's'}
        </p>
      )}
    </section>
  );
}
