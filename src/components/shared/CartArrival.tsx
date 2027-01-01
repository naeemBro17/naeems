import { useEffect } from 'react';
import { useCart } from '../../contexts/CartContext';
import { useProducts } from '../../contexts/ProductContext';
import { hasCarriedCart, takeCarriedCart } from '../../lib/cartCarry';
import { campaignsLoaded, normalPrice, saleFor } from '../../lib/campaigns';
import { useLiveCampaigns } from '../../contexts/CampaignContext';

/**
 * Fix 175: the cart somebody filled inside Messenger, put into this browser's
 * cart once the products are here. Only what is not in the cart yet, at the
 * shop's own price today.
 */
export function CartArrival() {
  const { products, variantsFor } = useProducts();
  const { items, addItem } = useCart();
  const campaigns = useLiveCampaigns();
  const ready = products.length > 0 && campaignsLoaded();

  useEffect(() => {
    if (!ready || !hasCarriedCart()) return;
    for (const line of takeCarriedCart()) {
      const product = products.find((p) => p.id === line.productId);
      if (!product || !product.is_active) continue;
      if (items.some((i) => i.productId === line.productId && i.variantId === line.variantId)) continue;
      const own = line.variantId === null || line.variantId === line.productId;
      const option = own ? null : variantsFor(line.productId).find((v) => v.id === line.variantId);
      if (!own && !option) continue;
      const retail = option ? option.retail_price : product.retail_price;
      const offer = option ? option.offer_price : product.offer_price;
      const sale = saleFor(product.id, own ? null : line.variantId, retail, offer);
      addItem(
        product.id,
        sale ? sale.price : normalPrice(retail, offer),
        line.variantId === null ? null : { id: line.variantId, label: line.label ?? '' },
        line.quantity
      );
    }
  }, [ready, campaigns, products, variantsFor, items, addItem]);

  return null;
}
