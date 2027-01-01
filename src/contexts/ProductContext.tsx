import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { supabase } from '../lib/supabase';
import { productsNeedReturnReload, readSwr, writeSwr } from '../lib/swrCache';
import { useAuth } from './AuthContext';
import { parseBannerSlides, BANNER_SLIDES_KEY } from '../lib/bannerSlides';
import { isMissingColumnError, shopVisibleVariants, sortVariants } from '../lib/variants';
import { fetchVariantRows } from '../lib/variantRows';
import { BRANDS_TABLE, BRAND_SELECT } from '../lib/brands';
import { markFirstLoadDone, useBackendDown } from '../lib/backendStatus';
import { campaignsVersion, subscribeCampaigns } from '../lib/campaigns';
import type { ProductListItem, Category, AppSettings, ProductVariant, Brand } from '../types';

interface ProductContextValue {
  /** All fetched products. Admin sessions include inactive products.
   *  Fix 73.1: without the long text (description, how to use, key
   *  ingredients) — load the full row with lib/productDetails.ts. */
  products: ProductListItem[];
  categories: Category[];
  /** Every brand (Batch 26), in no particular order — see lib/brands.ts for
   *  the Home row and brand pages. Empty until migration-032 is run. */
  brands: Brand[];
  /** Single-value app settings (expert contact info). Never null — falls back to defaults. */
  settings: AppSettings;
  isLoading: boolean;
  /** True when showing cached data because the network fetch failed. */
  isOffline: boolean;
  /** True when the fetch failed AND there is no cache to fall back on. */
  loadFailed: boolean;
  /** Re-fetch everything from Supabase (call after any admin change). */
  refetch: () => Promise<void>;
  /** Fix 165: re-read only these products and their options (after an
   *  order save changed their stock) and update just those entries. Runs
   *  quietly; on any failure nothing changes. */
  refreshProducts: (productIds: readonly string[]) => Promise<void>;
  /** Optimistically patch one product in local state (no network call). */
  patchProductLocal: (id: string, patch: Partial<ProductListItem>) => void;
  /** Region/size variants of one product the SHOP shows, in display order
   *  (Batch 62: a size hidden from the shop is left out). Empty when none. */
  variantsFor: (productId: string) => ProductVariant[];
  /** Batch 62: every variant of one product, hidden ones too (admin
   *  screens: the editor, New order / Edit order, Restock). */
  adminVariantsFor: (productId: string) => ProductVariant[];
  /** Every variant row across every product — lets the admin editor offer
   *  existing Region/Size values instead of free text (see VariantEditor). */
  allVariants: ProductVariant[];
  /** Re-read product_variants_view only (after the admin edits a variant). */
  reloadVariants: () => Promise<void>;
}

const ProductContext = createContext<ProductContextValue | null>(null);

/**
 * The ONLY sanctioned product read source. products_view returns
 * wholesale_price only to approved wholesalers/admins (NULL otherwise) — the
 * base products table's wholesale_price column is REVOKEd from all API roles.
 */
export const PRODUCTS_VIEW = 'products_view';

/** Every column — for the single-product reads that need everything (the
 *  detail page's long text, Edit product, Combine, the CSV export). */
export const PRODUCT_SELECT = '*, category:categories(id, name, slug)';

/**
 * Fix 73.1: the shared list's columns — every column of products_view
 * EXCEPT description, how_to_use and key_ingredients (long text the grid,
 * cart and search never show; about half of the list's size). Listed by
 * name so a new long column is never downloaded on every page open by
 * accident. A new column the list needs must be added here too.
 */
export const PRODUCT_LIST_COLUMNS = [
  'id',
  'sku',
  'slug',
  'name',
  'brand',
  'brand_id',
  'category_id',
  'retail_price',
  'offer_price',
  'wholesale_price',
  'has_wholesale',
  'stock_status',
  'stock_quantity',
  'keep_selling',
  'in_hand',
  'note',
  'youtube_url',
  'skin_types',
  'skin_conditions',
  'region',
  'size',
  'combined_from_product_id',
  'is_featured',
  'image_url',
  'image_urls',
  'image_urls_thumb',
  'is_active',
  'created_at',
  'updated_at',
  'extra_category_ids',
] as const satisfies readonly (keyof ProductListItem)[];

export const PRODUCT_LIST_SELECT = `${PRODUCT_LIST_COLUMNS.join(', ')}, category:categories(id, name, slug)`;


/** Variant rows grouped per product, each list in display order. */
function groupVariants(rows: ProductVariant[]): Map<string, ProductVariant[]> {
  const grouped = new Map<string, ProductVariant[]>();
  for (const row of rows) {
    const list = grouped.get(row.product_id) ?? [];
    list.push(row);
    grouped.set(row.product_id, list);
  }
  for (const [id, list] of grouped) grouped.set(id, sortVariants(list));
  return grouped;
}

/** Stable empty list so consumers' memo deps don't churn for variant-less products. */
const EMPTY_VARIANTS: ProductVariant[] = [];

export const DEFAULT_SETTINGS: AppSettings = {
  messenger_link: '',
  expert_name: 'Naeem',
  expert_bio: '',
  expert_photo_url: '',
  banner_slides: [],

  expert_location: '',
  expert_title: '',
  expert_reply_time: '',
  expert_whatsapp_url: '',
  expert_instagram_url: '',
  expert_instagram_handle: '',
  expert_facebook_url: '',
  expert_threads_url: '',
  expert_threads_handle: '',
  expert_youtube_url: '',
  expert_appointment_url: '',
  expert_stat_1_value: '',
  expert_stat_1_label: '',
  expert_stat_2_value: '',
  expert_stat_2_label: '',
  expert_stat_3_value: '',
  expert_stat_3_label: '',

  browse_categories_order: '',

  shop_whatsapp_number: '',

  delivery_fee_inside_dhaka: '70',
  delivery_fee_outside_dhaka: '130',
  shop_bkash_number: '',
  advance_discount_enabled: 'false',
  advance_discount_type: '',
  advance_discount_value: '0',
  show_rider_phone: 'false',
  inventory_mode: 'false',
  due_reminder_template: '',

  fb_pixel_id: '',
  ga_measurement_id: '',
  text_checkout_signin_title: '',
  text_checkout_signin_message: '',
  text_trust_authentic: '',
  text_trust_cod: '',
  text_trust_delivery: '',
  low_stock_threshold: '5',

  invoice_shop_phone: '',
  invoice_shop_city: '',
  invoice_community_link: '',
  invoice_community_title: '',
  invoice_community_line1: '',
  invoice_community_line2: '',
  invoice_show_community: 'true',

  order_limit_per_item: '4',
  delivery_time_dhaka: '1 to 2 days',
  delivery_time_outside: '2 to 3 days',
  delivery_time_buy_after: '3 to 5 days',
  account_intro_image: '',

  social_facebook_url: '',
  social_group_url: '',
  social_youtube_url: '',
  social_instagram_url: '',
  social_threads_url: '',
};

/**
 * Every plain-text setting key. Each falls back to its DEFAULT_SETTINGS value
 * when the row is absent, so a project that hasn't run the seed migration yet
 * still renders.
 */
const TEXT_SETTING_KEYS = [
  'messenger_link',
  'expert_name',
  'expert_bio',
  'expert_photo_url',
  'expert_location',
  'expert_title',
  'expert_reply_time',
  'expert_whatsapp_url',
  'expert_instagram_url',
  'expert_instagram_handle',
  'expert_facebook_url',
  'expert_threads_url',
  'expert_threads_handle',
  'expert_youtube_url',
  'expert_appointment_url',
  'expert_stat_1_value',
  'expert_stat_1_label',
  'expert_stat_2_value',
  'expert_stat_2_label',
  'expert_stat_3_value',
  'expert_stat_3_label',
  'browse_categories_order',
  'shop_whatsapp_number',
  'delivery_fee_inside_dhaka',
  'delivery_fee_outside_dhaka',
  'shop_bkash_number',
  'advance_discount_enabled',
  'advance_discount_type',
  'advance_discount_value',
  'show_rider_phone',
  'inventory_mode',
  'due_reminder_template',
  'fb_pixel_id',
  'ga_measurement_id',
  'text_checkout_signin_title',
  'text_checkout_signin_message',
  'text_trust_authentic',
  'text_trust_cod',
  'text_trust_delivery',
  'low_stock_threshold',
  'invoice_shop_phone',
  'invoice_shop_city',
  'invoice_community_link',
  'invoice_community_title',
  'invoice_community_line1',
  'invoice_community_line2',
  'invoice_show_community',
  'order_limit_per_item',
  'delivery_time_dhaka',
  'delivery_time_outside',
  'delivery_time_buy_after',
  'social_facebook_url',
  'social_group_url',
  'social_youtube_url',
  'social_instagram_url',
  'social_threads_url',
] as const satisfies readonly (keyof AppSettings)[];

export type TextSettingKey = (typeof TEXT_SETTING_KEYS)[number];

/** Fold app_settings key/value rows into a typed AppSettings object. */
function rowsToSettings(rows: { key: string; value: string | null }[]): AppSettings {
  const map = new Map(rows.map((r) => [r.key, r.value ?? '']));
  const settings: AppSettings = {
    ...DEFAULT_SETTINGS,
    banner_slides: parseBannerSlides(map.get(BANNER_SLIDES_KEY) ?? ''),
    // Batch 68: optional (string | null), so it is read here, not with the text keys.
    account_intro_image: map.get('account_intro_image') ?? '',
    guest_checkout: map.get('guest_checkout') ?? '',
    // Batch 71: the new Home's lists and switches (missing = defaults).
    home_tips: map.get('home_tips') ?? '',
    home_show_skin_types: map.get('home_show_skin_types') ?? '',
    home_show_concerns: map.get('home_show_concerns') ?? '',
    home_show_combos: map.get('home_show_combos') ?? '',
    home_concerns: map.get('home_concerns') ?? '',
    home_combo_codes: map.get('home_combo_codes') ?? '',
    home_videos: map.get('home_videos') ?? '',
    // Fix 176: the Orb booking's questions (missing = defaults).
    booking_form: map.get('booking_form') ?? '',
    first_order_min: map.get('first_order_min') ?? '',
    // Batch 72: concerns and "Complete your routine" (missing = defaults).
    concern_list: map.get('concern_list') ?? '',
    routine_rules: map.get('routine_rules') ?? '',
    routine_fallback: map.get('routine_fallback') ?? '',
    routine_questions: map.get('routine_questions') ?? '',
  };
  for (const key of TEXT_SETTING_KEYS) {
    const value = map.get(key);
    if (value !== undefined) settings[key] = value;
  }
  return settings;
}

/**
 * Ordering for the default "All" homepage view: featured products first
 * (most recently updated among them), then the rest in their existing order.
 * Array.sort is stable (ES2019+), so returning 0 preserves the incoming
 * name-ascending order for non-featured items.
 */
export function sortFeaturedFirst<T extends Pick<ProductListItem, 'is_featured' | 'updated_at'>>(products: T[]): T[] {
  return [...products].sort((a, b) => {
    if (a.is_featured && b.is_featured) {
      return b.updated_at.localeCompare(a.updated_at);
    }
    if (a.is_featured) return -1;
    if (b.is_featured) return 1;
    return 0;
  });
}

/** Batch 62: the shop's last good copy (shown at once, refreshed quietly). */
interface ShopCopy {
  products: ProductListItem[];
  categories: Category[];
  settings: AppSettings;
  brands: Brand[];
}

export function ProductProvider({ children }: { children: ReactNode }) {
  const { session, can, profile, isLoading: authLoading } = useAuth();
  // The Super Admin, and moderators with "Edit products and stock" (Batch
  // 24), manage inactive products too.
  const isAdmin = can('edit_products');
  // Batch 66: a campaign loading or ending re-renders every price reader
  // (the value below is a new object on each render).
  useSyncExternalStore(subscribeCampaigns, campaignsVersion);
  const [products, setProducts] = useState<ProductListItem[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [variantsByProduct, setVariantsByProduct] = useState<Map<string, ProductVariant[]>>(
    () => new Map()
  );
  const [isLoading, setIsLoading] = useState(true);
  const [isOffline, setIsOffline] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // Only a real approved admin fetches inactive rows; a logged-in wholesaler
  // browses active-only like a customer (they just also get wholesale_price).
  const isAdminRef = useRef(isAdmin);
  isAdminRef.current = isAdmin;
  // Batch 62: whose copy this is (an admin's copy has hidden products and
  // wholesale prices, so it is never shown to anyone else).
  const copyKey = `${isAdmin ? 'admin' : 'shop'}:${session?.user.id ?? 'anon'}`;
  // Staff never get the saved copy: admin forms (Settings, Edit product)
  // take their starting values once, and an old copy must never be saved
  // back. Customers and visitors only look at it.
  const isStaff = profile?.role === 'admin' || profile?.role === 'moderator';
  const useCopy = !isStaff;
  const useCopyRef = useRef(useCopy);
  useCopyRef.current = useCopy;
  const copyKeyRef = useRef(copyKey);
  copyKeyRef.current = copyKey;
  /** When the products / the variants were last read fresh (ms). */
  const fetchedAtRef = useRef(0);
  /** What is on screen now (JSON), so an identical fresh copy is not drawn again. */
  const shownShopRef = useRef('');
  const shownVariantsRef = useRef('');

  // All product reads go through products_view (never the base table).
  // Viewers/wholesalers only see active products; admins need all of them.
  // The view runs with owner privileges and bypasses the base table's RLS
  // row filter, so the active-only filter is applied here in the query.
  // Fix 73.1: the slim column list (no long text). A database that
  // lacks one of the named columns falls back to every column.
  // Fix 165: ids = only those products (null = all).
  const listQuery = useCallback(async (ids: readonly string[] | null) => {
    const productQuery = (select: string) => {
      const all = supabase.from(PRODUCTS_VIEW).select(select).order('name', { ascending: true });
      const query = ids === null ? all : all.in('id', [...ids]);
      return isAdminRef.current ? query : query.eq('is_active', true);
    };
    const res = await productQuery(PRODUCT_LIST_SELECT);
    return isMissingColumnError(res.error) ? productQuery(PRODUCT_SELECT) : res;
  }, []);

  const fetchData = useCallback(async () => {
    setLoadFailed(false);
    try {
      const [productRes, categoryRes, settingsRes, brandRes] = await Promise.all([
        listQuery(null),
        supabase.from('categories').select('*').order('name', { ascending: true }),
        supabase.from('app_settings').select('key, value'),
        supabase.from(BRANDS_TABLE).select(BRAND_SELECT),
      ]);

      if (productRes.error) throw productRes.error;
      if (categoryRes.error) throw categoryRes.error;

      const fetchedProducts = (productRes.data ?? []) as unknown as ProductListItem[];
      const fetchedCategories = (categoryRes.data ?? []) as Category[];
      // Settings are non-critical: a missing app_settings table (migration not
      // yet run) must not break the whole product load — fall back to defaults.
      const fetchedSettings = settingsRes.error
        ? DEFAULT_SETTINGS
        : rowsToSettings(settingsRes.data ?? []);
      // Brands are non-critical too (no brands table before migration-032).
      const fetchedBrands = brandRes.error ? [] : ((brandRes.data ?? []) as Brand[]);

      const fresh: ShopCopy = { products: fetchedProducts, categories: fetchedCategories, settings: fetchedSettings, brands: fetchedBrands };
      const freshJson = JSON.stringify(fresh);
      // Batch 62: the fresh copy is exactly what is already on screen (from
      // the saved copy): nothing is drawn again, so nothing on the page moves.
      if (freshJson !== shownShopRef.current) {
        shownShopRef.current = freshJson;
        setProducts(fetchedProducts);
        setCategories(fetchedCategories);
        setSettings(fetchedSettings);
        setBrands(fetchedBrands);
      }
      setIsOffline(false);
      markFirstLoadDone();
      fetchedAtRef.current = Date.now();
      if (useCopyRef.current) writeSwr<ShopCopy>(`shop:${copyKeyRef.current}`, fresh);
    } catch {
      const cached = readSwr<ShopCopy>(`shop:${copyKeyRef.current}`)?.data;
      if (cached) {
        setProducts(cached.products);
        setCategories(cached.categories);
        setSettings({ ...DEFAULT_SETTINGS, ...(cached.settings ?? {}) });
        setBrands(cached.brands ?? []);
        setIsOffline(true);
      } else {
        setLoadFailed(true);
      }
    }
  }, [listQuery]);

  // Variants are non-critical and fetched apart from the product batch: a
  // missing view (migration-013 not run) must not take the catalog down.
  const reloadVariants = useCallback(async () => {
    const { rows, error } = await fetchVariantRows(null);
    if (error) {
      console.warn('Product variants unavailable:', error);
      return;
    }
    const grouped = new Map<string, ProductVariant[]>();
    for (const row of rows) {
      const list = grouped.get(row.product_id) ?? [];
      list.push(row);
      grouped.set(row.product_id, list);
    }
    for (const [id, list] of grouped) grouped.set(id, sortVariants(list));
    const rowsJson = JSON.stringify(rows);
    if (rowsJson !== shownVariantsRef.current) {
      shownVariantsRef.current = rowsJson;
      setVariantsByProduct(grouped);
    }
    if (useCopyRef.current) writeSwr<ProductVariant[]>(`variants:${copyKeyRef.current}`, rows);
  }, []);

  const refetch = useCallback(async () => {
    await Promise.all([fetchData(), reloadVariants()]);
  }, [fetchData, reloadVariants]);

  // Fix 165: an order save changes the stock of the order's products only,
  // so only those rows (and their options) are read again — not the whole
  // list, categories, brands and settings. A product the read no longer
  // returns (deleted, or hidden for a non-admin) leaves the list, as a full
  // reload would do. Any failure leaves everything as it was.
  const refreshProducts = useCallback(
    async (productIds: readonly string[]) => {
      const ids = [...new Set(productIds)];
      if (ids.length === 0) return;
      const [productRes, variantRes] = await Promise.all([listQuery(ids), fetchVariantRows(ids)]);
      if (productRes.error || variantRes.error) return;
      const fresh = new Map(((productRes.data ?? []) as unknown as ProductListItem[]).map((p) => [p.id, p]));
      const asked = new Set(ids);
      // The screen no longer matches the last full read: the next one always draws.
      shownShopRef.current = '';
      shownVariantsRef.current = '';
      setProducts((prev) => {
        const next: ProductListItem[] = [];
        for (const p of prev) {
          if (!asked.has(p.id)) next.push(p);
          else {
            const row = fresh.get(p.id);
            if (row) next.push(row);
          }
        }
        const known = new Set(prev.map((p) => p.id));
        const added = [...fresh.values()].filter((p) => !known.has(p.id));
        return added.length === 0 ? next : [...next, ...added].sort((a, b) => a.name.localeCompare(b.name));
      });
      setVariantsByProduct((prev) => {
        const next = new Map(prev);
        for (const id of ids) next.delete(id);
        for (const [id, list] of groupVariants(variantRes.rows)) next.set(id, list);
        return next;
      });
    },
    [listQuery]
  );

  // Initial load + reload whenever auth changes. Admins see inactive rows; any
  // login/logout also changes whether products_view returns wholesale_price, so
  // re-fetch on the signed-in user id and admin flag both.
  //
  // Batch 62: the last good copy for this visitor shows at once (no
  // spinner), and the fresh one replaces it quietly when it arrives.
  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    const copy = useCopy ? readSwr<ShopCopy>(`shop:${copyKey}`) : null;
    const variantsCopy = useCopy ? readSwr<ProductVariant[]>(`variants:${copyKey}`) : null;
    if (copy) {
      shownShopRef.current = JSON.stringify(copy.data);
      shownVariantsRef.current = variantsCopy ? JSON.stringify(variantsCopy.data) : '';
      setProducts(copy.data.products);
      setCategories(copy.data.categories);
      setSettings({ ...DEFAULT_SETTINGS, ...copy.data.settings });
      setBrands(copy.data.brands ?? []);
      if (variantsCopy) setVariantsByProduct(groupVariants(variantsCopy.data));
      setIsLoading(false);
    } else {
      setIsLoading(true);
    }
    Promise.all([fetchData(), reloadVariants()]).finally(() => {
      if (!cancelled) setIsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [authLoading, isAdmin, session?.user.id, copyKey, useCopy, fetchData, reloadVariants]);

  // Batch 62: back in the app after a while: read the shop again, quietly.
  // Sooner than that nothing is asked again (protects the Supabase
  // bandwidth). Fix 73.1: the product list waits 5 minutes (not the other
  // screens' 60 s); an admin save still reloads it at once (refetch).
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState !== 'visible') return;
      if (!productsNeedReturnReload(fetchedAtRef.current)) return;
      fetchedAtRef.current = Date.now();
      void Promise.all([fetchData(), reloadVariants()]);
    };
    document.addEventListener('visibilitychange', onReturn);
    return () => document.removeEventListener('visibilitychange', onReturn);
  }, [fetchData, reloadVariants]);

  // Batch 40 Part 3: Supabase is reachable again after being blocked or
  // down — load the shop's data again.
  const backendDown = useBackendDown();
  const wasDown = useRef(false);
  useEffect(() => {
    if (backendDown) {
      wasDown.current = true;
      return;
    }
    if (!wasDown.current) return;
    wasDown.current = false;
    void Promise.all([fetchData(), reloadVariants()]);
  }, [backendDown, fetchData, reloadVariants]);

  // Auto-dismiss the offline banner when connectivity restores.
  useEffect(() => {
    if (!isOffline) return;
    const handleOnline = () => {
      void fetchData();
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [isOffline, fetchData]);

  const patchProductLocal = useCallback((id: string, patch: Partial<ProductListItem>) => {
    // The screen no longer matches the last read: the next read always draws.
    shownShopRef.current = '';
    setProducts((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  }, []);

  const visibleByProduct = useMemo(() => {
    const out = new Map<string, ProductVariant[]>();
    for (const [id, list] of variantsByProduct) out.set(id, shopVisibleVariants(list));
    return out;
  }, [variantsByProduct]);

  const variantsFor = useCallback(
    (productId: string) => visibleByProduct.get(productId) ?? EMPTY_VARIANTS,
    [visibleByProduct]
  );

  const adminVariantsFor = useCallback(
    (productId: string) => variantsByProduct.get(productId) ?? EMPTY_VARIANTS,
    [variantsByProduct]
  );

  const allVariants = useMemo(
    () => Array.from(variantsByProduct.values()).flat(),
    [variantsByProduct]
  );

  return (
    <ProductContext.Provider
      value={{
        products,
        categories,
        brands,
        settings,
        isLoading,
        isOffline,
        loadFailed,
        refetch,
        refreshProducts,
        patchProductLocal,
        variantsFor,
        adminVariantsFor,
        allVariants,
        reloadVariants,
      }}
    >
      {children}
    </ProductContext.Provider>
  );
}

export function useProducts(): ProductContextValue {
  const ctx = useContext(ProductContext);
  if (!ctx) {
    throw new Error('useProducts must be used within a ProductProvider');
  }
  return ctx;
}
