import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { adminPath } from '../../../lib/adminPages';
import { sectionPath, type AdminSection } from '../../../lib/adminNav';
import { moneyText } from '../../../lib/money/format';
import { fetchProductsReport } from '../../../lib/reports/api';
import type { DateRange } from '../../../lib/reports/periods';
import { bestSellers, type BestSeller } from '../../../lib/homeDash';
import { ActionLink } from '../../shared/ActionLink';
import { AdminIcon } from '../ui/AdminIcon';

interface Props {
  range: DateRange;
  /** "this month", "this week", "in November", … */
  title: string;
  onOpen: (section: AdminSection, params?: Record<string, string>) => void;
}

/**
 * Batch 75 Part 1: the five best sellers of the dashboard's dates, from
 * report_products (the Reports → Products numbers). Website sales only.
 */
export function BestSellers({ range, title, onOpen }: Props) {
  const navigate = useNavigate();
  const [rows, setRows] = useState<BestSeller[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setRows(null);
    setError(null);
    void fetchProductsReport(range).then((answer) => {
      if (!alive) return;
      if (answer.kind === 'ready') setRows(bestSellers(answer.data.sold, answer.data.units));
      else setError(answer.kind === 'error' ? answer.message : 'The Batch 42 database step has not been run.');
    });
    return () => {
      alive = false;
    };
  }, [range]);

  const all = { r: 'products', rp: 'custom', rf: range.from, rt: range.to };

  return (
    <div className="adm-ocard hd-card" data-testid="home-best-sellers">
      <div className="hd-card__head">
        <h2 className="hd-card__title">Best sellers {title}</h2>
        <ActionLink className="adm-btn adm-btn--ghost adm-btn--sm" to={sectionPath('reports', all)} onOpen={() => onOpen('reports', all)}>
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
                  <AdminIcon name="products" />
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
