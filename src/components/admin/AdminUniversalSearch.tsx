import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { ActionLink } from '../shared/ActionLink';
import { AdminSearch } from './ui/AdminUi';
import { adminPath } from '../../lib/adminPages';
import { formatTakaBd } from '../../lib/adminNav';
import { ORDER_STATUS_LABELS } from '../../lib/orderStatus';
import type { OrderStatus } from '../../types';
import { EMPTY_SEARCH, lotPath, searchEverything, searchResultCount, type SearchResults } from '../../lib/universalSearch';
import { shortDhakaDate, stockLabel } from '../../lib/searchFormat';

const DEBOUNCE_MS = 300;

/**
 * Fix 74.6: Admin Home's "find anything" box. Products, customers, orders
 * and lots in one search; picking a row opens that page. Links are real
 * links, so Ctrl-click / long-press can open them in a new tab.
 */
export function AdminUniversalSearch() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const isPhone = useMediaQuery('(max-width: 767px)');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResults>(EMPTY_SEARCH);
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const requestId = useRef(0);

  const mayUse = can('view_orders') || can('view_customers') || can('edit_products') || can('view_profit_costs');

  useEffect(() => {
    if (!mayUse) return;
    const q = query.trim();
    const id = ++requestId.current;
    if (q.length < 2) {
      setResults(EMPTY_SEARCH);
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    const timer = window.setTimeout(() => {
      void searchEverything(q).then((next) => {
        if (requestId.current !== id) return;
        setResults(next);
        setIsLoading(false);
      });
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, mayUse]);

  useEffect(() => {
    const onOutside = (e: MouseEvent | TouchEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setIsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('touchstart', onOutside, { passive: true });
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('touchstart', onOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const go = useCallback(
    (path: string) => {
      setIsOpen(false);
      setQuery('');
      navigate(path);
    },
    [navigate]
  );

  if (!mayUse) return null;

  const q = query.trim();
  const count = searchResultCount(results);
  const showPanel = isOpen && q.length >= 2;

  return (
    <div
      className="adm-usearch"
      ref={boxRef}
      data-testid="universal-search"
      onClick={() => {
        if (q.length >= 2) setIsOpen(true);
      }}
    >
      <AdminSearch
        value={query}
        onChange={(v) => {
          setQuery(v);
          setIsOpen(true);
        }}
        placeholder={isPhone ? 'Search anything' : 'Search products, customers, orders, lots'}
        label="Search everything"
        trailing={isLoading ? <span className="spinner adm-usearch__spin" aria-hidden="true" /> : undefined}
      />

      {showPanel && (
        <div className="adm-usearch__panel" data-testid="universal-search-panel">
          {!isLoading && count === 0 && <p className="adm-usearch__empty">Nothing found for "{q}"</p>}

          {results.products.length > 0 && (
            <div className="adm-usearch__group" data-testid="usearch-products">
              <p className="adm-usearch__label">Products</p>
              {results.products.map((p) => {
                const to = adminPath.editProduct(p.id);
                const stock = stockLabel(p.stockQuantity);
                return (
                  <ActionLink key={p.id} to={to} onOpen={() => go(to)} className="adm-usearch__row">
                    <span className="adm-usearch__thumb">
                      {p.imageUrl ? <img loading="lazy" src={p.imageUrl} alt="" width={36} height={36} /> : null}
                    </span>
                    <span className="adm-usearch__main">
                      <span className="adm-usearch__title">{p.name}</span>
                      <span className="adm-usearch__sub">
                        {formatTakaBd(p.retailPrice)}
                        {p.optionCount > 0 ? ` · ${p.optionCount} option${p.optionCount === 1 ? '' : 's'}` : ''}
                      </span>
                    </span>
                    {stock && (
                      <span className={`adm-usearch__pill${p.stockQuantity !== null && p.stockQuantity <= 0 ? ' adm-usearch__pill--out' : ''}`}>
                        {stock}
                      </span>
                    )}
                  </ActionLink>
                );
              })}
            </div>
          )}

          {results.customers.length > 0 && (
            <div className="adm-usearch__group" data-testid="usearch-customers">
              <p className="adm-usearch__label">Customers</p>
              {results.customers.map((c) => {
                const to = adminPath.customer(c.key);
                const name = c.fullName || c.phone || 'No name';
                return (
                  <ActionLink key={c.key} to={to} onOpen={() => go(to)} className="adm-usearch__row">
                    <span className="adm-usearch__thumb adm-usearch__thumb--text">{name.slice(0, 1).toUpperCase()}</span>
                    <span className="adm-usearch__main">
                      <span className="adm-usearch__title">{name}</span>
                      <span className="adm-usearch__sub">
                        {c.phone}
                        {c.orderCount > 0 ? ` · ${c.orderCount} order${c.orderCount === 1 ? '' : 's'}` : ''}
                      </span>
                    </span>
                    {c.totalDue !== null && c.totalDue > 0 && (
                      <span className="adm-usearch__pill adm-usearch__pill--due">Owes {formatTakaBd(c.totalDue)}</span>
                    )}
                  </ActionLink>
                );
              })}
            </div>
          )}

          {results.orders.length > 0 && (
            <div className="adm-usearch__group" data-testid="usearch-orders">
              <p className="adm-usearch__label">Orders</p>
              {results.orders.map((o) => {
                const to = adminPath.order(o.orderNumber);
                return (
                  <ActionLink key={o.id} to={to} onOpen={() => go(to)} className="adm-usearch__row">
                    <span className="adm-usearch__thumb adm-usearch__thumb--icon" aria-hidden="true">
                      #
                    </span>
                    <span className="adm-usearch__main">
                      <span className="adm-usearch__title">
                        {o.orderNumber} · {o.customerName}
                      </span>
                      <span className="adm-usearch__sub">
                        {ORDER_STATUS_LABELS[o.status as OrderStatus] ?? o.status} · {shortDhakaDate(o.createdAt)}
                      </span>
                    </span>
                    <span className="adm-usearch__amount">{formatTakaBd(o.total)}</span>
                  </ActionLink>
                );
              })}
            </div>
          )}

          {results.lots.length > 0 && (
            <div className="adm-usearch__group" data-testid="usearch-lots">
              <p className="adm-usearch__label">Lots</p>
              {results.lots.map((l) => {
                const to = lotPath(l.id);
                return (
                  <ActionLink key={l.id} to={to} onOpen={() => go(to)} className="adm-usearch__row">
                    <span className="adm-usearch__thumb adm-usearch__thumb--icon" aria-hidden="true">
                      L
                    </span>
                    <span className="adm-usearch__main">
                      <span className="adm-usearch__title">
                        Lot {l.code}
                        {l.supplier ? ` · ${l.supplier}` : ''}
                      </span>
                      <span className="adm-usearch__sub">
                        Bought {shortDhakaDate(l.lotDate, true)} · {l.unitsTotal} units
                        {l.unitsSold > 0 ? ` · ${l.unitsSold} sold from this lot` : ''}
                      </span>
                    </span>
                  </ActionLink>
                );
              })}
            </div>
          )}

          {!isLoading && count > 0 && (
            <p className="adm-usearch__foot">
              {count} result{count === 1 ? '' : 's'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
