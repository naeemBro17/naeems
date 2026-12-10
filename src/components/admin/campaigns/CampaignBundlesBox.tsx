import { useState } from 'react';
import { AdminIcon } from '../ui/AdminIcon';
import { Toggle } from '../edit-sheets/SheetChrome';
import { MoneyInput } from '../../shared/MoneyInput';
import { moneyText } from '../../../lib/money/format';
import { normalPrice, type CampaignMode } from '../../../lib/campaigns';
import { rowSalePrice, type EditorBlock, type EditorRow } from '../../../lib/campaignsAdmin';
import {
  BUNDLE_NAME_MAX,
  bundleProblem,
  bundleSaving,
  bundleSeparateTotal,
  type BundleLinePrice,
  type CampaignBundle,
} from '../../../lib/campaignBundles';

/** One product (and size) in a bundle, in the editor. */
export interface EditorBundleItem {
  productId: string;
  /** null = the product's own size (or a product without sizes). */
  variantId: string | null;
}

/** One bundle in the editor (Batch 80). */
export interface EditorBundle {
  /** Only for React lists. */
  key: string;
  /** Batch 81: the saved bundle's id (null for a new one). Sent back on
   *  Save so the bundle keeps its id: carts and past orders point at it. */
  id: string | null;
  name: string;
  priceInput: string;
  /** Batch 81: "Show to customers" (false for new bundles). */
  isLive: boolean;
  items: EditorBundleItem[];
  /** "A product was removed from this campaign…", or null. */
  note: string | null;
}

export const BUNDLE_REMOVED_NOTE = 'A product was removed from this campaign, so it was taken out of this bundle.';

let keySeq = 0;
function newKey(): string {
  keySeq += 1;
  return `bundle-${keySeq}`;
}

export function emptyBundle(): EditorBundle {
  return { key: newKey(), id: null, name: '', priceInput: '', isLive: false, items: [], note: null };
}

function rowOf(blocks: readonly EditorBlock[], item: EditorBundleItem): { block: EditorBlock; row: EditorRow } | null {
  const block = blocks.find((b) => b.productId === item.productId);
  const row = block?.rows.find((r) => r.variantId === item.variantId);
  return block && row ? { block, row } : null;
}

/** The saved bundles back into the editor. Items whose product (or size) is
 *  no longer in the campaign are taken out, with the note on that bundle. */
export function bundlesToEditor(bundles: readonly CampaignBundle[], blocks: readonly EditorBlock[]): EditorBundle[] {
  return bundles.map((b) => {
    const items = b.items.map((i) => ({ productId: i.product_id, variantId: i.variant_id }));
    const kept = items.filter((i) => rowOf(blocks, i) !== null);
    return {
      key: newKey(),
      id: b.id,
      name: b.name,
      priceInput: String(b.bundle_price),
      isLive: b.is_live,
      items: kept,
      note: kept.length < items.length ? BUNDLE_REMOVED_NOTE : null,
    };
  });
}

/** Takes a product that left the campaign out of every bundle using it. */
export function withoutProduct(bundles: readonly EditorBundle[], productId: string): EditorBundle[] {
  return bundles.map((b) =>
    b.items.some((i) => i.productId === productId)
      ? { ...b, items: b.items.filter((i) => i.productId !== productId), note: BUNDLE_REMOVED_NOTE }
      : b
  );
}

function bundlePriceOf(b: EditorBundle): number {
  return b.priceInput.trim() === '' ? Number.NaN : Number(b.priceInput);
}

/** What one size costs in the campaign being edited (its sale price, else
 *  the shop's normal price). */
function editorRowPrice(row: EditorRow, mode: CampaignMode, percent: number | null): number {
  return rowSalePrice(row, mode, percent) ?? normalPrice(row.retail, row.offer);
}

/** The editor's "bought separately" total, from the prices on screen. */
export function editorSeparateTotal(
  bundle: EditorBundle,
  blocks: readonly EditorBlock[],
  mode: CampaignMode,
  percent: number | null
): number {
  const lines: BundleLinePrice[] = [];
  const price = new Map<string, number>();
  for (const item of bundle.items) {
    const found = rowOf(blocks, item);
    if (!found) continue;
    price.set(`${item.productId}::${item.variantId ?? ''}`, editorRowPrice(found.row, mode, percent));
    lines.push({ product_id: item.productId, variant_id: item.variantId, quantity: 1, retail: found.row.retail, offer: found.row.offer });
  }
  return bundleSeparateTotal(lines, (productId, variantId) => price.get(`${productId}::${variantId ?? ''}`) ?? 0);
}

/** The message under a bundle that stops saving, or null. */
export function editorBundleProblem(
  bundle: EditorBundle,
  blocks: readonly EditorBlock[],
  mode: CampaignMode,
  percent: number | null
): string | null {
  const total = editorSeparateTotal(bundle, blocks, mode, percent);
  switch (bundleProblem(bundle.name, bundle.items.length, bundlePriceOf(bundle), total)) {
    case 'name':
      return 'Give the bundle a name.';
    case 'few-items':
      return 'A bundle needs at least 2 products.';
    case 'price':
      return 'Type the bundle price.';
    case 'not-cheaper':
      return `Bundle price must be lower than ${moneyText(total)}.`;
    default:
      return null;
  }
}

/** The bundles admin_save_campaign_bundles() takes (quantity is 1 for now).
 *  A new bundle sends its list key, which never matches a saved bundle, so
 *  the database saves it as new. */
export function editorToBundles(bundles: readonly EditorBundle[], campaignId: string): CampaignBundle[] {
  return bundles.map((b) => ({
    id: b.id ?? b.key,
    campaign_id: campaignId,
    name: b.name.trim(),
    bundle_price: bundlePriceOf(b),
    is_live: b.isLive,
    items: b.items.map((i) => ({ product_id: i.productId, variant_id: i.variantId, quantity: 1 })),
  }));
}

/** The sizes of a product that can go in a bundle: those on sale in this
 *  campaign; every size while none is priced yet. */
function bundleRows(block: EditorBlock, mode: CampaignMode, percent: number | null): EditorRow[] {
  const onSale = block.rows.filter((r) => rowSalePrice(r, mode, percent) !== null);
  return onSale.length > 0 ? onSale : block.rows;
}

interface BoxProps {
  blocks: readonly EditorBlock[];
  mode: CampaignMode;
  percent: number | null;
  bundles: readonly EditorBundle[];
  /** 'missing' = migration-080 is not run yet. */
  status: 'loading' | 'ready' | 'missing';
  /** Show each bundle's problem (after a Save that was blocked). */
  showProblems: boolean;
  onChange: (next: EditorBundle[]) => void;
}

/**
 * Batch 80: the editor's Bundles box. Named groups of this campaign's
 * products with one bundle price below what they cost one by one. They are
 * saved with the campaign (the page's own Save button). Every button here
 * is neutral: Save stays the only orange element on the page.
 */
export function CampaignBundlesBox({ blocks, mode, percent, bundles, status, showProblems, onChange }: BoxProps) {
  const [picking, setPicking] = useState<string | null>(null);
  // Batch 81: the bundle whose switch was tapped while it has a problem.
  const [blockedOn, setBlockedOn] = useState<string | null>(null);

  const update = (key: string, change: (b: EditorBundle) => EditorBundle) => onChange(bundles.map((b) => (b.key === key ? change(b) : b)));

  return (
    <section className="cmpa-box" aria-label="Bundles" data-testid="campaign-bundles">
      <div className="cmpa-box__head">
        <h2>Bundles</h2>
      </div>
      <p className="cmpa-hint b80-intro">Group campaign products into one bundle with an extra discount. Customers buy the whole bundle together.</p>

      {status === 'loading' ? (
        <span className="spinner" aria-label="Loading bundles" />
      ) : status === 'missing' ? (
        <p className="b78-warn" role="note" data-testid="campaign-bundles-missing">
          Run the Batch 80 SQL in Supabase first, or bundles cannot be saved.
        </p>
      ) : (
        <>
          {blocks.length < 2 && (
            <p className="cmpa-muted" data-testid="campaign-bundles-few">
              Add at least 2 products above to make a bundle.
            </p>
          )}
          {(bundles.length > 0 || blocks.length >= 2) && (
            <ol className="b80-list">
              {bundles.map((b, bi) => {
                const total = editorSeparateTotal(b, blocks, mode, percent);
                const price = bundlePriceOf(b);
                const priced = Number.isFinite(price) && price > 0;
                const currentProblem = editorBundleProblem(b, blocks, mode, percent);
                const problem = showProblems || blockedOn === b.key ? currentProblem : null;
                const open = picking === b.key;
                return (
                  <li key={b.key} className="b80-bundle" data-testid="campaign-bundle">
                    <div className="b80-bundle__head">
                      <span className="b80-bundle__num" aria-hidden="true">{bi + 1}</span>
                      <input
                        className="cmpa-input b80-bundle__name"
                        value={b.name}
                        maxLength={BUNDLE_NAME_MAX}
                        onChange={(e) => update(b.key, (x) => ({ ...x, name: e.target.value }))}
                        placeholder="e.g. Hair Care Bundle"
                        aria-label="Bundle name"
                        data-testid="bundle-name"
                      />
                      <button
                        type="button"
                        className="adm-btn adm-btn--ghost b80-remove"
                        onClick={() => onChange(bundles.filter((_, i) => i !== bi))}
                        data-testid="bundle-remove"
                      >
                        Remove bundle
                      </button>
                    </div>
                    <div className="b80-bundle__body">
                    {b.note && (
                      <p className="cmpa-hint b80-note" role="note" data-testid="bundle-note">
                        {b.note}
                      </p>
                    )}

                    <div className="cmpa-field">
                      <span className="cmpa-label">Products</span>
                      {b.items.length === 0 ? (
                        <span className="cmpa-hint">No products yet.</span>
                      ) : (
                        <ul className="b80-items">
                          {b.items.map((item) => {
                            const found = rowOf(blocks, item);
                            if (!found) return null;
                            return (
                              <li key={`${item.productId}::${item.variantId ?? ''}`} className="b80-item" data-testid="bundle-item">
                                <span className="b80-item__name">
                                  {found.block.name}
                                  {found.row.label && <small>{found.row.label}</small>}
                                </span>
                                <b className="b80-item__price">{moneyText(editorRowPrice(found.row, mode, percent))}</b>
                                <button
                                  type="button"
                                  className="adm-btn adm-btn--ghost b80-item-remove"
                                  onClick={() =>
                                    update(b.key, (x) => ({
                                      ...x,
                                      items: x.items.filter((i) => !(i.productId === item.productId && i.variantId === item.variantId)),
                                    }))
                                  }
                                  aria-label={`Remove ${found.block.name}${found.row.label ? ` ${found.row.label}` : ''} from the bundle`}
                                  data-testid="bundle-item-remove"
                                >
                                  <span aria-hidden="true">×</span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                      <button
                        type="button"
                        className="adm-btn adm-btn--ghost b80-add-product"
                        onClick={() => setPicking(open ? null : b.key)}
                        aria-expanded={open}
                        data-testid="bundle-add-product"
                      >
                        <AdminIcon name="plus" className="adm-icon--sm" />
                        Add product
                      </button>
                      {open && (
                        <ul className="b80-pick" aria-label="Campaign products" data-testid="bundle-picker">
                          {blocks.flatMap((block) =>
                            bundleRows(block, mode, percent).map((row) => {
                              const taken = b.items.some((i) => i.productId === block.productId && i.variantId === row.variantId);
                              return (
                                <li key={`${block.productId}::${row.variantId ?? ''}`}>
                                  <button
                                    type="button"
                                    className="b80-pick__btn"
                                    disabled={taken}
                                    onClick={() => {
                                      update(b.key, (x) => ({ ...x, items: [...x.items, { productId: block.productId, variantId: row.variantId }], note: null }));
                                      setPicking(null);
                                    }}
                                    data-testid="bundle-pick"
                                  >
                                    <span className="b80-item__name">
                                      {block.name}
                                      {row.label && <small>{row.label}</small>}
                                    </span>
                                    <b className="b80-item__price">{taken ? 'Added' : moneyText(editorRowPrice(row, mode, percent))}</b>
                                  </button>
                                </li>
                              );
                            })
                          )}
                        </ul>
                      )}
                    </div>

                    <label className="cmpa-field">
                      <span className="cmpa-label">Bundle price (৳)</span>
                      <MoneyInput
                        min="0"
                        value={b.priceInput}
                        onChange={(e) => update(b.key, (x) => ({ ...x, priceInput: e.target.value }))}
                        placeholder="e.g. 4199"
                        data-testid="bundle-price"
                      />
                    </label>
                    {b.items.length >= 2 &&
                      (priced && price >= total ? (
                        <p className="b80-sum b80-sum--bad" data-testid="bundle-sum">
                          Bundle price must be lower than {moneyText(total)}.
                        </p>
                      ) : (
                        <p className="b80-sum" data-testid="bundle-sum">
                          Bought separately {moneyText(total)}.
                          {priced ? (
                            <>
                              {' '}
                              <span className="b80-sum__save">Customer saves {moneyText(bundleSaving(total, price))}.</span>
                            </>
                          ) : ''}
                        </p>
                      ))}

                    <div className="pform-switch b81-live" data-testid="bundle-live">
                      <span className="pform-switch__text">
                        <span className="toggle-label">Show to customers</span>
                        <span className="form-helper">Customers can see and buy this bundle.</span>
                      </span>
                      <Toggle
                        checked={b.isLive}
                        onChange={(next) => {
                          if (next && currentProblem !== null) {
                            setBlockedOn(b.key);
                            return;
                          }
                          setBlockedOn(null);
                          update(b.key, (x) => ({ ...x, isLive: next }));
                        }}
                        label="Show to customers"
                      />
                    </div>

                    {problem && (
                      <p className="form-error" role="alert" data-testid="bundle-error">
                        {problem}
                      </p>
                    )}
                    </div>
                  </li>
                );
              })}
              {blocks.length >= 2 && (
                <li className="b80-add-cell">
                  <button
                    type="button"
                    className="adm-btn adm-btn--ghost b80-add-round"
                    onClick={() => {
                      const next = emptyBundle();
                      onChange([...bundles, next]);
                      setPicking(next.key);
                      const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                      window.requestAnimationFrame(() => {
                        const cards = document.querySelectorAll('[data-testid="campaign-bundle"]');
                        cards[cards.length - 1]?.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
                      });
                    }}
                    aria-label="Add bundle"
                    data-testid="bundle-add"
                  >
                    <AdminIcon name="plus" className="adm-icon--sm" />
                  </button>
                </li>
              )}
            </ol>
          )}
        </>
      )}
    </section>
  );
}
