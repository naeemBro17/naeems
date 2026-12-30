import { adminPath } from '../../../lib/adminPages';
import { ActionLink } from '../../shared/ActionLink';
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useProducts } from '../../../contexts/ProductContext';
import { AdminFormPage } from '../AdminFormPage';
import { fetchCustomersV3, type CustomerRow } from '../../../lib/adminData';
import { useToast } from '../../../hooks/useToast';
import { ORDER_STATUS_LABELS } from '../../../lib/orderStatus';
import { AdminSearch, SkeletonRows } from '../ui/AdminUi';
import { AdminIcon } from '../ui/AdminIcon';
import type { OrderStatus } from '../../../types';
import { DueReminderBody, useDueReminder } from '../money/CustomerDueCard';
import { BottomSheet } from '../../shared/BottomSheet';
import { fetchCustomerDues } from '../../../lib/money/api';
import type { CustomerDue } from '../../../lib/money/types';
import { fetchCustomerStoreWallet } from '../../../lib/storeWallet';
import { bdPhoneKey, telHref, whatsAppChatUrl } from '../../../lib/phone';
import { formatTakaBd } from '../../../lib/adminNav';
import { readSwr } from '../../../lib/swrCache';
import { balanceView, prettyPhone, runningBalances } from '../../../lib/customerBalance';
import { customerSince, matchOrders } from '../../../lib/customerProfile';
import {
  fetchContactRoles,
  fetchCustomerLogins,
  fetchCustomerPageOrders,
  fetchOrderProductNames,
  fetchStatementLines,
  type CustomerLogin,
  type CustomerPageOrder,
} from '../../../lib/customerProfileApi';
import { invoiceShop } from '../../../lib/invoice/invoiceShop';
import { CustomerAvatar } from '../customers/CustomerAvatar';
import { CustomerAmount } from '../customers/CustomerAmount';
import { ReceivePaymentSheet } from '../customers/ReceivePaymentSheet';
import { CustomerPaymentRow } from '../customers/CustomerPaymentRow';
import { fetchCustomerPayments, type CustomerPayment, type CustomerPaymentsData } from '../../../lib/customerPayments';
import { moneyText } from '../../../lib/money/format';
import '../../../styles/kaarbarMerge.css';
import '../../../styles/customerTools.css';
import '../../../styles/fix171.css';
import { readCopy, writeCopy } from '../../../lib/screenCopy';

interface CustomerPageCopy {
  customer: CustomerRow;
  orders: CustomerPageOrder[];
  due: CustomerDue | null;
  wallet: number;
  roles: { delivery: string | null; whatsapp: string | null };
  payData: CustomerPaymentsData | null;
}
import '../../../styles/fix74-1.css';
import '../../../styles/fix74-3.css';
import '../../../styles/fix74-4.css';
import '../../../styles/fix150-payments.css';

const FIRST_ORDERS = 20;

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric' });
}

function isOrderStatus(value: string): value is OrderStatus {
  return value in ORDER_STATUS_LABELS;
}

interface CustomerPageProps {
  customerKey: string;
  onBack: () => void;
  onOpenOrder: (orderNumber: string) => void;
  /** Fix 74.1: the profile page (name, numbers, money, merge, hide / delete). */
  onOpenProfile: () => void;
  /** Fix 74.1: New order with this customer and their delivery number picked. */
  onNewOrder: (path: string) => void;
  /** Fix 74.4: shown beside the Customers list on a computer (no top bar; stats, Profile button, one-line orders). */
  split?: boolean;
  /** Fix 74.4: called after a payment was saved, so the list beside it reads its numbers again. */
  onChanged?: () => void;
}

/** The customer's photo: from the Customers list's copy when there is one,
 *  else read once. */
function useCustomerLogin(customerKey: string, isLogin: boolean): CustomerLogin | null {
  const { session } = useAuth();
  const [login, setLogin] = useState<CustomerLogin | null>(() => {
    const saved = session ? readSwr<[string, CustomerLogin][]>(`admin-customer-logins:${session.user.id}`)?.data : null;
    return new Map(saved ?? []).get(customerKey) ?? null;
  });
  useEffect(() => {
    if (!isLogin || login) return;
    let alive = true;
    void fetchCustomerLogins().then((map) => {
      if (alive) setLogin(map.get(customerKey) ?? null);
    });
    return () => {
      alive = false;
    };
  }, [customerKey, isLogin, login]);
  return login;
}

/** Fix 74.1: the due reminder lives in a sheet; its data is read the first
 *  time the sheet opens. */
function ReminderSheet({
  isOpen,
  onClose,
  customer,
  whatsappPhone,
}: {
  isOpen: boolean;
  onClose: () => void;
  customer: CustomerRow;
  whatsappPhone: string;
}) {
  const reminder = useDueReminder({
    customerKey: customer.key,
    name: customer.full_name,
    phone: customer.phone,
    orderDue: customer.total_due ?? 0,
    whatsappPhone,
  });
  return (
    <BottomSheet isOpen={isOpen} onClose={onClose} title="Due reminder" panelClassName="km-sheet">
      <div className="cx-sheet-body" data-own-save>
        {reminder.history === null ? <SkeletonRows rows={2} thumb={false} /> : <DueReminderBody reminder={reminder} />}
      </div>
    </BottomSheet>
  );
}

/**
 * Batch 32 Part 3: /admin/customers/:key. Fix 74.1 (mockup "customers-v3",
 * screen 2): photo and name (tap for the profile), the balance in Naeem's
 * colours, Call / WhatsApp / Reminder / Statement, a search in this
 * customer's orders, the orders as cards with a running balance, and
 * Receive payment + New order always at the bottom. Numbers, wallet,
 * previous balance, notes, merge and hide / delete are on the profile page.
 */
export function CustomerPage({ customerKey, onBack, onOpenOrder, onOpenProfile, onNewOrder, split = false, onChanged }: CustomerPageProps) {
  const { can, isAdmin, session } = useAuth();
  const { settings } = useProducts();
  // Fix 171: what this page showed last (or, the first time, the row from the
  // Customers list) appears at once; actions wait for the fresh read.
  const copyKey = session ? `customer:${session.user.id}:${customerKey}` : null;
  const [copy] = useState(() => readCopy<CustomerPageCopy>(copyKey));
  const [listRow] = useState(() =>
    copy || !session
      ? null
      : (readSwr<{ rows: CustomerRow[] }>(`admin-customers:${session.user.id}`)?.data.rows.find((r) => r.key === customerKey) ?? null)
  );
  const [ordersFresh, setOrdersFresh] = useState(false);
  const [moneyFresh, setMoneyFresh] = useState(false);
  const { showToast } = useToast();
  const [customer, setCustomer] = useState<CustomerRow | null>(copy?.customer ?? listRow);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing'>(copy || listRow ? 'ready' : 'loading');
  const [orders, setOrders] = useState<CustomerPageOrder[] | null>(copy?.orders ?? null);
  const [due, setDue] = useState<CustomerDue | null>(copy?.due ?? null);
  const [wallet, setWallet] = useState(copy?.wallet ?? 0);
  const [roles, setRoles] = useState<{ delivery: string | null; whatsapp: string | null }>(copy?.roles ?? { delivery: null, whatsapp: null });
  const [search, setSearch] = useState('');
  const [productNames, setProductNames] = useState<Map<string, string> | null>(null);
  const [shown, setShown] = useState(FIRST_ORDERS);
  const [reminderOpen, setReminderOpen] = useState(false);
  const [reminderUsed, setReminderUsed] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [makingPdf, setMakingPdf] = useState(false);
  const [reload, setReload] = useState(0);
  // Fix 150: the customer payments that paid these orders; each row starts collapsed.
  const [payData, setPayData] = useState<CustomerPaymentsData | null>(copy?.payData ?? null);
  const [openPays, setOpenPays] = useState<ReadonlySet<string>>(new Set());
  const canSeeMoney = can('view_profit_costs');
  const canOpenOrders = can('view_orders');
  const canPayOrders = can('change_order_status');

  useEffect(() => {
    let alive = true;
    void fetchCustomersV3().then((result) => {
      if (!alive) return;
      const found = result.rows.find((r) => r.key === customerKey) ?? null;
      setCustomer(found);
      setStatus(found ? 'ready' : 'missing');
      if (!found) return;
      void fetchCustomerPageOrders(found).then((list) => {
        if (!alive) return;
        setOrders(list);
        setOrdersFresh(true);
      });
      void fetchContactRoles(found.key).then((answer) => {
        if (alive) setRoles(answer.roles);
      });
    });
    return () => {
      alive = false;
    };
  }, [customerKey, reload]);

  useEffect(() => {
    if (!canSeeMoney) return;
    let alive = true;
    void Promise.all([fetchCustomerDues(), fetchCustomerStoreWallet(customerKey)]).then(([dues, w]) => {
      if (!alive) return;
      setDue(dues.get(customerKey) ?? null);
      setWallet(w?.balance ?? 0);
      setMoneyFresh(true);
    });
    return () => {
      alive = false;
    };
  }, [canSeeMoney, customerKey, reload]);

  useEffect(() => {
    if (!orders || !canOpenOrders) return;
    let alive = true;
    void fetchCustomerPayments(orders).then((answer) => {
      if (alive) setPayData(answer);
    });
    return () => {
      alive = false;
    };
  }, [orders, canOpenOrders]);

  const isStale = !ordersFresh || (canSeeMoney && !moneyFresh);
  useEffect(() => {
    if (isStale || !customer || !orders) return;
    writeCopy<CustomerPageCopy>(copyKey, { customer, orders, due, wallet, roles, payData });
  }, [isStale, copyKey, customer, orders, due, wallet, roles, payData]);

  const login = useCustomerLogin(customerKey, customer?.id !== null && customer !== null);

  // The search reads product names only when it is first used.
  useEffect(() => {
    if (search.trim() === '' || productNames !== null || !orders) return;
    let alive = true;
    void fetchOrderProductNames(orders.map((o) => o.id)).then((map) => {
      if (alive) setProductNames(map);
    });
    return () => {
      alive = false;
    };
  }, [search, productNames, orders]);

  const previousLeft = canSeeMoney ? (due?.previous_left ?? 0) : 0;
  const balances = useMemo(() => runningBalances(orders ?? [], previousLeft), [orders, previousLeft]);
  const visible = useMemo(() => matchOrders(orders ?? [], search, productNames ?? new Map()), [orders, search, productNames]);
  const orderNumbers = useMemo(() => new Map((orders ?? []).map((o) => [o.id, o.order_number])), [orders]);
  // Fix 150: payment rows mixed in by date (newest first), only without a search.
  const listItems = useMemo(() => {
    const shownOrders = visible.slice(0, shown);
    const pays = search.trim() === '' ? [...(payData?.payments ?? [])].sort((a, b) => b.paid_at.localeCompare(a.paid_at)) : [];
    const items: ({ kind: 'order'; order: CustomerPageOrder } | { kind: 'payment'; payment: CustomerPayment })[] = [];
    let next = 0;
    for (const o of shownOrders) {
      while (next < pays.length && pays[next].paid_at > o.created_at) items.push({ kind: 'payment', payment: pays[next++] });
      items.push({ kind: 'order', order: o });
    }
    if (shownOrders.length === visible.length) while (next < pays.length) items.push({ kind: 'payment', payment: pays[next++] });
    return items;
  }, [visible, shown, search, payData]);

  const togglePay = (id: string) =>
    setOpenPays((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const showPay = (id: string) => {
    setOpenPays((prev) => new Set(prev).add(id));
    setShown((n) => Math.max(n, orders?.length ?? n));
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    requestAnimationFrame(() => document.getElementById(`cpay-${id}`)?.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' }));
  };

  const name = customer ? customer.full_name || customer.email || customer.phone : 'Customer';
  const mainPhone = customer?.phone ?? '';
  const whatsappPhone = roles.whatsapp || mainPhone;
  const deliveryPhone = roles.delivery || mainPhone;
  // Fix 74.3: number and Gmail under the name (Naeem: "eikhane number + gmail dekhano uchit").
  const phoneLine = mainPhone ? prettyPhone(bdPhoneKey(mainPhone) ?? mainPhone) : '';
  const contactLines = [phoneLine, customer?.email ?? ''].filter((line, i, all) => line !== '' && line !== name && all.indexOf(line) === i);
  const orderDue = customer?.total_due ?? 0;
  const view = balanceView({ due: orderDue + previousLeft, credit: canSeeMoney ? (due?.credit ?? 0) : 0, wallet: canSeeMoney ? wallet : 0 });
  const firstOrderAt = orders && orders.length > 0 ? orders.reduce((min, o) => (o.created_at < min ? o.created_at : min), orders[0].created_at) : null;
  const since = customer ? customerSince(firstOrderAt, customer.joined_at) : null;
  const headLines = contactLines;
  const callUrl = telHref(mainPhone);
  const chatUrl = whatsAppChatUrl(whatsappPhone);
  const canRemind = canSeeMoney && view.tone === 'due';
  const canReceive = canSeeMoney || canPayOrders;

  const openReminder = () => {
    setReminderUsed(true);
    setReminderOpen(true);
  };

  const makeStatement = async () => {
    if (!customer || !orders) return;
    setMakingPdf(true);
    try {
      const [{ downloadStatementPdf }, lines] = await Promise.all([import('../../../lib/statementPdf'), fetchStatementLines(orders.map((o) => o.id))]);
      const phones = [mainPhone, customer.alt_phone ?? ''].filter((p, i, all) => p && all.indexOf(p) === i);
      await downloadStatementPdf({
        shop: invoiceShop(settings),
        customerName: name,
        phones,
        orders,
        lines,
        previousLeft,
        now: new Date(),
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'The statement could not be made', 'error');
    } finally {
      setMakingPdf(false);
    }
  };

  return (
    <AdminFormPage title={name} hideTitle backLabel="Back to customers" onBack={onBack} testId="customer-page" className={`cx-fpage${split ? ' cx-fpage--split' : ''}`} guard={false}>
      {status === 'loading' && <SkeletonRows rows={4} thumb={false} />}
      {status === 'missing' && <p className="adm-fpage__notice">This customer was not found.</p>}
      {customer && (
        <div className="cx-page" {...(isStale ? { inert: '' } : {})} data-stale={isStale || undefined}>
          <div className="cx-page__left">
            {customer.hidden && (
              <p className="adm-customer__hidden-note" data-testid="customer-hidden-banner">
                Hidden — not in the Customers list or the New order search. Orders and dues are kept.
              </p>
            )}
            <ActionLink to={adminPath.customerProfile(customer.key)} className="cx-head" onOpen={onOpenProfile} data-testid="customer-open-profile">
              <CustomerAvatar name={name} photoUrl={login?.photoUrl ?? null} size={split ? 64 : 52} />
              <span className="cx-head__text">
                <span className="cx-head__name">{name}</span>
                {headLines.length > 0 ? (
                  headLines.map((line) => (
                    <span key={line} className="cx-head__sub" data-testid="customer-contact-line">
                      {line}
                    </span>
                  ))
                ) : (
                  <span className="cx-head__hint">Tap to view profile</span>
                )}
                {split && since && <span className="cx-head__sub cx-head__since">Since {since}</span>}
              </span>
              <AdminIcon name="chevron-right" />
            </ActionLink>

            {split ? (
              <div className="cx-stats" data-testid="customer-stats">
                <div className="cx-stat">{customer.total_due !== null ? <CustomerAmount view={view} big /> : null}</div>
                <div className="cx-stat">
                  <span className="cx-stat__label">Orders</span>
                  <span className="cx-stat__value">{customer.order_count}</span>
                </div>
                {customer.total_spent !== null && (
                  <div className="cx-stat">
                    <span className="cx-stat__label">Total bought</span>
                    <span className="cx-stat__value">{formatTakaBd(customer.total_spent)}</span>
                  </div>
                )}
                <div className="cx-stat">
                  <span className="cx-stat__label">Last order</span>
                  <span className="cx-stat__value">{customer.last_order_at ? shortDate(customer.last_order_at) : 'No orders yet'}</span>
                </div>
              </div>
            ) : (
              <div className="cx-balance">
                {customer.total_due !== null ? <CustomerAmount view={view} big /> : <span />}
                <span className="cx-balance__facts" data-testid="customer-facts">
                  {since && <>Customer since {since}</>}
                </span>
              </div>
            )}

            <div className="cx-actions" role="group" aria-label="Contact" data-testid="customer-actions">
              {callUrl ? (
                <a className="cx-actions__btn" href={callUrl} data-testid="customer-call">
                  <AdminIcon name="phone" />
                  <span>Call</span>
                </a>
              ) : (
                <button type="button" className="cx-actions__btn" disabled data-testid="customer-call">
                  <AdminIcon name="phone" />
                  <span>Call</span>
                </button>
              )}
              {chatUrl ? (
                <a className="cx-actions__btn" href={chatUrl} target="_blank" rel="noopener noreferrer" data-testid="customer-whatsapp">
                  <AdminIcon name="chat" />
                  <span>WhatsApp</span>
                </a>
              ) : (
                <button type="button" className="cx-actions__btn" disabled data-testid="customer-whatsapp">
                  <AdminIcon name="chat" />
                  <span>WhatsApp</span>
                </button>
              )}
              <button type="button" className="cx-actions__btn" onClick={openReminder} disabled={!canRemind} data-testid="customer-reminder">
                <AdminIcon name="bell" />
                <span>Reminder</span>
              </button>
              <button
                type="button"
                className="cx-actions__btn"
                onClick={() => void makeStatement()}
                disabled={!orders || makingPdf || !canSeeMoney}
                data-testid="customer-statement"
              >
                {makingPdf ? <span className="spinner" aria-hidden="true" /> : <AdminIcon name="document" />}
                <span>Statement</span>
              </button>
              {split && (
                <ActionLink
                  to={adminPath.customerProfile(customer.key)}
                  className="cx-actions__btn cx-actions__profile"
                  onOpen={onOpenProfile}
                  data-testid="customer-profile-button"
                >
                  <AdminIcon name="profile" />
                  <span>Profile</span>
                </ActionLink>
              )}
            </div>

            {(canReceive || can('create_orders')) && (
              <div className="cx-bottom" data-testid="customer-bottom-bar">
                {canReceive ? (
                  <button type="button" className="adm-btn cx-bottom__dark" onClick={() => setReceiving(true)} data-testid="customer-receive">
                    Receive payment
                  </button>
                ) : (
                  <span />
                )}
                {can('create_orders') && (
                  <ActionLink
                    to={adminPath.newOrderFor(customer.key, mainPhone || name, deliveryPhone || null, customer.full_name || null)}
                    className="adm-btn adm-btn--primary"
                    onOpen={() => onNewOrder(adminPath.newOrderFor(customer.key, mainPhone || name, deliveryPhone || null, customer.full_name || null))}
                    data-testid="customer-new-order"
                  >
                    New order
                  </ActionLink>
                )}
              </div>
            )}
          </div>

          <div className="cx-page__right">
            {split && <h2 className="cx-otitle">Orders</h2>}
            <div className="cx-search">
              <AdminSearch value={search} onChange={setSearch} placeholder="Search order, note, product" label="Search this customer's orders" />
            </div>
            {orders === null ? (
              <SkeletonRows rows={3} thumb={false} />
            ) : orders.length === 0 ? (
              <p className="admin-panel__description cx-orders">No orders yet.</p>
            ) : visible.length === 0 ? (
              <p className="admin-panel__description cx-orders">No order matches that search.</p>
            ) : (
              <div className="cx-orders" data-testid="customer-orders">
                {listItems.map((item) => {
                  if (item.kind === 'payment') {
                    return (
                      <CustomerPaymentRow
                        key={`pay-${item.payment.id}`}
                        payment={item.payment}
                        orderNumbers={orderNumbers}
                        open={openPays.has(item.payment.id)}
                        onToggle={() => togglePay(item.payment.id)}
                        canDelete={isAdmin === true}
                        onDeleted={() => {
                          setReload((n) => n + 1);
                          onChanged?.();
                        }}
                      />
                    );
                  }
                  const o = item.order;
                  const paidBy = payData?.paidBy.get(o.id);
                  const label = isOrderStatus(o.status) ? ORDER_STATUS_LABELS[o.status] : o.status;
                  const voided = o.status === 'cancelled' || o.status === 'returned';
                  const owes = !voided && (o.due ?? 0) > 0;
                  const pill = voided ? (
                    <span className="cx-pill cx-pill--none">{label}</span>
                  ) : owes ? (
                    <span className="cx-pill cx-pill--due">{formatTakaBd(o.due ?? 0)} due</span>
                  ) : o.due !== null ? (
                    <span className="cx-pill cx-pill--paid">Paid</span>
                  ) : null;
                  const content = (
                    <>
                      <span className="cx-order__top">
                        <span className="cx-order__no">
                          Order #{o.order_number}
                          {o.source === 'kaarbar' && <span className="cx-kb">Kaarbar</span>}
                        </span>
                        {o.total !== null && <span className="cx-order__amt">{formatTakaBd(o.total)}</span>}
                      </span>
                      {o.note && <span className="cx-order__note">{o.note}</span>}
                      <span className="cx-order__mid">
                        <span className="cx-order__date">
                          {shortDate(o.created_at)}
                          {o.source !== 'kaarbar' ? ` · ${label}` : ''}
                        </span>
                        {pill}
                      </span>
                      {o.due !== null && !voided && <span className="cx-bal">Bal {formatTakaBd(balances.get(o.id) ?? 0)}</span>}
                    </>
                  );
                  // Fix 150: who paid this order, under its card (outside the link).
                  if (paidBy && canOpenOrders) {
                    return (
                      <div key={o.id} className="cx-order cx-order--paid">
                        <ActionLink to={adminPath.order(o.order_number)} className="cx-order__link" onOpen={() => onOpenOrder(o.order_number)} data-testid="customer-order">
                          {content}
                        </ActionLink>
                        <div className="paidby" data-testid="customer-order-paid-by">
                          Paid by{' '}
                          {paidBy.map((p, i) => (
                            <span key={p.paymentId ?? p.label ?? i}>
                              {i > 0 ? ' · ' : ''}
                              {p.paymentId ? (
                                <button type="button" onClick={() => showPay(p.paymentId ?? '')} data-testid="customer-order-paid-by-payment">
                                  Payment #{p.number ?? ''}
                                </button>
                              ) : (
                                <b>{p.label}</b>
                              )}{' '}
                              {moneyText(p.amount)}
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  }
                  // Batch 52: a real link (Open in new tab) when it can open.
                  return canOpenOrders ? (
                    <ActionLink key={o.id} to={adminPath.order(o.order_number)} className="cx-order" onOpen={() => onOpenOrder(o.order_number)} data-testid="customer-order">
                      {content}
                    </ActionLink>
                  ) : (
                    <div key={o.id} className="cx-order" data-testid="customer-order">
                      {content}
                    </div>
                  );
                })}
                {visible.length > shown && (
                  <button type="button" className="adm-btn adm-btn--ghost cx-show-more" onClick={() => setShown((n) => n + FIRST_ORDERS)} data-testid="customer-orders-more">
                    Show more
                  </button>
                )}
              </div>
            )}
          </div>

          {reminderUsed && canSeeMoney && (
            <ReminderSheet isOpen={reminderOpen} onClose={() => setReminderOpen(false)} customer={customer} whatsappPhone={whatsappPhone} />
          )}
          {canReceive && orders && (
            <ReceivePaymentSheet
              isOpen={receiving}
              onClose={() => setReceiving(false)}
              customerKey={customer.key}
              spreadReady={payData?.ready ?? true}
              phone={mainPhone}
              previous={previousLeft}
              orders={orders}
              canPayPrevious={canSeeMoney}
              canPayOrders={canPayOrders}
              onSaved={() => {
                setReload((n) => n + 1);
                onChanged?.();
              }}
            />
          )}
        </div>
      )}
    </AdminFormPage>
  );
}
