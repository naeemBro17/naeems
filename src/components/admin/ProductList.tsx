import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useUrlParam } from '../../hooks/useUrlParams';
import { useRememberPageScroll } from '../../hooks/useRememberPlace';
import { supabase, STORAGE_BUCKET, storagePathFromUrl } from '../../lib/supabase';
import { useProducts } from '../../contexts/ProductContext';
import { useToast } from '../../hooks/useToast';
import { smartSearch } from '../../lib/smartSearch';
import { productImages, cardImage, productNeedsCardCopies } from '../../lib/productImages';
import { findShortCacheFiles, findSmallImagesWork, refreshStoredFiles, runSmallImages, workCount } from '../../lib/smallImages';
import { adminPath, isNewTabClick, openInNewTab } from '../../lib/adminPages';
import { CombineProductsSheet } from './CombineProductsSheet';
import { DuplicatesSheet, MergeProductsSheet } from './MergeProductsSheet';
import { mergeIsReady } from '../../lib/productMerge';
import { RestockSheet } from './RestockSheet';
import { OwedStock, useOwedStock } from './OwedStock';
import { productOwedLabel } from '../../lib/inventory/netStock';
import { StockSheetSheet } from './StockSheetSheet';
import { ConfirmDialog } from '../shared/ConfirmDialog';
import { BottomSheet } from '../shared/BottomSheet';
import { hasStock } from '../../lib/stockStatus';
import { VARIANTS_VIEW } from '../../lib/variants';
import { useAuth } from '../../contexts/AuthContext';
import { fetchProductEditInfo, type ProductEditInfo } from '../../lib/staff';
import { isLowStockCount, isLowStockProduct, parseLowStockThreshold, timeAgo } from '../../lib/adminData';
import { formatTakaBd } from '../../lib/adminNav';
import {
  AdminPageHeader,
  ADMIN_SEARCH_DELAY_MS,
  AdminSearch,
  BulkBar,
  ChipRow,
  EmptyState,
  KebabMenu,
  SkeletonRows,
  StockDot,
  type MenuItem,
} from './ui/AdminUi';
import { AdminIcon } from './ui/AdminIcon';
import type { ProductListItem } from '../../types';

type StatusFilter = 'all' | 'active' | 'inactive';
const STATUS_FILTERS: readonly StatusFilter[] = ['all', 'active', 'inactive'];
type StockFilter = 'all' | 'in' | 'low' | 'out';
const STOCK_FILTERS: readonly StockFilter[] = ['all', 'in', 'low', 'out'];

/** Stock line: "45 pcs" / "In stock" (green), "2 left" / "Out of stock"
 *  (red) — red at or below the low-stock threshold. Availability comes from
 *  isOutOfStock(), so a product with 0 pieces can never read "In stock". */
function stockLabel(product: ProductListItem, threshold: number): { tone: 'ok' | 'low'; text: string } {
  if (!hasStock(product)) return { tone: 'low', text: 'Out of stock' };
  if (product.stock_quantity === null || product.stock_quantity === undefined) return { tone: 'ok', text: 'In stock' };
  if (isLowStockCount(product, threshold)) return { tone: 'low', text: `${product.stock_quantity} left` };
  return { tone: 'ok', text: `${product.stock_quantity} pcs` };
}

/**
 * Admin → Products (Batch 25 Part 3, mockup screens 1 and 4). Phone: rows
 * with photo, full name, price, stock, Live switch and ⋮. Computer: the same
 * rows as a table. Tapping a row opens the product editor; Edit, Feature on
 * home, View on site and Delete live in the ⋮ menu.
 */
/** Batch 50: a product with price 0 can't be shown in the shop. */
function noPriceMessage(error: { message?: string }): string | null {
  return error.message?.includes('Set a price') ? 'Set a price before showing this product.' : null;
}

export function ProductList() {
  const { products, categories, settings, isLoading, refetch, patchProductLocal, adminVariantsFor } = useProducts();
  // Fix 96 Part D: the list's scroll is remembered (filters live in the URL).
  useRememberPageScroll('products.list');
  const { showToast } = useToast();
  const navigate = useNavigate();
  // Batch 24: deleting a product stays with the Super Admin; moderators
  // with "Edit products and stock" can add and edit only.
  const { isAdmin, can } = useAuth();
  // Fix 157: the Stock sheet reads inventory_stock_units, which needs this permission.
  const canStockSheet = can('view_profit_costs');
  const [editInfo, setEditInfo] = useState<Map<string, ProductEditInfo>>(() => new Map());
  const threshold = parseLowStockThreshold(settings.low_stock_threshold);
  // Fix 160: units sold without stock (read once; empty without permission).
  const { owed, inventoryOn } = useOwedStock();

  // "updated by <username> · <time>" — re-read whenever the product list
  // reloads (after any save).
  useEffect(() => {
    let active = true;
    void fetchProductEditInfo().then((info) => {
      if (active) setEditInfo(info);
    });
    return () => {
      active = false;
    };
  }, [products]);

  // Filters live in the URL so they survive leaving the admin panel and
  // coming Back (hooks/useUrlParams.ts).
  const [search, setSearch] = useUrlParam<string>('pq', '');
  const [categoryFilter, setCategoryFilter] = useUrlParam<string>('pcat', '');
  const [brandFilter, setBrandFilter] = useUrlParam<string>('pbrand', '');
  const [statusFilter, setStatusFilter] = useUrlParam<StatusFilter>('pstatus', 'all', STATUS_FILTERS);
  const [stockFilter, setStockFilter] = useUrlParam<StockFilter>('pstock', 'all', STOCK_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [deletingProduct, setDeletingProduct] = useState<ProductListItem | null>(null);
  const [restockProduct, setRestockProduct] = useState<ProductListItem | null>(null);
  // Fix 72.8: merge two products (Super Admin, once migration-066 is run).
  const [mergeReady, setMergeReady] = useState(false);
  const [merging, setMerging] = useState<{ source: ProductListItem; target: ProductListItem | null } | null>(null);
  const [duplicatesOpen, setDuplicatesOpen] = useState(false);
  const [stockSheetOpen, setStockSheetOpen] = useState(false);
  useEffect(() => {
    if (!isAdmin) {
      setMergeReady(false);
      return undefined;
    }
    let active = true;
    void mergeIsReady().then((ready) => {
      if (active) setMergeReady(ready);
    });
    return () => {
      active = false;
    };
  }, [isAdmin]);
  /** Phone: checkboxes appear only after "Select products". On a computer
   *  the checkbox column is always there. */
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [combineOpen, setCombineOpen] = useState(false);
  const [isBulkSaving, setIsBulkSaving] = useState(false);
  const [stockRuleOpen, setStockRuleOpen] = useState(false);
  // Batch 51: only once migration-052 has added products.keep_selling.
  const keepSellingReady = products.some((p) => p.keep_selling !== undefined);
  // Batch 31 Part 8 / Batch 40: "Make images light" — a 480 px card copy of
  // every product and variant photo, the Browse-circle copies, then the
  // one-year cache setting on every stored photo (lib/smallImages).
  const [isBackfillingThumbs, setIsBackfillingThumbs] = useState(false);
  const [thumbBackfillProgress, setThumbBackfillProgress] = useState<{
    step: 'copies' | 'cache';
    done: number;
    total: number;
  } | null>(null);

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds([]);
  };

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  // Selected products, kept in the order they were picked — the first one is
  // the combine sheet's default "shared content" source.
  const selectedProducts = selectedIds
    .map((id) => products.find((p) => p.id === id))
    .filter((p): p is ProductListItem => p !== undefined);

  const brands = useMemo(
    () =>
      Array.from(new Set(products.map((p) => (p.brand ?? '').trim()).filter((b) => b !== ''))).sort((a, b) =>
        a.localeCompare(b)
      ),
    [products]
  );

  const filtered = useMemo(() => {
    let result = products;
    if (categoryFilter !== '') {
      result = result.filter((p) => p.category_id === categoryFilter);
    }
    if (brandFilter !== '') {
      result = result.filter((p) => (p.brand ?? '').trim() === brandFilter);
    }
    if (statusFilter !== 'all') {
      result = result.filter((p) => p.is_active === (statusFilter === 'active'));
    }
    if (stockFilter === 'low') result = result.filter((p) => isLowStockProduct(p, threshold));
    if (stockFilter === 'out') result = result.filter((p) => !hasStock(p));
    if (stockFilter === 'in') result = result.filter((p) => hasStock(p));
    // Batch 70: every word must start a word of the name, brand or SKU
    // (any order), like Kaarbar; a typo falls back to close spellings.
    if (search.trim() !== '') {
      result = smartSearch(result, search, (p) => `${p.name} ${p.brand ?? ''} ${p.sku}`);
    }
    return result;
  }, [products, search, categoryFilter, brandFilter, statusFilter, stockFilter, threshold]);

  const lowCount = useMemo(() => products.filter((p) => isLowStockProduct(p, threshold)).length, [products, threshold]);
  const hiddenCount = useMemo(() => products.filter((p) => !p.is_active).length, [products]);

  // The phone's quick chips are shortcuts onto the same URL filters.
  const activeChip =
    stockFilter === 'low'
      ? 'low'
      : statusFilter === 'inactive'
        ? 'hidden'
        : categoryFilter !== ''
          ? `cat:${categoryFilter}`
          : 'all';
  const chips = [
    { id: 'all', label: 'All', count: products.length },
    { id: 'low', label: 'Low stock', count: lowCount },
    { id: 'hidden', label: 'Hidden', count: hiddenCount },
    ...categories.map((c) => ({ id: `cat:${c.id}`, label: c.name })),
  ];
  const selectChip = (id: string) => {
    setStockFilter(id === 'low' ? 'low' : 'all');
    setStatusFilter(id === 'hidden' ? 'inactive' : 'all');
    setCategoryFilter(id.startsWith('cat:') ? id.slice(4) : '');
  };

  // Products whose photos still have no 480 px card copy (Batch 40; a full
  // photo saved in the small slot counts as missing, Batch 31).
  const productsNeedingThumb = useMemo(() => products.filter(productNeedsCardCopies), [products]);

  const handleGenerateThumbnails = async () => {
    if (isBackfillingThumbs) return;
    setIsBackfillingThumbs(true);
    setThumbBackfillProgress({ step: 'copies', done: 0, total: 0 });
    const work = await findSmallImagesWork(products, categories);
    const copies =
      workCount(work) === 0
        ? { made: 0, failed: 0 }
        : await runSmallImages(
            work,
            (done, total) => setThumbBackfillProgress({ step: 'copies', done, total }),
            (productId, thumbs) => patchProductLocal(productId, { image_urls_thumb: thumbs })
          );
    if (work.categories.length > 0 || work.variants.length > 0) await refetch();
    setThumbBackfillProgress({ step: 'cache', done: 0, total: 0 });
    const shortCache = await findShortCacheFiles();
    const cache = await refreshStoredFiles(shortCache, (done, total) =>
      setThumbBackfillProgress({ step: 'cache', done, total })
    );
    setIsBackfillingThumbs(false);
    setThumbBackfillProgress(null);
    const failed = copies.failed + cache.failed;
    showToast(
      failed === 0
        ? `Done: ${copies.made} item${copies.made === 1 ? '' : 's'} got card photos, ${cache.done} photo${
            cache.done === 1 ? '' : 's'
          } now stay on phones`
        : `Done, but ${failed} could not be changed — tap Make images light again to retry those`,
      failed === 0 ? 'success' : 'error'
    );
  };

  const handleToggleActive = async (product: ProductListItem) => {
    const nextValue = !product.is_active;
    // Optimistic UI: flip immediately, revert if the update fails.
    patchProductLocal(product.id, { is_active: nextValue });
    const { error } = await supabase
      .from('products')
      .update({ is_active: nextValue, updated_at: new Date().toISOString() })
      .eq('id', product.id);
    if (error) {
      patchProductLocal(product.id, { is_active: product.is_active });
      showToast(noPriceMessage(error) ?? 'Could not update the product. Please try again.', 'error');
    }
  };

  const handleToggleFeatured = async (product: ProductListItem) => {
    const nextValue = !product.is_featured;
    // Optimistic UI: flip immediately, revert if the update fails.
    patchProductLocal(product.id, { is_featured: nextValue });
    const { error } = await supabase
      .from('products')
      .update({ is_featured: nextValue, updated_at: new Date().toISOString() })
      .eq('id', product.id);
    if (error) {
      patchProductLocal(product.id, { is_featured: product.is_featured });
      showToast('Could not update the product. Please try again.', 'error');
      return;
    }
    showToast(nextValue ? `${product.name} is featured on home` : `${product.name} removed from home`);
  };

  /** Bulk Live on/off for the selected products. */
  const handleBulkLive = async (isActive: boolean) => {
    const ids = [...selectedIds];
    setIsBulkSaving(true);
    const { error } = await supabase
      .from('products')
      .update({ is_active: isActive, updated_at: new Date().toISOString() })
      .in('id', ids);
    setIsBulkSaving(false);
    if (error) {
      showToast(noPriceMessage(error) ?? 'Could not update the products. Please try again.', 'error');
      return;
    }
    for (const id of ids) patchProductLocal(id, { is_active: isActive });
    showToast(`${ids.length} product${ids.length === 1 ? '' : 's'} ${isActive ? 'now live' : 'hidden'}`);
    exitSelectMode();
  };

  /** Batch 51: bulk "Keep selling when out of stock" on / off. */
  const handleBulkKeepSelling = async (keepSelling: boolean) => {
    const ids = [...selectedIds];
    setIsBulkSaving(true);
    const { error } = await supabase
      .from('products')
      .update({ keep_selling: keepSelling, updated_at: new Date().toISOString() })
      .in('id', ids);
    setIsBulkSaving(false);
    setStockRuleOpen(false);
    if (error) {
      showToast('Could not update the products. Please try again.', 'error');
      return;
    }
    for (const id of ids) patchProductLocal(id, { keep_selling: keepSelling });
    showToast(
      `${ids.length} product${ids.length === 1 ? '' : 's'} ${keepSelling ? 'keep selling when out of stock' : 'sell only from stock'}`
    );
    exitSelectMode();
  };

  const handleDelete = async () => {
    if (!deletingProduct) return;

    // If this product was created by "Combine into Variants", every
    // original it was built from needs to come back Active once it's gone
    // — the container itself for whichever product supplied its shared
    // content (combined_from_product_id), and each of its variant rows for
    // the rest (source_product_id). Both are null for an ordinary product,
    // so this is a no-op for the everyday delete path. Read before
    // deleting: the variant rows (and with them their source_product_id)
    // are cascade-deleted the instant the product row goes.
    const { data: variantRows } = await supabase
      .from(VARIANTS_VIEW)
      .select('source_product_id')
      .eq('product_id', deletingProduct.id);

    const toReactivate = new Set<string>();
    if (deletingProduct.combined_from_product_id) {
      toReactivate.add(deletingProduct.combined_from_product_id);
    }
    for (const row of (variantRows ?? []) as { source_product_id: string | null }[]) {
      if (row.source_product_id) toReactivate.add(row.source_product_id);
    }

    const { error } = await supabase.from('products').delete().eq('id', deletingProduct.id);
    if (error) {
      showToast('Could not delete the product. Please try again.', 'error');
      return;
    }
    const imagePaths = productImages(deletingProduct)
      .map(storagePathFromUrl)
      .filter((path): path is string => path !== null);
    if (imagePaths.length > 0) {
      await supabase.storage.from(STORAGE_BUCKET).remove(imagePaths);
    }

    if (toReactivate.size > 0) {
      const { error: reactivateError } = await supabase
        .from('products')
        .update({ is_active: true, updated_at: new Date().toISOString() })
        .in('id', Array.from(toReactivate));
      if (reactivateError) {
        console.error('Reactivating combined-from products failed:', reactivateError);
        showToast('Product deleted, but its original products could not be reactivated. Turn them on by hand.', 'error');
        setDeletingProduct(null);
        await refetch();
        return;
      }
    }

    setDeletingProduct(null);
    await refetch();
    showToast(
      toReactivate.size > 0
        ? `Product deleted. ${toReactivate.size} original product${toReactivate.size === 1 ? '' : 's'} reactivated`
        : 'Product deleted'
    );
  };

  // Batch 32 Part 3: Add / Edit product are pages of their own; Back
  // returns to this list with its filters and scroll.
  const openEditor = (product: ProductListItem | null) => {
    navigate(product ? adminPath.editProduct(product.id) : adminPath.newProduct(), { state: { fromList: true } });
  };

  const rowMenu = (product: ProductListItem): MenuItem[] => {
    const items: MenuItem[] = [
      { label: 'Edit', icon: 'edit', onSelect: () => openEditor(product) },
      // Batch 62: while Inventory mode is On stock comes from lots, so there
      // is no Restock (Inventory → New lot instead).
      ...(settings.inventory_mode === 'true'
        ? []
        : [{ label: 'Restock', icon: 'restock', onSelect: () => setRestockProduct(product) } satisfies MenuItem]),
      {
        label: product.is_featured ? 'Remove from home' : 'Feature on home',
        icon: 'star',
        onSelect: () => void handleToggleFeatured(product),
      },
    ];
    if (product.slug) {
      items.push({
        label: 'View on site',
        icon: 'external',
        onSelect: () => window.open(`/product/${product.slug}`, '_blank', 'noopener'),
      });
    }
    if (isAdmin && mergeReady) {
      items.push({ label: 'Merge into another product…', icon: 'combos', onSelect: () => setMerging({ source: product, target: null }) });
    }
    if (isAdmin) {
      items.push({ label: 'Delete', icon: 'trash', danger: true, onSelect: () => setDeletingProduct(product) });
    }
    return items;
  };

  const subLine = (product: ProductListItem): string => {
    const parts = [product.sku];
    const variantCount = adminVariantsFor(product.id).length;
    if (variantCount > 0) parts.push(`${variantCount} variant${variantCount === 1 ? '' : 's'}`);
    const info = editInfo.get(product.id);
    if (info) parts.push(`updated by ${info.lastEditedBy} · ${timeAgo(info.lastEditedAt)}`);
    return parts.filter(Boolean).join(' · ');
  };

  const addButton = (
    <button type="button" className="adm-btn adm-btn--primary" onClick={() => openEditor(null)} aria-label="Add product">
      <AdminIcon name="plus" />
      <span className="adm-only-mobile">Add</span>
      <span className="adm-only-desktop">Add product</span>
    </button>
  );

  const filterSelects = (
    <>
      <select
        className="adm-select"
        value={categoryFilter}
        onChange={(e) => setCategoryFilter(e.target.value)}
        aria-label="Filter by category"
      >
        <option value="">All categories</option>
        {categories.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <select className="adm-select" value={brandFilter} onChange={(e) => setBrandFilter(e.target.value)} aria-label="Filter by brand">
        <option value="">All brands</option>
        {brands.map((b) => (
          <option key={b} value={b}>
            {b}
          </option>
        ))}
      </select>
      <select
        className="adm-select"
        value={stockFilter}
        onChange={(e) => setStockFilter(e.target.value as StockFilter)}
        aria-label="Filter by stock"
      >
        <option value="all">Stock: All</option>
        <option value="in">In stock</option>
        <option value="low">Low stock</option>
        <option value="out">Out of stock</option>
      </select>
      <select
        className="adm-select"
        value={statusFilter}
        onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
        aria-label="Filter by status"
      >
        <option value="all">Live: All</option>
        <option value="active">Live</option>
        <option value="inactive">Hidden</option>
      </select>
    </>
  );

  const showChecks = selectMode;
  const allFilteredSelected = filtered.length > 0 && filtered.every((p) => selectedIds.includes(p.id));

  return (
    <section aria-label="Products" className="adm-products">
      <AdminPageHeader
        title="Products"
        primary={addButton}
        menu={[
          { label: 'Make images light', icon: 'products', onSelect: () => void handleGenerateThumbnails(), disabled: isBackfillingThumbs },
          ...(canStockSheet ? [{ label: 'Stock sheet', icon: 'document', onSelect: () => setStockSheetOpen(true) } satisfies MenuItem] : []),
          ...(isAdmin && mergeReady
            ? [{ label: 'Possible duplicates', icon: 'search', onSelect: () => setDuplicatesOpen(true) } satisfies MenuItem]
            : []),
        ]}
      />

      <div className="adm-filter-row">
        <AdminSearch
          value={search}
          onChange={setSearch}
          placeholder="Search name or SKU"
          label="Search products by name or SKU"
          delayMs={ADMIN_SEARCH_DELAY_MS}
          trailing={
            <button
              type="button"
              className="adm-icon-btn adm-icon-btn--plain adm-only-mobile-flex"
              onClick={() => setFiltersOpen(true)}
              aria-label="Filters and select"
            >
              <AdminIcon name="sliders" />
            </button>
          }
        />
        <span className="adm-only-desktop adm-filter-row__selects">{filterSelects}</span>
      </div>

      <div className="adm-only-mobile">
        <ChipRow chips={chips} active={activeChip} onSelect={selectChip} label="Quick filters" />
      </div>

      {(productsNeedingThumb.length > 0 || isBackfillingThumbs) && (
        <div className="admin-panel adm-notice">
          <h3 className="admin-panel__title">Make product photos light</h3>
          <p className="admin-panel__description" role="status" data-testid="images-light-status">
            {isBackfillingThumbs
              ? thumbBackfillProgress?.step === 'cache'
                ? `Step 2 of 2 — photos that stay on phones: ${thumbBackfillProgress.done} of ${thumbBackfillProgress.total}. Keep this tab open.`
                : `Step 1 of 2 — card photos: ${thumbBackfillProgress?.done ?? 0} of ${thumbBackfillProgress?.total ?? 0}. Keep this tab open.`
              : `${productsNeedingThumb.length} product${
                  productsNeedingThumb.length === 1 ? '' : 's'
                } still use${
                  productsNeedingThumb.length === 1 ? 's' : ''
                } older photo copies. One-time fix, safe to run: it adds a light card copy of each photo for the grid/search/cart and lets phones keep every photo for a year. Nothing is deleted; product pages keep the same sharp photo.`}
          </p>
          {!isBackfillingThumbs && (
            <button type="button" className="button button--secondary button--small" onClick={handleGenerateThumbnails}>
              Make images light
            </button>
          )}
        </div>
      )}

      {isLoading && products.length === 0 ? (
        <SkeletonRows rows={8} />
      ) : products.length === 0 ? (
        <EmptyState
          icon="products"
          title="No products yet"
          hint="Add your first product to start selling."
          action={
            <button type="button" className="adm-btn adm-btn--primary" onClick={() => openEditor(null)}>
              <AdminIcon name="plus" /> Add your first product
            </button>
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState icon="search" title="No products match your filters" hint="Try another search or tap All." />
      ) : (
        <div className={`adm-list adm-plist${showChecks ? ' adm-plist--selecting' : ''}`} role="list" aria-label="Products">
          <div className="adm-thead" aria-hidden="true">
            <span>
              <input
                type="checkbox"
                className="adm-check"
                tabIndex={-1}
                checked={allFilteredSelected}
                onChange={() =>
                  setSelectedIds(allFilteredSelected ? [] : filtered.map((p) => p.id))
                }
              />
            </span>
            <span />
            <span>PRODUCT</span>
            <span>CATEGORY</span>
            <span>PRICE</span>
            <span>STOCK</span>
            <span>LIVE</span>
            <span />
          </div>
          {filtered.map((product) => {
            const stock = stockLabel(product, threshold);
            const owedLabel = owed.size > 0 ? productOwedLabel(product.id, product.stock_quantity, adminVariantsFor(product.id), owed, inventoryOn) : null;
            // A bare number is pieces: "−3 pcs", like this list's "45 pcs".
            const stockCell = owedLabel ? (
              <OwedStock minus={/\d$/.test(owedLabel.minus) ? `${owedLabel.minus} pcs` : owedLabel.minus} note={owedLabel.note} />
            ) : (
              <StockDot tone={stock.tone}>{stock.text}</StockDot>
            );
            // Batch 40: the small card copy (the list shows a 44 px picture).
            const cover = cardImage(product);
            const isSelected = selectedIds.includes(product.id);
            return (
              <div
                key={product.id}
                role="listitem"
                className={`adm-lrow adm-prow${isSelected ? ' adm-lrow--selected' : ''}`}
                data-testid="product-row"
                onClick={(e) => {
                  if (selectMode) toggleSelected(product.id);
                  else if (isNewTabClick(e)) openInNewTab(adminPath.editProduct(product.id));
                  else openEditor(product);
                }}
              >
                <span className="adm-prow__check" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    className="adm-check"
                    checked={isSelected}
                    onChange={() => toggleSelected(product.id)}
                    aria-label={`Select ${product.name}`}
                  />
                </span>
                <span className="adm-lrow__thumb">
                  {cover ? (
                    <img loading="lazy" src={cover} alt="" decoding="async" />
                  ) : (
                    <AdminIcon name="products" />
                  )}
                </span>
                <div className="adm-lrow__main">
                  {/* Batch 47: a real link (Ctrl+click / "Open in new tab"
                      work); while selecting, a tap only ticks the row. */}
                  <Link
                    to={adminPath.editProduct(product.id)}
                    state={{ fromList: true }}
                    className="adm-lrow__open"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (selectMode) {
                        e.preventDefault();
                        toggleSelected(product.id);
                      }
                    }}
                    aria-label={`Edit ${product.name}`}
                  >
                    <span className="adm-lrow__name">{product.name}</span>
                  </Link>
                  {product.keep_selling === false && (
                    <span className="adm-tag adm-ptag-stock" data-testid="sells-only-from-stock">
                      Sells only from stock
                    </span>
                  )}
                  <p className="adm-lrow__sub adm-only-desktop-block">{subLine(product)}</p>
                  <p className="adm-lrow__meta adm-mobile-meta">
                    <span className="adm-price">{formatTakaBd(product.retail_price)}</span>
                    {stockCell}
                  </p>
                </div>
                <span className="adm-cell">
                  {product.category && <span className="adm-tag">{product.category.name}</span>}
                </span>
                <span className="adm-cell adm-price">{formatTakaBd(product.retail_price)}</span>
                <span className="adm-cell">
                  {stockCell}
                </span>
                <span className="adm-prow__live" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={product.is_active}
                    aria-label={`${product.name} is ${product.is_active ? 'live' : 'hidden'}`}
                    className={`adm-switch${product.is_active ? ' adm-switch--on' : ''}`}
                    onClick={() => void handleToggleActive(product)}
                  >
                    <span className="adm-switch__thumb" aria-hidden="true" />
                  </button>
                </span>
                <span className="adm-prow__more" onClick={(e) => e.stopPropagation()}>
                  <KebabMenu label={`Actions for ${product.name}`} items={rowMenu(product)} />
                </span>
              </div>
            );
          })}
        </div>
      )}
      {filtered.length > 0 && (
        <p className="adm-list-foot">
          {filtered.length} of {products.length} product{products.length === 1 ? '' : 's'}
        </p>
      )}

      {selectedIds.length > 0 && (
        <BulkBar count={selectedIds.length} onClear={exitSelectMode}>
          <button type="button" className="adm-btn adm-btn--ghost adm-btn--sm" disabled={isBulkSaving} onClick={() => void handleBulkLive(true)}>
            Show
          </button>
          <button type="button" className="adm-btn adm-btn--ghost adm-btn--sm" disabled={isBulkSaving} onClick={() => void handleBulkLive(false)}>
            Hide
          </button>
          {keepSellingReady && (
            <button
              type="button"
              className="adm-btn adm-btn--ghost adm-btn--sm"
              disabled={isBulkSaving}
              onClick={() => setStockRuleOpen(true)}
              data-testid="bulk-stock-rule"
            >
              Out of stock…
            </button>
          )}
          {selectedIds.length >= 2 && (
            <button type="button" className="adm-btn adm-btn--primary adm-btn--sm" onClick={() => setCombineOpen(true)}>
              Combine into variants
            </button>
          )}
        </BulkBar>
      )}

      <BottomSheet isOpen={stockRuleOpen} onClose={() => setStockRuleOpen(false)} title="When out of stock">
        <div className="adm-filter-sheet">
          <p className="adm-ocard__muted">
            {selectedIds.length} product{selectedIds.length === 1 ? '' : 's'} selected.
          </p>
          <button
            type="button"
            className="button button--secondary button--full adm-filter-sheet__select"
            disabled={isBulkSaving}
            onClick={() => void handleBulkKeepSelling(true)}
            data-testid="bulk-keep-selling-on"
          >
            Keep selling when out of stock
          </button>
          <button
            type="button"
            className="button button--secondary button--full adm-filter-sheet__select"
            disabled={isBulkSaving}
            onClick={() => void handleBulkKeepSelling(false)}
            data-testid="bulk-keep-selling-off"
          >
            Sell only from stock
          </button>
        </div>
      </BottomSheet>

      <BottomSheet isOpen={filtersOpen} onClose={() => setFiltersOpen(false)} title="Filters">
        <div className="adm-filter-sheet">{filterSelects}</div>
        <button
          type="button"
          className="button button--secondary button--full adm-filter-sheet__select"
          onClick={() => {
            setFiltersOpen(false);
            if (selectMode) exitSelectMode();
            else setSelectMode(true);
          }}
        >
          {selectMode ? 'Stop selecting' : 'Select products'}
        </button>
      </BottomSheet>

      <RestockSheet
        product={restockProduct ? (products.find((p) => p.id === restockProduct.id) ?? restockProduct) : null}
        variants={restockProduct ? adminVariantsFor(restockProduct.id) : []}
        onClose={() => setRestockProduct(null)}
        onDone={refetch}
      />

      <ConfirmDialog
        isOpen={deletingProduct !== null}
        title="Delete product?"
        message={deletingProduct ? `Delete '${deletingProduct.name}'? This cannot be undone.` : ''}
        confirmLabel="Delete"
        danger
        onConfirm={handleDelete}
        onClose={() => setDeletingProduct(null)}
      />

      {canStockSheet && <StockSheetSheet isOpen={stockSheetOpen} onClose={() => setStockSheetOpen(false)} />}

      {isAdmin && mergeReady && (
        <>
          <DuplicatesSheet
            isOpen={duplicatesOpen && merging === null}
            onClose={() => setDuplicatesOpen(false)}
            onMerge={(source, target) => setMerging({ source, target })}
          />
          <MergeProductsSheet
            source={merging?.source ?? null}
            initialTarget={merging?.target ?? null}
            onClose={() => setMerging(null)}
            onMerged={() => setMerging(null)}
          />
        </>
      )}

      <CombineProductsSheet
        isOpen={combineOpen}
        products={selectedProducts}
        onClose={() => setCombineOpen(false)}
        onCombined={(newProduct) => {
          setCombineOpen(false);
          exitSelectMode();
          openEditor(newProduct);
        }}
      />
    </section>
  );
}
