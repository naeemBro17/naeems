import type { CartBundle } from '../../contexts/CartContext';
import type { CartLineSale } from '../../features/checkout/types';
import { CartSaleTag } from '../campaign/CartSaleTag';
import '../../styles/batch81.css';

interface CartBundleCardProps {
  bundle: CartBundle;
  /** null when fine, otherwise the text to show (sold out / no longer available). */
  problem: string | null;
  maxQuantity: number;
  onQuantity: (quantity: number) => void;
  onRemove: () => void;
  /** The bundle's campaign while live: its "ends in" line under the name. */
  sale?: CartLineSale | null;
}

function formatTaka(n: number): string {
  return `৳${Math.round(n).toLocaleString('en-US')}`;
}

/**
 * Batch 81: one bundle in the cart: ONE locked card. Its products are listed
 * but cannot be changed one by one; only how many bundles, or the whole
 * bundle removed. The price is the bundle price (near-black, never orange).
 */
export function CartBundleCard({ bundle, problem, maxQuantity, onQuantity, onRemove, sale = null }: CartBundleCardProps) {
  const total = bundle.priceAtAdd * bundle.quantity;
  const saving = Math.max(0, Math.round((bundle.separateAtAdd - bundle.priceAtAdd) * bundle.quantity));
  return (
    <article className={`cartb${problem ? ' cartb--bad' : ''}`} data-testid="cart-bundle" aria-label={`${bundle.name}, bundle`}>
      <div className="cartb__head">
        <h3 className="cartb__name">{bundle.name}</h3>
        <button type="button" className="cartb__remove" onClick={onRemove} data-testid="cart-bundle-remove">
          Remove
        </button>
      </div>
      {sale && !problem ? <CartSaleTag sale={sale} /> : null}
      <ul className="cartb__list">
        {bundle.lines.map((l) => (
          <li key={`${l.productId}:${l.variantId ?? ''}`}>
            {l.name}
            {l.label ? <span className="cartb__label"> {l.label}</span> : null}
          </li>
        ))}
      </ul>
      {problem ? (
        <p className="cartb__problem" role="alert" data-testid="cart-bundle-problem">
          {problem}
        </p>
      ) : null}
      <div className="cartb__foot">
        <div className="cartb__step" role="group" aria-label="Bundle quantity">
          <button type="button" className="cartb__btn" aria-label="Decrease quantity" onClick={() => onQuantity(bundle.quantity - 1)} data-testid="cart-bundle-minus">
            −
          </button>
          <span className="cartb__qty" data-testid="cart-bundle-qty">
            {bundle.quantity}
          </span>
          <button
            type="button"
            className="cartb__btn"
            aria-label="Increase quantity"
            disabled={bundle.quantity >= maxQuantity || problem !== null}
            onClick={() => onQuantity(bundle.quantity + 1)}
            data-testid="cart-bundle-plus"
          >
            +
          </button>
        </div>
        <div className="cartb__money">
          <div className="cartb__price" data-testid="cart-bundle-total">
            {formatTaka(total)}
          </div>
          {saving > 0 ? (
            <div className="cartb__save" data-testid="cart-bundle-save">
              You save {formatTaka(saving)}
            </div>
          ) : null}
        </div>
      </div>
    </article>
  );
}
