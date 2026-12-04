import { useCallback, useEffect, useState } from 'react';
import { adminPath } from '../../../lib/adminPages';
import { ActionLink } from '../../shared/ActionLink';
import { useAuth } from '../../../contexts/AuthContext';
import { AdminFormPage } from '../AdminFormPage';
import { useLeaveGuard } from '../LeaveGuard';
import { fetchCustomersV3, type CustomerRow } from '../../../lib/adminData';
import { deleteCustomer, setCustomerHidden } from '../../../lib/customers';
import { useToast } from '../../../hooks/useToast';
import { ConfirmDialog } from '../../shared/ConfirmDialog';
import { SkeletonRows } from '../ui/AdminUi';
import { AdminIcon } from '../ui/AdminIcon';
import { CustomerNotesEditor } from '../CustomerNotes';
import { fetchCustomerNotes, knownTags, type CustomerNote } from '../../../lib/brandAdmin';
import { CustomerDueCard } from '../money/CustomerDueCard';
import { CustomerWalletCard } from '../money/CustomerWalletCard';
import { MergeOldSection } from '../kaarbar/merge/MergeOldSection';
import { CustomerNumbersCard } from '../customers/CustomerNumbersCard';
import { CustomerAvatar } from '../customers/CustomerAvatar';
import { nameProblem, type ContactRoles, type NumberRole } from '../../../lib/customerProfile';
import { fetchContactRoles, fetchCustomerLogins, setCustomerName, setNumberRole, type CustomerLogin } from '../../../lib/customerProfileApi';
import '../../../styles/kaarbarMerge.css';
import '../../../styles/customerTools.css';
import '../../../styles/fix74-1.css';

function monthYear(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', month: 'short', year: 'numeric' });
}

/** "Google login · since Sep 2025", "No login · added by you" … */
function loginLine(customer: CustomerRow, login: CustomerLogin | null): string {
  if (customer.id) {
    const kind = login?.provider === 'google' || !login?.provider ? 'Google login' : `${login.provider[0].toUpperCase()}${login.provider.slice(1)} login`;
    return customer.joined_at ? `${kind} · since ${monthYear(customer.joined_at)}` : kind;
  }
  if (customer.added_by_hand) return customer.joined_at ? `No login · added by you ${monthYear(customer.joined_at)}` : 'No login · added by you';
  return 'No login · orders entered by you';
}

interface CustomerProfilePageProps {
  customerKey: string;
  onBack: () => void;
  /** After a delete: back to the list (nothing left to show). */
  onDeleted: () => void;
  /** Batch 55: Merge with another customer (optionally with one picked). */
  onOpenJoin: (pickKey?: string) => void;
}

/**
 * Fix 74.1 (mockup "customers-v3", screen 3): /admin/customers/:key/profile,
 * opened from the name on the customer page. Big photo and name (pencil to
 * change it), login, tags and private note, PHONE NUMBERS with Delivery /
 * WhatsApp chips, MONEY (previous balance, wallet), MORE (merge, Kaarbar
 * import, hide / delete). Every card here used to be on the customer page
 * and keeps its behaviour and test ids.
 */
export function CustomerProfilePage({ customerKey, onBack, onDeleted, onOpenJoin }: CustomerProfilePageProps) {
  const { can, isAdmin, session } = useAuth();
  const { showToast } = useToast();
  const { markClean } = useLeaveGuard();
  const [customer, setCustomer] = useState<CustomerRow | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing'>('loading');
  const [canManage, setCanManage] = useState(false);
  const [notes, setNotes] = useState<Map<string, CustomerNote>>(() => new Map());
  const [login, setLogin] = useState<CustomerLogin | null>(null);
  const [roles, setRoles] = useState<ContactRoles | null>(null);
  const [rolesLive, setRolesLive] = useState(false);
  const [numbersShown, setNumbersShown] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [savingName, setSavingName] = useState(false);
  const [isWorking, setIsWorking] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    let alive = true;
    void Promise.all([fetchCustomersV3(), fetchCustomerNotes()]).then(([result, noteMap]) => {
      if (!alive) return;
      setCanManage(result.canManage);
      const found = result.rows.find((r) => r.key === customerKey) ?? null;
      setCustomer(found);
      setNotes(noteMap);
      setStatus(found ? 'ready' : 'missing');
      if (found?.id) {
        void fetchCustomerLogins().then((map) => {
          if (alive) setLogin(map.get(customerKey) ?? null);
        });
      }
    });
    return () => {
      alive = false;
    };
  }, [customerKey, session]);

  const loadRoles = useCallback(async () => {
    const answer = await fetchContactRoles(customerKey);
    setRoles(answer.live ? answer.roles : null);
    setRolesLive(answer.live);
  }, [customerKey]);

  useEffect(() => {
    void loadRoles();
  }, [loadRoles]);

  // Batch 32 Part 4: Hide / Unhide (anyone with orders) and Delete (added
  // by hand, no orders) — Super Admin or "Manage customers"; the database
  // checks the same.
  const mayManage = canManage && (isAdmin === true || can('manage_customers'));
  const mayDelete = mayManage && customer !== null && customer.added_by_hand && customer.all_orders === 0 && customer.id === null;
  // Fix 74.1: the name pencil once migration-071 is run.
  const mayRename = rolesLive && (isAdmin === true || can('manage_customers'));
  const canSeeMoney = can('view_profit_costs');

  const toggleHidden = async () => {
    if (!customer) return;
    setIsWorking(true);
    const { error } = await setCustomerHidden(customer.key, !customer.hidden);
    setIsWorking(false);
    if (error) {
      showToast(error, 'error');
      return;
    }
    showToast(customer.hidden ? 'Customer shown again' : 'Customer hidden');
    setCustomer({ ...customer, hidden: !customer.hidden });
  };

  const remove = async () => {
    if (!customer) return;
    const { error } = await deleteCustomer(customer.key);
    setConfirmDelete(false);
    if (error) {
      showToast(error, 'error');
      return;
    }
    showToast('Customer deleted');
    onDeleted();
  };

  const startRename = () => {
    if (!customer) return;
    setNameInput(customer.full_name);
    setNameError(null);
    setEditingName(true);
  };

  const saveName = async () => {
    if (!customer) return;
    const problem = nameProblem(nameInput);
    if (problem) {
      setNameError(problem);
      return;
    }
    setSavingName(true);
    const { error } = await setCustomerName(customer.key, nameInput);
    setSavingName(false);
    if (error) {
      setNameError(error);
      return;
    }
    const newName = nameInput.trim();
    setCustomer({ ...customer, full_name: newName });
    setEditingName(false);
    markClean();
    showToast(`Name changed to ${newName}`);
  };

  const pickRole = async (phone: string, role: NumberRole) => {
    const { error } = await setNumberRole(customerKey, phone, role);
    if (error) {
      showToast(error, 'error');
      return;
    }
    showToast(`${role === 'delivery' ? 'Delivery' : 'WhatsApp'} number: ${phone}`);
    await loadRoles();
  };

  const note = customer?.id ? (notes.get(customer.id) ?? null) : null;
  const name = customer ? customer.full_name || customer.email || customer.phone : 'Customer';

  return (
    <AdminFormPage title="Profile" subtitle={customer ? name : undefined} backLabel="Back to customer" onBack={onBack} testId="customer-profile-page">
      {status === 'loading' && <SkeletonRows rows={4} thumb={false} />}
      {status === 'missing' && <p className="adm-fpage__notice">This customer was not found.</p>}
      {customer && (
        <div className="adm-customer cx-profile">
          {customer.hidden && (
            <p className="adm-customer__hidden-note" data-testid="customer-hidden-banner">
              Hidden — not in the Customers list or the New order search. Orders and dues are kept.
            </p>
          )}
          <div className="cx-profile__top">
            <CustomerAvatar name={name} photoUrl={login?.photoUrl ?? null} size={84} />
            {editingName ? (
              <form
                className="cx-name-edit"
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveName();
                }}
              >
                <input
                  className="form-input"
                  value={nameInput}
                  onChange={(e) => {
                    setNameInput(e.target.value);
                    setNameError(null);
                  }}
                  aria-label="Customer name"
                  maxLength={80}
                  autoFocus
                  data-testid="customer-name-input"
                />
                <button type="submit" className="adm-btn" disabled={savingName} data-testid="customer-name-save">
                  {savingName ? <span className="spinner" aria-hidden="true" /> : 'Save'}
                </button>
                <button
                  type="button"
                  className="adm-btn adm-btn--ghost"
                  onClick={() => {
                    setEditingName(false);
                    markClean();
                  }}
                >
                  Cancel
                </button>
                {nameError && (
                  <p className="cx-name-edit__err" role="alert">
                    {nameError}
                  </p>
                )}
              </form>
            ) : (
              <div>
                <span className="cx-profile__name" data-testid="customer-profile-name">
                  {name}
                  {mayRename && (
                    <button type="button" className="cx-icon-btn" onClick={startRename} aria-label="Change name" data-testid="customer-name-edit">
                      <AdminIcon name="edit" />
                    </button>
                  )}
                </span>
              </div>
            )}
            <p className="cx-profile__meta" data-testid="customer-login-line">
              {loginLine(customer, login)}
            </p>
            {editingName && <p className="cx-profile__meta">Old orders keep the name they were placed with.</p>}
            <ul className="adm-customer__facts cx-facts">
              {customer.id && (
                <li>
                  <AdminIcon name="mail" />
                  <span>{customer.email || '—'}</span>
                </li>
              )}
              {!(isAdmin === true && numbersShown) && (
                <li>
                  <AdminIcon name="phone" />
                  <span>{customer.phone || '—'}</span>
                </li>
              )}
              {customer.alt_phone && (
                <li>
                  <AdminIcon name="phone" />
                  <span>{customer.alt_phone} (alternative)</span>
                </li>
              )}
            </ul>
          </div>

          {customer.id && (
            <CustomerNotesEditor
              key={customer.id}
              customerId={customer.id}
              note={note}
              knownTags={knownTags(notes)}
              canEdit={can('edit_customer_notes')}
              onSaved={(saved) => {
                markClean();
                setNotes((prev) => {
                  const next = new Map(prev);
                  next.set(customer.id ?? '', saved);
                  return next;
                });
              }}
            />
          )}

          {/* Batch 55: the customer's numbers (Super Admin); Fix 74.1: Delivery / WhatsApp chips. */}
          {isAdmin === true && (
            <CustomerNumbersCard
              customerKey={customer.key}
              name={name}
              onJoin={onOpenJoin}
              onReady={setNumbersShown}
              roles={roles}
              onPickRole={pickRole}
            />
          )}

          {canSeeMoney && (
            <section className="ct-section" aria-label="Money">
              <h3 className="km-title cx-section-title">MONEY</h3>
              {/* Batch 41 Part 4 / Batch 50: previous balance with Edit (correction). */}
              <CustomerDueCard
                customerKey={customer.key}
                name={customer.full_name}
                phone={customer.phone}
                orderDue={customer.total_due ?? 0}
                showReminder={false}
              />
              {/* Batch 60: the customer's wallet. */}
              <CustomerWalletCard customerKey={customer.key} />
            </section>
          )}

          {(isAdmin === true || canSeeMoney || mayManage) && <h3 className="km-title cx-section-title">MORE</h3>}
          {/* Batch 55: Merge with another customer (Super Admin). */}
          {isAdmin === true && (
            <section className="ct-section" data-testid="customer-more">
              <div className="km-card ct-more">
                <ActionLink to={adminPath.customerJoin(customer.key)} className="ct-more__row" onOpen={() => onOpenJoin()} data-testid="customer-join">
                  <span>Merge with another customer</span>
                  <AdminIcon name="chevron-right" />
                </ActionLink>
              </div>
            </section>
          )}

          {/* Batch 54: Merge old data (Super Admin) / old Kaarbar purchases, with Undo merge. */}
          {canSeeMoney && <MergeOldSection customerKey={customer.key} name={customer.full_name || customer.phone} phone={customer.phone} />}

          {mayManage && (
            <div className="adm-customer__manage" data-testid="customer-manage">
              <button
                type="button"
                className="adm-btn adm-btn--ghost"
                onClick={() => void toggleHidden()}
                disabled={isWorking}
                data-testid="customer-hide"
              >
                {customer.hidden ? 'Unhide customer' : 'Hide customer'}
              </button>
              {mayDelete && (
                <button
                  type="button"
                  className="adm-btn adm-btn--ghost adm-btn--danger-text"
                  onClick={() => setConfirmDelete(true)}
                  data-testid="customer-delete"
                >
                  Delete customer
                </button>
              )}
            </div>
          )}
          {mayManage && !mayDelete && customer.all_orders > 0 && (
            <p className="admin-panel__description">A customer with orders can be hidden, not deleted, so the order history stays complete.</p>
          )}
        </div>
      )}
      <ConfirmDialog
        isOpen={confirmDelete}
        title="Delete this customer?"
        message={customer ? `${customer.full_name || customer.phone} will be removed. This cannot be undone.` : ''}
        confirmLabel="Delete"
        onConfirm={remove}
        onClose={() => setConfirmDelete(false)}
      />
    </AdminFormPage>
  );
}
