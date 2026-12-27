import { useEffect, useMemo, useState } from 'react';
import type { InvoiceLine } from '../../../lib/inventory/lotPdf/invoice';
import { suggestUnits, unitLabel, type RememberedMatch, type Suggestion } from '../../../lib/inventory/lotPdf/matching';
import type { StockUnit } from '../../../lib/inventory/types';
import { moneyText } from '../../../lib/money/format';
import { BottomSheet } from '../../shared/BottomSheet';
import { AdminIcon } from '../ui/AdminIcon';
import '../../../styles/fix153-lotpdf.css';

/**
 * Fix 153: "Match the products". One card per invoice line: up to 5
 * suggested shop products, a search over every product, or "Skip this
 * line". Nothing is picked from a fresh guess; only a line matched before
 * (remembered) starts picked. Cancel, a tap outside or Back close the sheet
 * and change nothing.
 */

export interface LineChoice {
  line: InvoiceLine;
  unit: StockUnit | null;
}

interface Props {
  isOpen: boolean;
  lines: readonly InvoiceLine[];
  units: readonly StockUnit[];
  remembered: ReadonlyMap<string, RememberedMatch>;
  /** Shown when the matches can't be remembered (migration-093 not run). */
  rememberNote: string | null;
  /** The lot form's own product search. */
  search: (query: string) => StockUnit[];
  onCancel: () => void;
  onAdd: (choices: LineChoice[]) => void;
}

const unitId = (u: Pick<StockUnit, 'product_id' | 'variant_id'>) => `${u.product_id}:${u.variant_id ?? ''}`;

export function LotPdfMatchSheet({ isOpen, lines, units, remembered, rememberNote, search, onCancel, onAdd }: Props) {
  const suggestions: Suggestion[][] = useMemo(() => lines.map((l) => suggestUnits(l.name, units, remembered)), [lines, units, remembered]);
  const [picked, setPicked] = useState<(StockUnit | null)[]>([]);
  const [skipped, setSkipped] = useState<boolean[]>([]);
  const [queries, setQueries] = useState<string[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    setPicked(suggestions.map((list) => (list[0]?.remembered ? list[0].unit : null)));
    setSkipped(lines.map(() => false));
    setQueries(lines.map(() => ''));
  }, [isOpen, suggestions, lines]);

  const chosen = lines.filter((_, i) => picked[i] && !skipped[i]).length;
  const pick = (i: number, unit: StockUnit) => {
    setPicked((list) => list.map((u, k) => (k === i ? unit : u)));
    setSkipped((list) => list.map((s, k) => (k === i ? false : s)));
    setQueries((list) => list.map((q, k) => (k === i ? '' : q)));
  };

  return (
    <BottomSheet isOpen={isOpen} onClose={onCancel} title="Match the products" panelClassName="lpm-sheet" keyboardAware>
      <div className="lpm" data-testid="lpm-sheet" data-own-save="">
        <p className="lpm__muted">Tap the shop product each invoice line is. Lines you skip or leave open are not added.</p>
        {rememberNote && (
          <p className="lpm__muted" data-testid="lpm-remember-note">
            {rememberNote}
          </p>
        )}
        <ol className="lpm__lines">
          {lines.map((line, i) => {
            const mine = picked[i] ?? null;
            const list = suggestions[i] ?? [];
            const inList = mine ? list.some((s) => unitId(s.unit) === unitId(mine)) : true;
            const chips: Suggestion[] = mine && !inList ? [...list, { unit: mine, score: 0, remembered: false }] : list;
            const q = queries[i] ?? '';
            const found = q.trim() === '' ? [] : search(q).slice(0, 8);
            return (
              <li key={i} className={`lpm-line${skipped[i] ? ' lpm-line--skipped' : ''}`} data-testid="lpm-line">
                <p className="lpm-line__name">{line.name}</p>
                <p className="lpm-line__meta">
                  {line.qty} x {moneyText(line.unitPrice)}
                </p>
                {chips.length === 0 && <p className="lpm__muted">No close product found. Search below.</p>}
                <div className="lpm-chips" role="radiogroup" aria-label={`Shop product for ${line.name}`}>
                  {chips.map((s) => {
                    const on = !!mine && unitId(mine) === unitId(s.unit) && !skipped[i];
                    return (
                      <button
                        key={unitId(s.unit)}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        className={`lpm-chip${on ? ' lpm-chip--on' : ''}`}
                        onClick={() => pick(i, s.unit)}
                        data-testid="lpm-chip"
                      >
                        <span className="lpm-chip__mark" aria-hidden="true">
                          {on && <AdminIcon name="check" className="adm-icon--sm" />}
                        </span>
                        <span className="lpm-chip__text">{unitLabel(s.unit)}</span>
                        {s.remembered && <span className="lpm-chip__tag">Remembered</span>}
                      </button>
                    );
                  })}
                </div>
                <div className="lpm-search">
                  <input
                    type="search"
                    className="form-input lpm-search__input"
                    placeholder="Search all products"
                    value={q}
                    onChange={(e) => {
                      const value = e.target.value;
                      setQueries((all) => all.map((x, k) => (k === i ? value : x)));
                    }}
                    aria-label={`Search all products for ${line.name}`}
                    autoComplete="off"
                    data-testid="lpm-search"
                  />
                  {found.length > 0 && (
                    <ul className="lpm-results">
                      {found.map((u) => (
                        <li key={unitId(u)}>
                          <button type="button" className="lpm-result" onClick={() => pick(i, u)} data-testid="lpm-result">
                            {unitLabel(u)}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <label className="lpm-skip">
                  <input
                    type="checkbox"
                    checked={skipped[i] ?? false}
                    onChange={(e) => {
                      const value = e.target.checked;
                      setSkipped((all) => all.map((x, k) => (k === i ? value : x)));
                    }}
                    data-testid="lpm-skip"
                  />
                  Skip this line
                </label>
              </li>
            );
          })}
        </ol>
        <div className="lpm__actions">
          <button type="button" className="adm-btn" onClick={onCancel} data-testid="lpm-cancel">
            Cancel
          </button>
          <button
            type="button"
            className="adm-btn lpm__add"
            disabled={chosen === 0}
            onClick={() => onAdd(lines.map((line, i) => ({ line, unit: skipped[i] ? null : picked[i] ?? null })))}
            data-testid="lpm-add"
          >
            Add {chosen} product{chosen === 1 ? '' : 's'} to the lot
          </button>
        </div>
      </div>
    </BottomSheet>
  );
}
