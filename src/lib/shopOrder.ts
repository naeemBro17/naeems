import type { ProductListItem } from '../types';
import { isOutOfStock } from './stockStatus';

/** Products a customer can buy first, sold out ones last. Inside each part
 *  the order stays as it was, so a product is back in its place the moment
 *  it has stock again. */
export function soldOutLast(products: readonly ProductListItem[]): ProductListItem[] {
  const buyable: ProductListItem[] = [];
  const soldOut: ProductListItem[] = [];
  for (const p of products) (isOutOfStock(p) ? soldOut : buyable).push(p);
  return [...buyable, ...soldOut];
}
