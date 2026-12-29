import { useEffect, useState } from 'react';
import { BottomSheet } from '../shared/BottomSheet';
import { formatTaka } from '../../lib/format';
import type { SellableOption, SellableProduct } from '../../lib/manualOrderSearch';
import { stockLine } from '../../lib/newOrderLook';
import { AdminIcon } from './ui/AdminIcon';
import type { ListKeyboard } from './useListKeyboard';
import { useOwedStock } from './OwedStock';
import { packKey } from '../../lib/inventory/api';
import { pickerMinusText } from '../../lib/inventory/netStock';

/** Fix 164: "−3 pcs" for an option sold without stock (staff with "View
 *  profit & costs", Inventory mode On), else null. */
type MinusFor = (option: SellableOption) => string | null;
const NO_MINUS: MinusFor = () => null;

/** Batch 63: the neutral tile's bottle outline when a product has no photo. */
export function BottleIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 3h4v3h-4z" />
      <path d="M8.5 6h7a1.5 1.5 0 0 1 1.5 1.5V19a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V7.5A1.5 1.5 0 0 1 8.5 6z" />
      <path d="M7 11h10" />
    </svg>
  );
}

/** Batch 63: one result with its small photo, name, stock line and price
 *  (or "3 sizes · from ৳…" and a chevron for a product with sizes). */
function PhotoRow({
  group,
  onTap,
  optionId,
  selected = false,
  f96 = false,
  added = 0,
  minusFor = NO_MINUS,
}: {
  group: SellableProduct;
  onTap: () => void;
  minusFor?: MinusFor;
  /** Batch 64: set when the list has arrow keys (a listbox row). */
  optionId?: string;
  selected?: boolean;
  /** Fix 96: New order's look (Batch 64's small photo tile, 2-line name) and "Added x2". */
  f96?: boolean;
  added?: number;
}) {
  const single = group.options.length === 1 ? group.options[0] : null;
  const thumb = single ? single.thumbUrl : (group.options[0]?.thumbUrl ?? null);
  const stock = single ? stockLine(single.stockQuantity) : null;
  const minus = single ? minusFor(single) : null;
  const isOut = stock?.tone === 'out' && minus === null;
  if (f96) {
    return (
      <button
        type="button"
        className={`f96-res${selected ? ' is-active' : ''}`}
        onClick={onTap}
        data-testid="manual-product-result"
        {...(optionId ? { id: optionId, role: 'option', 'aria-selected': selected, tabIndex: -1 } : {})}
      >
        <span className="nord-thumb nord-thumb--sm">
          {thumb ? <img loading="lazy" src={thumb} alt="" width={44} height={44} decoding="async" /> : <BottleIcon />}
        </span>
        <span className="f96-res-main">
          <span className="f96-res-name">{single ? single.label : group.name}</span>
          <span className="f96-res-sub">
            {single ? (
              minus ? (
                <span className="adm-picker-minus" data-testid="manual-product-stock">
                  {minus}
                </span>
              ) : (
                stock && (
                  <span className={isOut ? 'f96-stock-out' : 'f96-stock-ok'} data-testid="manual-product-stock">
                    {stock.text}
                  </span>
                )
              )
            ) : (
              `${group.options.length} sizes · from ${formatTaka(Math.min(...group.options.map((o) => o.listPrice)))}`
            )}
          </span>
          {added > 0 && (
            <span className="f96-added" data-testid="f96-added">
              Added x{added}
            </span>
          )}
        </span>
        {single ? (
          <span className="f96-res-price" data-testid="manual-product-price">
            {formatTaka(single.listPrice)}
          </span>
        ) : (
          <AdminIcon name="chevron-right" className="nord-res__go" />
        )}
      </button>
    );
  }
  return (
    <button
      type="button"
      className={`nord-res${isOut ? ' nord-res--out' : ''}${selected ? ' is-active' : ''}`}
      onClick={onTap}
      data-testid="manual-product-result"
      {...(optionId ? { id: optionId, role: 'option', 'aria-selected': selected, tabIndex: -1 } : {})}
    >
      <span className="nord-thumb">
        {thumb ? <img loading="lazy" src={thumb} alt="" width={52} height={52} decoding="async" /> : <BottleIcon />}
      </span>
      <span className="nord-res__main">
        <span className="nord-res__name">{single ? single.label : group.name}</span>
        {single ? (
          minus ? (
            <span className="nord-res__sub" data-testid="manual-product-stock">
              <span className="adm-picker-minus">{minus}</span>
            </span>
          ) : (
            stock && (
              <span className="nord-res__sub" data-testid="manual-product-stock">
                {stock.tone === 'normal' ? stock.text : <span className={stock.tone === 'low' ? 'is-low' : 'is-out'}>{stock.text}</span>}
              </span>
            )
          )
        ) : (
          <span className="nord-res__sub">
            {group.options.length} sizes · from {formatTaka(Math.min(...group.options.map((o) => o.listPrice)))}
          </span>
        )}
      </span>
      {single ? (
        <span className="nord-res__price" data-testid="manual-product-price">
          {formatTaka(single.listPrice)}
          {single.retailPrice > single.listPrice && <s>{formatTaka(single.retailPrice)}</s>}
        </span>
      ) : (
        <AdminIcon name="chevron-right" className="nord-res__go" />
      )}
    </button>
  );
}

/**
 * Batch 45 Part 4 (shared since Batch 47 by New order and Edit order): the
 * search results — each product once — and the size picker a product with
 * options opens. A product without options is added on one tap.
 *
 * Batch 63: New order and Edit order show the rows with photos
 * (`photos`); the combo editor keeps the plain rows.
 */
export function ProductResults({
  results,
  onAdd,
  className = 'picker-sheet__list',
  photos = false,
  label,
  keyboard,
  f96 = false,
  addedCount,
}: {
  results: SellableProduct[];
  onAdd: (option: SellableOption, quantity: number) => void;
  className?: string;
  photos?: boolean;
  /** A small heading at the top of the list (New order: "Products"). */
  label?: string;
  /** Batch 64: arrow keys and Enter from the search box (photo rows only). */
  keyboard?: ListKeyboard;
  /** Fix 96: New order's row look, and how many of a product are on the order. */
  f96?: boolean;
  addedCount?: (group: SellableProduct) => number;
}) {
  const [picking, setPicking] = useState<SellableProduct | null>(null);
  const keys = photos ? keyboard : undefined;
  // Fix 164: the same minus stock as the Products list (read once).
  const { owed, inventoryOn } = useOwedStock();
  const minusFor: MinusFor = (o) =>
    owed.size === 0 ? null : pickerMinusText(o.stockQuantity, owed.get(packKey(o.productId, o.variantId)), inventoryOn);
  const tap = (group: SellableProduct) => (group.options.length === 1 ? onAdd(group.options[0], 1) : setPicking(group));
  if (keys) {
    keys.pickRef.current = (index) => {
      const group = results[index];
      if (group) tap(group);
    };
  }
  if (results.length === 0 && picking === null) return null;
  return (
    <>
      {results.length > 0 && (
        <ul
          className={className}
          data-testid="manual-product-results"
          {...(keys ? { id: keys.listId, role: 'listbox', 'aria-label': label ?? 'Products' } : {})}
        >
          {label && (
            <li className="nord-drop__label" aria-hidden="true" role={keys ? 'presentation' : undefined}>
              {label}
            </li>
          )}
          {results.map((group, index) => (
            <li key={group.productId} role={keys ? 'presentation' : undefined}>
              {photos ? (
                <PhotoRow
                  group={group}
                  onTap={() => tap(group)}
                  optionId={keys?.optionId(index)}
                  selected={keys !== undefined && keys.active === index}
                  f96={f96}
                  added={addedCount ? addedCount(group) : 0}
                  minusFor={minusFor}
                />
              ) : (
              <button
                type="button"
                className="picker-sheet__row"
                onClick={() => tap(group)}
                data-testid="manual-product-result"
              >
                <span className="picker-sheet__row-label">
                  {group.options.length === 1 ? group.options[0].label : group.name}
                  <span className="picker-sheet__row-sub">
                    {group.options.length === 1
                      ? `${formatTaka(group.options[0].listPrice)}${group.options[0].stockQuantity !== null ? ` · stock ${minusFor(group.options[0]) ?? group.options[0].stockQuantity}` : ''}`
                      : `${group.options.length} sizes · from ${formatTaka(Math.min(...group.options.map((o) => o.listPrice)))}`}
                  </span>
                </span>
              </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <ManualOptionPicker
        product={picking}
        minusFor={minusFor}
        onClose={() => setPicking(null)}
        onAdd={(option, quantity) => {
          onAdd(option, quantity);
          setPicking(null);
        }}
      />
    </>
  );
}

/** "Pick a size": its own size first, then each option with its price and
 *  stock, a quantity, and Add to order. */
export function ManualOptionPicker({
  product,
  onClose,
  onAdd,
  minusFor = NO_MINUS,
}: {
  product: SellableProduct | null;
  onClose: () => void;
  /** Fix 164: each option's own minus stock ("−2 pcs"). */
  minusFor?: MinusFor;
  onAdd: (option: SellableOption, quantity: number) => void;
}) {
  const [pickKey, setPickKey] = useState<string | null>(null);
  const [pickQty, setPickQty] = useState(1);

  useEffect(() => {
    setPickKey(null);
    setPickQty(1);
  }, [product]);

  return (
    <BottomSheet isOpen={product !== null} onClose={onClose} title={product ? `Pick a size: ${product.name}` : 'Pick a size'}>
      {product && (
        <div className="manual-pick" data-testid="manual-option-picker">
          <p className="manual-pick__title">{product.name}</p>
          <ul className="manual-pick__list" role="radiogroup" aria-label="Size">
            {product.options.map((o) => {
              const minus = minusFor(o);
              const soldOut = o.stockQuantity !== null && o.stockQuantity <= 0;
              return (
                <li key={o.key}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={pickKey === o.key}
                    className={`manual-pick__row${pickKey === o.key ? ' manual-pick__row--on' : ''}`}
                    onClick={() => setPickKey(o.key)}
                    data-testid="manual-option"
                  >
                    <span className="manual-pick__name">{o.variantLabel ?? 'Own size'}</span>
                    <span className="manual-pick__meta">
                      {formatTaka(o.listPrice)} ·{' '}
                      {minus ? (
                        <span className="adm-picker-minus" data-testid="manual-option-minus">
                          stock {minus}
                        </span>
                      ) : o.stockQuantity === null ? (
                        'stock not counted'
                      ) : soldOut ? (
                        'Sold out'
                      ) : (
                        `stock ${o.stockQuantity}`
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="manual-pick__qty">
            <span>Quantity</span>
            <button type="button" className="adm-btn adm-btn--ghost adm-btn--sm" aria-label="One less" onClick={() => setPickQty((q) => Math.max(1, q - 1))}>
              −
            </button>
            <span data-testid="manual-pick-qty">{pickQty}</span>
            <button type="button" className="adm-btn adm-btn--ghost adm-btn--sm" aria-label="One more" onClick={() => setPickQty((q) => q + 1)}>
              +
            </button>
          </div>
          <button
            type="button"
            className="adm-btn adm-btn--primary adm-btn--lg"
            disabled={pickKey === null}
            onClick={() => {
              const option = product.options.find((o) => o.key === pickKey);
              if (option) onAdd(option, pickQty);
            }}
            data-testid="manual-pick-add"
          >
            Add to order
          </button>
        </div>
      )}
    </BottomSheet>
  );
}
