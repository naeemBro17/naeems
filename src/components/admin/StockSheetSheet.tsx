import { useEffect, useMemo, useState } from 'react';
import { BottomSheet } from '../shared/BottomSheet';
import { useProducts } from '../../contexts/ProductContext';
import { useToast } from '../../hooks/useToast';
import { fetchStockUnits } from '../../lib/inventory/api';
import { buildStockSheetGroups, type StockSheetLabels, type StockSheetMode } from '../../lib/inventory/stockSheet';
import { downloadInvoice, printInvoice } from '../../lib/invoice/invoiceOutput';
import type { LoadState } from '../../lib/payouts';
import type { StockUnit } from '../../lib/inventory/types';
import { SkeletonRows } from './ui/AdminUi';

interface StockSheetSheetProps {
  isOpen: boolean;
  onClose: () => void;
}

const MODES: readonly { id: StockSheetMode; label: string }[] = [
  { id: 'az', label: 'A to Z' },
  { id: 'category', label: 'Category' },
  { id: 'brand', label: 'Brand' },
];

type Making = 'print' | 'download' | null;

/**
 * Fix 157: the Stock sheet. Reads the stock once when it opens and makes a
 * plain printable PDF (name, stock number, empty COUNTED box). It changes
 * nothing; the PDF code loads only when a button is tapped.
 */
export function StockSheetSheet({ isOpen, onClose }: StockSheetSheetProps) {
  const { products } = useProducts();
  const { showToast } = useToast();
  const [units, setUnits] = useState<LoadState<StockUnit[]> | null>(null);
  const [mode, setMode] = useState<StockSheetMode>('az');
  const [includeZero, setIncludeZero] = useState(false);
  const [making, setMaking] = useState<Making>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!isOpen) return;
    let alive = true;
    setUnits(null);
    void fetchStockUnits().then((result) => {
      if (alive) setUnits(result);
    });
    return () => {
      alive = false;
    };
  }, [isOpen, attempt]);

  const labels = useMemo<StockSheetLabels>(() => {
    const category = new Map<string, string>();
    const brand = new Map<string, string>();
    for (const p of products) {
      if (p.category?.name) category.set(p.id, p.category.name);
      if (p.brand) brand.set(p.id, p.brand);
    }
    return { category, brand };
  }, [products]);

  const groups = useMemo(
    () => (units?.kind === 'ready' ? buildStockSheetGroups(units.data, includeZero, mode, labels) : []),
    [units, includeZero, mode, labels]
  );
  const itemCount = groups.reduce((n, g) => n + g.rows.length, 0);
  const inStock = groups.reduce((n, g) => n + g.rows.reduce((m, r) => m + (r.qty ?? 0), 0), 0);
  const nothing = itemCount === 0;

  const make = async (kind: 'print' | 'download') => {
    setMaking(kind);
    try {
      const { makeStockSheetFile } = await import('../../lib/inventory/makeStockSheet');
      const file = await makeStockSheetFile(groups);
      if (kind === 'print') await printInvoice(file);
      else downloadInvoice(file);
    } catch {
      showToast('Could not make the PDF. Please try again.', 'error');
    } finally {
      setMaking(null);
    }
  };

  return (
    <BottomSheet isOpen={isOpen} onClose={onClose} title="Stock sheet">
      <div className="adm-stocksheet" data-testid="stock-sheet">
        {units === null ? (
          <SkeletonRows rows={3} thumb={false} />
        ) : units.kind !== 'ready' ? (
          <div className="adm-stocksheet__error">
            <p className="form-error" role="alert">
              Could not load the stock.
            </p>
            <button type="button" className="adm-btn" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          </div>
        ) : (
          <>
            <p className="adm-stocksheet__totals" data-testid="stock-sheet-totals">
              {nothing ? 'Nothing is in stock right now.' : `${itemCount} item${itemCount === 1 ? '' : 's'} · ${inStock} in stock`}
            </p>

            <div className="adm-segment" role="radiogroup" aria-label="Order of the list">
              {MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  aria-checked={mode === m.id}
                  className={`adm-segment__item${mode === m.id ? ' adm-segment__item--on' : ''}`}
                  onClick={() => setMode(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <div className="adm-stocksheet__switch">
              <span id="stock-sheet-zero">Also list items with 0 in stock</span>
              <button
                type="button"
                role="switch"
                aria-checked={includeZero}
                aria-labelledby="stock-sheet-zero"
                className={`adm-switch${includeZero ? ' adm-switch--on' : ''}`}
                onClick={() => setIncludeZero((v) => !v)}
              >
                <span className="adm-switch__thumb" aria-hidden="true" />
              </button>
            </div>

            <div className="adm-stocksheet__actions">
              <button
                type="button"
                className="adm-btn adm-btn--lg"
                disabled={nothing || making !== null}
                onClick={() => void make('download')}
                data-testid="stock-sheet-download"
              >
                {making === 'download' ? <span className="spinner" aria-hidden="true" /> : 'Download PDF'}
              </button>
              <button
                type="button"
                className="adm-btn adm-btn--primary adm-btn--lg"
                disabled={nothing || making !== null}
                onClick={() => void make('print')}
                data-testid="stock-sheet-print"
              >
                {making === 'print' ? <span className="spinner" aria-hidden="true" /> : 'Print'}
              </button>
            </div>
          </>
        )}
      </div>
    </BottomSheet>
  );
}
