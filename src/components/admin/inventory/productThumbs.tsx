import { useMemo } from 'react';
import { useProducts } from '../../../contexts/ProductContext';
import { coverImage, isSmallCopy } from '../../../lib/productImages';

/** Fix 95 / Fix 96: "product:option" key of a small photo. */
export const thumbKey = (productId: string, variantId: string | null) => `${productId}:${variantId ?? ''}`;

/** "BA" for "Bioderma Atoderm" — the photo placeholder. */
function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
  return (words.slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase();
}

/** The small product photo (34 × 34, lazy), or the name's initials. */
export function Thumb({ url, name }: { url: string | null; name: string }) {
  if (url) return <img className="f95-thumb" loading="lazy" src={url} alt="" decoding="async" width={34} height={34} data-testid="f95-thumb" />;
  return (
    <span className="f95-thumb" aria-hidden="true" data-testid="f95-thumb">
      {initials(name)}
    </span>
  );
}

/** The small photo of each product / size; never the full-size photo. */
export function useProductThumbs(): Map<string, string | null> {
  const { products, adminVariantsFor } = useProducts();
  return useMemo(() => {
    const map = new Map<string, string | null>();
    for (const p of products) {
      const cover = coverImage(p);
      const productThumb = isSmallCopy(cover, p.image_urls_thumb?.[0]) ? (p.image_urls_thumb?.[0] as string) : null;
      map.set(thumbKey(p.id, null), productThumb);
      for (const v of adminVariantsFor(p.id)) {
        const own = v.image_url && isSmallCopy(v.image_url, v.image_url_thumb) ? (v.image_url_thumb as string) : null;
        map.set(thumbKey(p.id, v.id), own ?? productThumb);
      }
    }
    return map;
  }, [products, adminVariantsFor]);
}
