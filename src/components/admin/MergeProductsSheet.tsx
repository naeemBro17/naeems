import { useEffect, useMemo, useState } from 'react';
import { useProducts } from '../../contexts/ProductContext';
import { formatTaka } from '../../lib/format';
import { cardImage } from '../../lib/productImages';
import {
  NO_OPTION,
  duplicateNameKey,
  fetchMergePreview,
  findDuplicateGroups,
  guessOptionMap,
  looksLikeCopy,
  mergePreviewLine,
  mergeProducts,
  mergeSummaryLines,
  optionMapFor,
  type MergeCounts,
  type MergeResult,
} from '../../lib/productMerge';
import { BottomSheet } from '../shared/BottomSheet';
import { ConfirmDialog } from '../shared/ConfirmDialog';
import type { ProductListItem, ProductVariant } from '../../types';
import '../../styles/fix72-8-admin.css';

/** How many search results the target picker lists. */
const PICK_LIMIT = 30;

function optionLabel(v: Pick<ProductVariant, 'region' | 'size'>): string {
  return [v.region, v.size].filter((s) => s && s.trim() !== '').join(' · ') || 'Option';
}

function ProductLine({ product, note }: { product: ProductListItem; note?: string }) {
  const image = cardImage(product);
  return (
    <span className="adm-merge__prod">
      <span className="adm-merge__img">{image ? <img loading="lazy" src={image} alt="" decoding="async" /> : null}</span>
      <span className="adm-merge__txt">
        <b>{product.name}</b>
        <small>
          {formatTaka(Number(product.retail_price))}
          {product.is_active ? '' : ' · hidden'}
          {note ? ` · ${note}` : ''}
        </small>
      </span>
    </span>
  );
}

/**
 * Fix 72.8: Product ⋮ → "Merge into another product…" (Super Admin only).
 * Pick the product to keep, match the options, read what moves, confirm.
 * The database moves every order line, old sale, lot, wishlist save and
 * the rest to the kept product, adds the stock and deletes this one.
 * Fix 93: then it says what moved (photos and filled "sold without stock"
 * lines too) until Done.
 */
export function MergeProductsSheet({
  source,
  initialTarget,
  onClose,
  onMerged,
}: {
  source: ProductListItem | null;
  initialTarget: ProductListItem | null;
  onClose: () => void;
  onMerged: () => void;
}) {
  const { products, adminVariantsFor, refetch } = useProducts();
  const [target, setTarget] = useState<ProductListItem | null>(initialTarget);
  const [query, setQuery] = useState('');
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [counts, setCounts] = useState<MergeCounts | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [done, setDone] = useState<{ result: MergeResult; targetName: string } | null>(null);

  // A new sheet (another product, or from Possible duplicates).
  useEffect(() => {
    setTarget(initialTarget);
    setQuery('');
    setMergeError(null);
    setDone(null);
  }, [source, initialTarget]);

  const sourceOptions = useMemo(() => (source ? adminVariantsFor(source.id) : []), [source, adminVariantsFor]);
  const targetOptions = useMemo(() => (target ? adminVariantsFor(target.id) : []), [target, adminVariantsFor]);

  useEffect(() => {
    setPicks(guessOptionMap(sourceOptions, targetOptions));
  }, [sourceOptions, targetOptions]);

  useEffect(() => {
    setCounts(null);
    setPreviewError(null);
    if (!source || !target) return undefined;
    let active = true;
    void fetchMergePreview(source.id, target.id).then((res) => {
      if (!active) return;
      setCounts(res.counts);
      setPreviewError(res.error);
    });
    return () => {
      active = false;
    };
  }, [source, target]);

  const results = useMemo(() => {
    if (!source) return [];
    const k = duplicateNameKey(query);
    const sameName = duplicateNameKey(source.name);
    return products
      .filter((p) => p.id !== source.id)
      .filter((p) => (k === '' ? duplicateNameKey(p.name) === sameName : duplicateNameKey(`${p.name} ${p.sku}`).includes(k)))
      .slice(0, PICK_LIMIT);
  }, [products, source, query]);

  const optionMap = target ? optionMapFor(sourceOptions, targetOptions, picks) : null;
  const needsOptions = sourceOptions.length > 0 || targetOptions.length > 0;
  const canMerge = source !== null && target !== null && optionMap !== null && counts !== null;

  const runMerge = async () => {
    if (!source || !target || !optionMap) return;
    setMergeError(null);
    const { result, error } = await mergeProducts(source.id, target.id, optionMap);
    setConfirmOpen(false);
    if (error || !result) {
      setMergeError(error ?? 'Could not merge the products.');
      return;
    }
    await refetch();
    // The summary says it (a toast would cover its last line).
    setDone({ result, targetName: target.name });
  };

  return (
    <BottomSheet isOpen={source !== null} onClose={done ? onMerged : onClose} title="Merge into another product" keyboardAware>
      {source && done && (
        <div className="adm-merge" data-testid="merge-summary">
          <p className="adm-merge__label">Merged into</p>
          <p className="adm-merge__done-name">{done.targetName}</p>
          <ul className="adm-merge__summary">
            {mergeSummaryLines(done.result).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <button type="button" className="adm-btn adm-btn--lg adm-merge__go" onClick={onMerged} data-testid="merge-done">
            Done
          </button>
        </div>
      )}
      {source && !done && (
        <div className="adm-merge" data-testid="merge-sheet">
          <p className="adm-merge__label">This product is deleted</p>
          <div className="adm-merge__card">
            <ProductLine product={source} note={looksLikeCopy(source) ? 'looks like the copy' : undefined} />
          </div>

          <p className="adm-merge__label">Everything moves to</p>
          {target ? (
            <div className="adm-merge__card adm-merge__card--row" data-testid="merge-target">
              <ProductLine product={target} />
              <button type="button" className="adm-btn adm-btn--ghost adm-btn--sm" onClick={() => setTarget(null)}>
                Change
              </button>
            </div>
          ) : (
            <div className="adm-merge__pick">
              <input
                type="search"
                className="form-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search name or SKU"
                aria-label="Search the product to keep"
                data-testid="merge-search"
              />
              {query === '' && <p className="adm-merge__hint">Products with the same name. Type to find another.</p>}
              <ul className="adm-merge__list" data-testid="merge-results">
                {results.map((p) => (
                  <li key={p.id}>
                    <button type="button" className="adm-merge__choice" onClick={() => setTarget(p)}>
                      <ProductLine product={p} />
                    </button>
                  </li>
                ))}
                {results.length === 0 && <li className="adm-merge__hint">No product found.</li>}
              </ul>
            </div>
          )}

          {target && needsOptions && (
            <div className="adm-merge__opts" data-testid="merge-options">
              <p className="adm-merge__label">Options</p>
              {sourceOptions.length > 0 && targetOptions.length === 0 && (
                <p className="adm-merge__hint">{target.name} has no options: every option of this product goes into it.</p>
              )}
              {(sourceOptions.length > 0 ? sourceOptions : [{ id: NO_OPTION, region: '', size: source.name }])
                .filter(() => targetOptions.length > 0)
                .map((s) => (
                  <label key={s.id} className="adm-merge__opt" data-testid="merge-option-row">
                    <span>{s.id === NO_OPTION ? 'This product' : optionLabel(s)}</span>
                    <select
                      className="form-input"
                      value={picks[s.id] ?? ''}
                      onChange={(e) => setPicks((prev) => ({ ...prev, [s.id]: e.target.value }))}
                      aria-label={`Option of ${target.name} for ${s.id === NO_OPTION ? source.name : optionLabel(s)}`}
                    >
                      <option value="">Pick an option</option>
                      {targetOptions.map((t) => (
                        <option key={t.id} value={t.id}>
                          {optionLabel(t)}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
            </div>
          )}

          {target && (
            <p className="adm-merge__preview" data-testid="merge-preview" role="status">
              {counts ? mergePreviewLine(counts, source.name, target.name) : previewError ?? 'Counting…'}
            </p>
          )}
          {mergeError && (
            <p className="form-error" role="alert" data-testid="merge-error">
              {mergeError}
            </p>
          )}

          <button
            type="button"
            className="adm-btn adm-btn--lg adm-merge__go"
            disabled={!canMerge}
            onClick={() => setConfirmOpen(true)}
            data-testid="merge-go"
          >
            Merge
          </button>
          <p className="adm-merge__hint">
            Order lines keep their names and prices. Totals, payments, profit and Steadfast are not changed.
          </p>
        </div>
      )}
      <ConfirmDialog
        isOpen={confirmOpen}
        title="Merge products?"
        message={source && target ? `Merge '${source.name}' into '${target.name}'? '${source.name}' will be deleted. This cannot be undone.` : ''}
        confirmLabel="Merge"
        danger
        onConfirm={runMerge}
        onClose={() => setConfirmOpen(false)}
      />
    </BottomSheet>
  );
}

/**
 * Fix 72.8: Products ⋮ → "Possible duplicates": products with the same
 * name (case, spaces and punctuation ignored). Merge opens the sheet above
 * with the copy (no photo or ৳0) as the one deleted.
 */
export function DuplicatesSheet({
  isOpen,
  onClose,
  onMerge,
}: {
  isOpen: boolean;
  onClose: () => void;
  onMerge: (source: ProductListItem, target: ProductListItem) => void;
}) {
  const { products } = useProducts();
  const groups = useMemo(() => findDuplicateGroups(products), [products]);
  return (
    <BottomSheet isOpen={isOpen} onClose={onClose} title="Possible duplicates">
      <div className="adm-merge" data-testid="duplicates-sheet">
        <p className="adm-merge__hint">
          {groups.length === 0
            ? 'No two products share a name.'
            : `${groups.length} ${groups.length === 1 ? 'name is' : 'names are'} used by more than one product. The first of each is kept.`}
        </p>
        {groups.map((g) => (
          <div key={g.key} className="adm-merge__group" data-testid="duplicate-group">
            <div className="adm-merge__card">
              <ProductLine product={g.target} note="kept" />
            </div>
            {g.sources.map((s) => (
              <div key={s.id} className="adm-merge__card adm-merge__card--row">
                <ProductLine product={s} />
                <button type="button" className="adm-btn adm-btn--ghost adm-btn--sm" onClick={() => onMerge(s, g.target)}>
                  Merge
                </button>
              </div>
            ))}
          </div>
        ))}
      </div>
    </BottomSheet>
  );
}
