import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useRememberPageScroll } from '../../hooks/useRememberPlace';
import { supabase } from '../../lib/supabase';
import { PROMO_CODE_ADMIN_SELECT, emptyPromoCodeForm, promoCodeToForm } from '../../lib/promoCodes';
import { useProducts } from '../../contexts/ProductContext';
import { useToast } from '../../hooks/useToast';
import { FIRST_ORDER_CODE, firstOrderMin, takaTight } from '../../lib/firstOrder';
import { ConfirmDialog } from '../shared/ConfirmDialog';
import { PromoCodeForm } from './PromoCodeForm';
import type { PromoCode, PromoCodeFormData } from '../../types';
import { AdminPageHeader, KebabMenu } from './ui/AdminUi';
import { AdminIcon } from './ui/AdminIcon';
import { useSaveKey } from './useSaveKey';

function formatExpiry(expiresAt: string | null): string | null {
  if (!expiresAt) return null;
  return new Date(expiresAt).toLocaleString('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function PromoCodesTab() {
  const { showToast } = useToast();
  // Fix 176: the first-order coupon's smallest order is a setting.
  const { settings } = useProducts();
  const saveKey = useSaveKey();
  const savedMin = firstOrderMin(settings.first_order_min);
  const [minDraft, setMinDraft] = useState('');

  const [codes, setCodes] = useState<PromoCode[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  // Fix 96 Part D: the list's scroll is remembered.
  useRememberPageScroll('promos.list');
  const [isSaving, setIsSaving] = useState(false);
  const [form, setForm] = useState<PromoCodeFormData | null>(null);
  /** Row being edited, or null when the form is creating a new code. */
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PromoCode | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    const { data, error } = await supabase
      .from('promo_codes')
      .select(PROMO_CODE_ADMIN_SELECT)
      .order('created_at', { ascending: false });
    setIsLoading(false);
    if (error) {
      console.error('Promo code load failed:', error);
      showToast('Could not load promo codes', 'error');
      return;
    }
    setCodes((data ?? []) as PromoCode[]);
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleToggleActive = async (code: PromoCode) => {
    const { error } = await supabase
      .from('promo_codes')
      .update({ active: !code.active })
      .eq('id', code.id);
    if (error) {
      console.error('Promo code update failed:', error);
      showToast('Could not update the code', 'error');
      return;
    }
    await load();
  };

  const handleDelete = async () => {
    if (!pendingDelete) return;
    const { error } = await supabase.from('promo_codes').delete().eq('id', pendingDelete.id);
    setPendingDelete(null);
    if (error) {
      console.error('Promo code delete failed:', error);
      showToast('Could not delete the code', 'error');
      return;
    }
    showToast('Promo code deleted');
    await load();
  };

  const isFirstOrder = editingId !== null && codes.some((c) => c.id === editingId && c.code === FIRST_ORDER_CODE);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setIsSaving(true);

    const maxUses = form.max_uses.trim() === '' ? null : Number.parseInt(form.max_uses, 10);
    const payload = {
      code: form.code.trim().toUpperCase(),
      discount_amount: Number.parseFloat(form.discount_amount) || 0,
      discount_type: form.discount_type,
      max_uses: maxUses !== null && Number.isFinite(maxUses) ? maxUses : null,
      expires_at: form.expires_at.trim() === '' ? null : new Date(form.expires_at).toISOString(),
      active: form.active,
    };

    if (isFirstOrder && Number(minDraft.trim()) !== savedMin && !(await saveKey('first_order_min', minDraft.trim()))) {
      setIsSaving(false);
      return;
    }

    const { error } = editingId
      ? await supabase.from('promo_codes').update(payload).eq('id', editingId)
      : await supabase.from('promo_codes').insert(payload);
    setIsSaving(false);

    if (error) {
      console.error('Promo code save failed:', error);
      showToast(
        error.code === '23505' ? 'That code already exists' : 'Could not save the code',
        'error'
      );
      return;
    }
    showToast(editingId ? 'Promo code updated' : 'Promo code added');
    setForm(null);
    setEditingId(null);
    await load();
  };

  const startCreate = () => {
    setForm(emptyPromoCodeForm());
    setEditingId(null);
  };

  return (
    <section aria-label="Promo codes">
      <AdminPageHeader
        title="Promo Codes"
        primary={
          form === null ? (
            <button type="button" className="adm-btn adm-btn--primary" onClick={startCreate}>
              <AdminIcon name="plus" />
              Add code
            </button>
          ) : undefined
        }
      />

      {form !== null && (
        <div className="admin-panel">
          <PromoCodeForm
            form={form}
            title={editingId ? 'Edit Code' : 'New Code'}
            isSaving={isSaving}
            onChange={(patch) =>
              setForm((current) => (current ? { ...current, ...patch } : current))
            }
            onSubmit={handleSubmit}
            firstOrderMin={isFirstOrder ? { value: minDraft, onChange: setMinDraft } : undefined}
            onCancel={() => {
              setForm(null);
              setEditingId(null);
            }}
          />
        </div>
      )}

      <div className="admin-panel">
        <h3 className="admin-panel__title">Codes</h3>
        <p className="admin-panel__description">
          Customers redeem these on the Order Summary screen. Usage only counts once an order is
          actually placed, not when the code is typed in.
        </p>

        {isLoading ? (
          <div className="full-screen-center">
            <span className="spinner spinner--large" aria-hidden="true" />
          </div>
        ) : codes.length === 0 ? (
          <p className="review-admin__empty">No promo codes yet.</p>
        ) : (
          <ul className="review-admin__list">
            {codes.map((code) => {
              const expiry = formatExpiry(code.expires_at);
              const isExpired = code.expires_at !== null && new Date(code.expires_at) <= new Date();
              return (
                <li key={code.id} className="review-admin__row">
                  <div className="review-admin__info">
                    <span className="review-admin__name">
                      {code.code}
                      {!code.active && (
                        <span className="status-badge status-badge--inactive">Inactive</span>
                      )}
                      {isExpired && (
                        <span className="status-badge status-badge--inactive">Expired</span>
                      )}
                    </span>
                    <span className="review-admin__quote">
                      {code.discount_type === 'percent'
                        ? `${code.discount_amount}% off`
                        : `৳${code.discount_amount} off`}
                      {code.code === FIRST_ORDER_CODE && ` a first order of ${takaTight(savedMin)} or more`}
                      {' — '}
                      {code.times_used} / {code.max_uses ?? '∞'} used
                    </span>
                    {expiry && <span className="review-admin__country">Expires {expiry}</span>}
                  </div>

                  <div className="review-admin__actions">
                    <KebabMenu
                      label={`Actions for ${code.code}`}
                      items={[
                        {
                          label: code.active ? 'Deactivate' : 'Activate',
                          icon: code.active ? 'eye-off' : 'eye',
                          onSelect: () => void handleToggleActive(code),
                        },
                        {
                          label: 'Edit',
                          icon: 'edit',
                          onSelect: () => {
                            setForm(promoCodeToForm(code));
                            setEditingId(code.id);
                            setMinDraft(String(savedMin));
                          },
                        },
                        { label: 'Delete', icon: 'trash', danger: true, onSelect: () => setPendingDelete(code) },
                      ]}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <ConfirmDialog
        isOpen={pendingDelete !== null}
        title="Delete promo code?"
        message={pendingDelete ? `"${pendingDelete.code}" will be permanently removed.` : ''}
        confirmLabel="Delete"
        onConfirm={handleDelete}
        onClose={() => setPendingDelete(null)}
      />
    </section>
  );
}
