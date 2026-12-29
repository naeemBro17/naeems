import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../../../lib/supabase';
import { adminPath } from '../../../lib/adminPages';
import { sectionPath, type AdminSection } from '../../../lib/adminNav';
import { moneyText } from '../../../lib/money/format';
import { fetchProductsReport } from '../../../lib/reports/api';
import type { DateRange } from '../../../lib/reports/periods';
import { bestSellers, type BestSeller } from '../../../lib/homeDash';
import { readSwr, writeSwr } from '../../../lib/swrCache';
import { ActionLink } from '../../shared/ActionLink';
import { AdminIcon } from '../ui/AdminIcon';

interface Props {
  range: DateRange;
  /** "this month", "this week", "in November", … */
  title: string;
  onOpen: (section: AdminSection, params?: Record<string, string>) => void;
  /** The signed-in user: the saved copy is kept per user (null: no copy). */
  userId: string | null;
}

/** Batch 76: the saved copy of one date range's best sellers. */
interface BestSellersCopy {
  rows: BestSeller[];
  /** [product id, first thumbnail link] */
  images: [string, string][];
}

/**
 * Batch 75 Part 1: the five best sellers of the dashboard's dates, from
 * report_products (the Reports → Products numbers). Website sales only.
 * Batch 75 Part 2: each row shows the product's first thumbnail.
 * Batch 76: the last copy for these dates shows at once (saved in this
 * browser per user) and is refreshed quietly in the background.
 */
export function BestSellers({ range, title, onOpen, userId }: Props) {
  const navigate = useNavigate();
  const swrKey = userId ? `home-best-sellers:${userId}:${range.from}:${range.to}` : null;
  const [rows, setRows] = useState<BestSeller[] | null>(() => (swrKey ? readSwr<BestSellersCopy>(swrKey)?.data.rows ?? null : null));
  const [error, setError] = useState<string | null>(null);
  const [images, setImages] = useState<Map<string, string>>(
    () => new Map(swrKey ? readSwr<BestSellersCopy>(swrKey)?.data.images ?? [] : [])
  );

  useEffect(() => {
    let alive = true;
    // This range's saved copy (or the loading rows) while the fresh numbers
    // load — never the previous range's rows under the new title.
    const copy = swrKey ? readSwr<BestSellersCopy>(swrKey)?.data ?? null : null;
    setRows(copy?.rows ?? null);
    setImages(new Map(copy?.images ?? []));
    setError(null);
    void fetchProductsReport(range).then(async (answer) => {
      if (!alive) return;
      if (answer.kind === 'ready') {
        const best = bestSellers(answer.data.sold, answer.data.units);
        setRows(best);
        if (best.length === 0) {
          setImages(new Map());
          if (swrKey) writeSwr<BestSellersCopy>(swrKey, { rows: best, images: [] });
          return;
        }
        const { data } = await supabase
          .from('products')
          .select('id, image_urls_thumb')
          .in('id', best.map((r) => r.productId));
        if (!alive) return;
        const found = new Map<string, string>();
        for (const item of (data ?? []) as { id: string; image_urls_thumb: string[] | null }[]) {
          const url = item.image_urls_thumb?.[0];
          if (url) found.set(item.id, url);
        }
        setImages(found);
        if (swrKey) writeSwr<BestSellersCopy>(swrKey, { rows: best, images: [...found] });
      } else setError(answer.kind === 'error' ? answer.message : 'The Batch 42 database step has not been run.');
    });
    return () => {
      alive = false;
    };
  }, [range, swrKey]);

  const all = { r: 'products', rp: 'custom', rf: range.from, rt: range.to };

  return (
    <div className="adm-ocard hd-card n66-card" data-testid="home-best-sellers">
      <div className="hd-card__head n66-h">
        <i className="n66-mk n66-gry" aria-hidden="true" />
        <h2 className="hd-card__title">Best sellers{title}</h2>
        <ActionLink className="n66-lk n66-h__end" to={sectionPath('reports', all)} onOpen={() => onOpen('reports', all)}>
          View all
        </ActionLink>
      </div>
      {error ? (
        <p className="inv-error" role="alert">
          {error}
        </p>
      ) : rows === null ? (
        <div className="hd-list-loading" role="status" aria-label="Loading">
          {[0, 1, 2, 3, 4].map((i) => (
            <span key={i} />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <p className="hd-empty">No sales in these dates yet.</p>
      ) : (
        <div className="hd-rows">
          {rows.map((row) => {
            const to = adminPath.editProduct(row.productId);
            return (
              <ActionLink key={row.key} className="hd-best" to={to} onOpen={() => navigate(to)} data-testid="home-best-row">
                <span className="hd-best__thumb" aria-hidden="true">
                  {images.get(row.productId) ? (
                    <img loading="lazy" src={images.get(row.productId)} alt="" className="hd-best__img" />
                  ) : (
                    <AdminIcon name="products" />
                  )}
                </span>
                <span className="hd-best__text">
                  <span className="hd-best__name">{row.label}</span>
                  <span className="hd-best__meta">
                    {moneyText(row.sales)}
                    {row.left !== null ? ` · ${row.left} in stock` : ''}
                  </span>
                </span>
                <span className="hd-best__sold">{row.sold} sold</span>
              </ActionLink>
            );
          })}
        </div>
      )}
    </div>
  );
}
