import { useProducts } from '../../contexts/ProductContext';
import { useCheckoutState } from '../../features/checkout/useCheckoutState';
import { DELIVERY_ZONES } from '../../features/checkout/types';
import { formatTaka } from '../../lib/format';
import '../../styles/fix170.css';

/** Fix 170: what delivery costs, said before checkout. Hidden when the cart
 *  already has free delivery. The amounts are the ones in Settings. */
export function DeliveryFeeLine({ className = '' }: { className?: string }) {
  const { settings } = useProducts();
  const { deliveryFree } = useCheckoutState();
  if (deliveryFree) return null;

  const fee = (id: 'inside_dhaka' | 'outside_dhaka'): number => {
    const saved = Number(settings[`delivery_fee_${id}`]);
    if (Number.isFinite(saved) && saved > 0) return saved;
    return DELIVERY_ZONES.find((z) => z.id === id)?.fee ?? 0;
  };

  return (
    <p className={`dfee${className ? ` ${className}` : ''}`} data-testid="delivery-fee-line">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2.5 6.5h11v9h-11z" />
        <path d="M13.5 9.5h4l3 3v3h-7z" />
        <circle cx="6.5" cy="17.5" r="1.6" />
        <circle cx="17" cy="17.5" r="1.6" />
      </svg>
      <span>
        Delivery <b>{formatTaka(fee('inside_dhaka'))}</b> in Dhaka, <b>{formatTaka(fee('outside_dhaka'))}</b> outside
      </span>
    </p>
  );
}
