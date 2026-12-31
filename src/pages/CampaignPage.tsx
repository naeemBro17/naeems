import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useProducts } from '../contexts/ProductContext';
import { useLiveCampaigns } from '../contexts/CampaignContext';
import { useCart } from '../contexts/CartContext';
import { useToast } from '../hooks/useToast';
import { useSellLimit } from '../hooks/useSellLimit';
import { limitTitle } from '../lib/sellRules';
import { BUNDLE_ADDED_TEXT, bundleRoom, type CartBundle } from '../lib/cartBundles';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { navigateBack } from '../lib/viewTransition';
import {
  campaignHeadline,
  campaignProductIds,
  campaignsLoaded,
  productCampaignPercent,
  sortCampaignProducts,
  type CampaignSort,
} from '../lib/campaigns';
import { overText } from '../lib/freeDelivery';
import { dhakaShort } from '../lib/campaignsAdmin';
import { supabase } from '../lib/supabase';
import { fetchLiveBundles, type CampaignBundle } from '../lib/campaignBundles';
import { bundleView, type BundleView } from '../lib/campaignBundleView';
import { inCategory, productCategoryIds } from '../lib/categoryFilter';
import { TruckIcon } from '../components/campaign/CampaignBits';
import { CampaignCard } from '../components/campaign/CampaignCard';
import { BundleCard } from '../components/campaign/BundleCard';
import { ProductGrid } from '../components/viewer/ProductGrid';
import { BackButton } from '../components/shared/BackButton';
import { SeasonBackdrop } from '../components/campaign/SeasonBackdrop';
import { WinterBackdrop } from '../components/campaign/WinterBackdrop';
import '../styles/fix85-campaign.css';
import type { Category, ProductListItem } from '../types';

/** Batch 80: the chip key for "only this campaign's bundles". */
const BUNDLES_KEY = '__bundles__';

function InfoIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5" />
      <path d="M12 7.5h.01" />
    </svg>
  );
}

function FlameIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2C10 7 7 8.5 7 13a5 5 0 0010 0c0-2.5-1-4-2-5.5C14 10 13 11 13 13a1 1 0 01-2 0c0-3 2-5 1-11z" />
    </svg>
  );
}

function PercentIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
      <path d="M19 5L5 19" />
      <circle cx="7" cy="7" r="2.2" />
      <circle cx="17" cy="17" r="2.2" />
    </svg>
  );
}

/** Fix 85: one row. All, "Bundle deals" (the page's one orange element,
 *  only when the campaign has a bundle), "Biggest discount" (a sort that
 *  turns on and off), one chip per category, then "A to Z" (also a sort).
 *  With neither sort on, products are in Naeem's order (Featured). */
function CampaignChips({
  categories,
  selected,
  hasBundles,
  sort,
  onSelect,
  onSort,
}: {
  categories: Category[];
  selected: string | null;
  hasBundles: boolean;
  sort: CampaignSort;
  onSelect: (key: string | null) => void;
  onSort: (sort: CampaignSort) => void;
}) {
  return (
    <div className="category-chips cmp-chips f85-chips" role="toolbar" aria-label="Filter and sort the sale" data-testid="campaign-chips">
      <button
        type="button"
        role="tab"
        aria-selected={selected === null}
        className={`chip${selected === null ? ' chip--active' : ''}`}
        onClick={() => onSelect(null)}
      >
        All
      </button>
      {hasBundles && (
        <button
          type="button"
          role="tab"
          aria-selected={selected === BUNDLES_KEY}
          className={`chip f85-hot${selected === BUNDLES_KEY ? ' chip--active' : ''}`}
          onClick={() => onSelect(BUNDLES_KEY)}
          data-testid="campaign-chip-bundles"
        >
          <FlameIcon />
          Bundle deals
        </button>
      )}
      <button
        type="button"
        aria-pressed={sort === 'discount'}
        className={`chip f85-sort${sort === 'discount' ? ' chip--active' : ''}`}
        onClick={() => onSort(sort === 'discount' ? 'featured' : 'discount')}
        data-testid="campaign-sort-discount"
      >
        <PercentIcon />
        Biggest discount
      </button>
      {categories.map((cat) => (
        <button
          key={cat.id}
          type="button"
          role="tab"
          aria-selected={selected === cat.id}
          className={`chip${selected === cat.id ? ' chip--active' : ''}`}
          onClick={() => onSelect(cat.id)}
        >
          {cat.name}
        </button>
      ))}
      <button
        type="button"
        aria-pressed={sort === 'az'}
        className={`chip f85-sort${sort === 'az' ? ' chip--active' : ''}`}
        onClick={() => onSort(sort === 'az' ? 'featured' : 'az')}
        data-testid="campaign-sort-az"
      >
        A to Z
      </button>
    </div>
  );
}

/** Fix 85: the chip bar hides while the customer scrolls down and comes
 *  back as soon as they scroll up (only transform moves). */
function useHideOnScrollDown(): boolean {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let last = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      if (y > last + 6 && y > 240) setHidden(true);
      else if (y < last - 6) setHidden(false);
      last = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  return hidden;
}

interface LinkPreview {
  name: string;
  status: 'scheduled' | 'live' | 'ended';
  starts_at: string;
}

/** Batch 78: what a campaign link is when its sale is not on (before it
 *  starts, or after it ends). null = unknown, or the SQL is not run yet. */
function useLinkPreview(slug: string | undefined, skip: boolean): LinkPreview | null {
  const [preview, setPreview] = useState<LinkPreview | null>(null);
  useEffect(() => {
    if (skip || !slug) return undefined;
    let alive = true;
    void supabase.rpc('campaign_link_preview', { p_slug: slug }).then(({ data, error }) => {
      if (!alive || error || typeof data !== 'object' || data === null) return;
      const o = data as Record<string, unknown>;
      if (typeof o.name !== 'string' || typeof o.starts_at !== 'string') return;
      const status = o.status === 'scheduled' || o.status === 'live' ? o.status : 'ended';
      setPreview({ name: o.name, status, starts_at: o.starts_at });
    });
    return () => {
      alive = false;
    };
  }, [slug, skip]);
  return preview;
}

/**
 * /campaign/<slug> (Batch 66): the campaign's hero (name, headline,
 * countdown) with a back button inside it, the "sale prices are already
 * applied" note, and its products in Naeem's order as the normal shop
 * cards. Ended, switched off or unknown: "This sale has ended" with a way
 * back to the shop (no dead end).
 */
export function CampaignPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const campaigns = useLiveCampaigns();
  const { products, categories, variantsFor, isLoading } = useProducts();
  const campaign = campaigns.find((c) => c.slug === slug) ?? null;
  const [sort, setSort] = useState<CampaignSort>('featured');
  const preview = useLinkPreview(slug, campaign !== null || !campaignsLoaded());
  useDocumentTitle(campaign ? `${campaign.name} | NAEEM'S` : "Sale | NAEEM'S");

  const shown = useMemo((): ProductListItem[] => {
    if (!campaign) return [];
    const byId = new Map(products.filter((p) => p.is_active).map((p) => [p.id, p]));
    const featured = campaignProductIds(campaign).flatMap((id) => {
      const p = byId.get(id);
      return p ? [p] : [];
    });
    // Batch 78: Featured (Naeem's order), Biggest discount, A to Z.
    return sortCampaignProducts(featured, sort, (p) => productCampaignPercent(campaign, p, variantsFor));
  }, [campaign, products, sort, variantsFor]);

  // Batch 79: the chip row (null = All).
  const [chipFilter, setChipFilter] = useState<string | null>(null);
  const campaignId = campaign?.id;
  useEffect(() => {
    setChipFilter(null);
  }, [campaignId]);

  // Batch 80: this campaign's bundles, once per visit. A failed call (or
  // migration-080 not run) is simply no bundles.
  const [bundles, setBundles] = useState<CampaignBundle[]>([]);
  useEffect(() => {
    setBundles([]);
    if (!campaignId) return undefined;
    let alive = true;
    void fetchLiveBundles().then((all) => {
      if (alive) setBundles(all.filter((b) => b.campaign_id === campaignId));
    });
    return () => {
      alive = false;
    };
  }, [campaignId]);
  const bundleViews = useMemo(
    () =>
      bundles.flatMap((b): BundleView[] => {
        const view = bundleView(b, products, variantsFor);
        return view ? [view] : [];
      }),
    [bundles, products, variantsFor]
  );
  const hasBundles = bundleViews.length > 0;

  // Batch 81: "Add bundle" puts the whole bundle in the cart as one card.
  // It stops at the same limit as the product card (order limit and stock,
  // counted together with the same products already in the cart), with
  // the same words.
  const { items: cartItems, bundles: cartBundles, addBundle } = useCart();
  const sell = useSellLimit();
  const { showToast } = useToast();
  const factsOf = useCallback(
    (productId: string, variantId: string | null) => {
      const product = products.find((p) => p.id === productId);
      if (!product) return null;
      const variant = variantId === null ? null : variantsFor(productId).find((v) => v.id === variantId) ?? null;
      return sell.factsFor(product, variant);
    },
    [products, variantsFor, sell]
  );
  const addBundleToCart = (view: BundleView) => {
    const bundle: CartBundle = {
      bundleId: view.bundle.id,
      campaignId: view.bundle.campaign_id,
      name: view.bundle.name,
      quantity: 1,
      priceAtAdd: view.bundle.bundle_price,
      separateAtAdd: view.separateTotal,
      lines: view.lines.map((l) => ({ productId: l.productId, variantId: l.variantId, name: l.productName, label: l.label })),
    };
    const room = bundleRoom(bundle, cartItems, cartBundles, (productId, variantId) => {
      const facts = factsOf(productId, variantId);
      return facts ? sell.maxFor(facts) : 0;
    });
    const inCart = cartBundles.find((b) => b.bundleId === bundle.bundleId)?.quantity ?? 0;
    if (inCart + 1 > room.max) {
      const line = bundle.lines[Math.max(room.binding, 0)];
      const facts = factsOf(line.productId, line.variantId);
      showToast(limitTitle(facts ? sell.reasonFor(facts) : { kind: 'limit', limit: sell.limit }), 'info');
      return;
    }
    addBundle(bundle);
    showToast(BUNDLE_ADDED_TEXT, 'success');
  };
  useEffect(() => {
    if (!hasBundles) setChipFilter((current) => (current === BUNDLES_KEY ? null : current));
  }, [hasBundles]);
  const showBundles = hasBundles && (chipFilter === null || chipFilter === BUNDLES_KEY);

  const campaignCategories = useMemo(() => {
    const catIds = new Set(shown.flatMap((p) => productCategoryIds(p)));
    return categories.filter((c) => catIds.has(c.id));
  }, [shown, categories]);

  const filteredShown = useMemo(() => {
    if (chipFilter === null) return shown;
    if (chipFilter === BUNDLES_KEY) return [];
    return shown.filter((p) => inCategory(p, chipFilter));
  }, [shown, chipFilter]);

  // Fix 85: the sticky chip bar, and after a chip or sort is tapped, the
  // top of what it changed is brought into view (only when the customer
  // has scrolled past it), so the change is always seen.
  const barHidden = useHideOnScrollDown();
  const barRef = useRef<HTMLDivElement>(null);
  const productsRef = useRef<HTMLElement>(null);
  const bundlesRef = useRef<HTMLElement>(null);
  const jumpTo = (target: 'products' | 'bundles') => {
    window.requestAnimationFrame(() => {
      const el = target === 'bundles' ? bundlesRef.current : productsRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY - (barRef.current?.offsetHeight ?? 0) - 8;
      if (window.scrollY > top) {
        const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({ top, behavior: reduce ? 'auto' : 'smooth' });
      }
    });
  };
  const selectChip = (key: string | null) => {
    setChipFilter(key);
    jumpTo(key === BUNDLES_KEY ? 'bundles' : 'products');
  };
  const selectSort = (next: CampaignSort) => {
    setSort(next);
    // A sort is about products: from "Bundle deals" it goes back to All.
    setChipFilter((current) => (current === BUNDLES_KEY ? null : current));
    jumpTo('products');
  };

  if (!campaign) {
    if (!campaignsLoaded()) {
      return <div className="cmp-page" aria-label="Loading sale" />;
    }
    return (
      <div className="viewer-shell detail-shell cmp-page">
        <header className="detail-header">
          <BackButton />
        </header>
        <main className="cmp-ended" data-testid="campaign-ended">
          <span className="cmp-ended__icon" aria-hidden="true">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7v5l3 2" />
            </svg>
          </span>
          {preview?.status === 'scheduled' ? (
            <>
              <h1>{preview.name} starts soon</h1>
              <p>The sale starts on {dhakaShort(preview.starts_at)}. Everything is in the shop now.</p>
            </>
          ) : (
            <>
              <h1>This sale has ended</h1>
              <p>Prices are back to normal. Everything is still in the shop.</p>
            </>
          )}
          <Link to="/shop" className="button button--primary">
            Shop now
          </Link>
        </main>
      </div>
    );
  }

  const back = (
    <button type="button" className="cmp-back" onClick={() => navigateBack(navigate)} aria-label="Go back">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M15 6l-6 6 6 6" />
      </svg>
    </button>
  );

  const winter = campaign.style === 'winter';
  return (
    <div className={`viewer-shell cmp-page${winter ? ' f85-winter' : ''}${campaign.style === 'ramadan' ? ' ssn-page ssn-page--ramadan' : ''}${campaign.style === 'summer' ? ' ssn-page ssn-page--summer' : ''}`} data-testid="campaign-page">
      {winter && <WinterBackdrop />}
      {(campaign.style === 'ramadan' || campaign.style === 'summer') && <SeasonBackdrop season={campaign.style} />}
      <CampaignCard campaign={campaign} headline={campaignHeadline(campaign, products, variantsFor)} variant="hero" heroBack={back} />
      {campaign.free_delivery_from !== null && (
        <p className="b78-truck" data-testid="campaign-free-delivery">
          <TruckIcon />
          {overText(campaign.free_delivery_from)}
        </p>
      )}
      <p className="cmp-note">
        <InfoIcon />
        Sale prices are already applied. Coupons can&apos;t be used on these items.
      </p>
      <div ref={barRef} className={`f85-bar${barHidden ? ' f85-bar--hidden' : ''}`} data-testid="campaign-bar">
        <CampaignChips
          categories={campaignCategories}
          selected={chipFilter}
          hasBundles={hasBundles}
          sort={sort}
          onSelect={selectChip}
          onSort={selectSort}
        />
      </div>
      <main className="cmp-page__grid">
        {chipFilter !== BUNDLES_KEY && (
          <section ref={productsRef} className="f85-section" aria-label="Products">
            {hasBundles && <h2 className="f85-heading">Products</h2>}
            <ProductGrid
              products={filteredShown}
              isLoading={isLoading && shown.length === 0}
              searchQuery=""
              selectedCategoryId={null}
              onClearSearch={() => {}}
              activeFilterCount={0}
              onClearFilters={() => {}}
              campaignTag={campaign.id}
            />
          </section>
        )}
        {showBundles && (
          <section ref={bundlesRef} className="cmpb-list f85-section" aria-label="Bundle deals" data-testid="campaign-bundles">
            <h2 className="f85-heading">Bundle deals</h2>
            {bundleViews.map((v) => (
              <BundleCard
                key={v.bundle.id}
                bundle={v.bundle}
                lines={v.lines}
                separateTotal={v.separateTotal}
                inStock={v.inStock}
                hiddenFromCustomers={!v.bundle.is_live}
                canAdd={v.bundle.is_live}
                onAdd={() => addBundleToCart(v)}
              />
            ))}
          </section>
        )}
      </main>
    </div>
  );
}
