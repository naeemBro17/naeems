import { useEffect, useMemo, useState } from 'react';
import { useProducts, sortFeaturedFirst } from '../contexts/ProductContext';
import { useTheme } from '../contexts/ThemeContext';
import { useAuth } from '../contexts/AuthContext';
import { useAppNavigate } from '../hooks/useAppNavigate';
import { categoryPath } from '../lib/categoryFilter';
import { greetingFor } from '../lib/greeting';
import { initialsOf } from '../lib/format';
import { homeGreeting, isOn, parseComboCodes, parseConcerns, parseVideos } from '../lib/homeContent';
import { ThemeIcon } from '../components/shared/ThemeToggle';
import { NoticeBell } from '../components/push/NoticeBell';
import { SiteFooter } from '../components/shared/SiteFooter';
import { HeroBanner } from '../components/viewer/HeroBanner';
import { BrowseCircles } from '../components/viewer/BrowseCircles';
import { BrandRow } from '../components/viewer/BrandRow';
import { HomeCampaigns } from '../components/campaign/HomeCampaigns';
import { CampaignStrip } from '../components/campaign/CampaignBits';
import { HomeTip } from '../components/home/HomeTip';
import { BestSellers, BestSellersWait } from '../components/home/BestSellers';
import { PickedForYou } from '../components/home/PickedForYou';
import { pickedForYou, pickedForYouLine, skinProfileOf, withShownConcerns } from '../lib/routine';
import { useRoutineSettings } from '../hooks/useRoutineSettings';
import { BestCombos, Concerns, ExpertCard, SectionHead, SkinTypes, Videos } from '../components/home/HomeSections';
import { EditModeToggle } from '../components/admin/EditModeToggle';
import type { ProductListItem } from '../types';

/** How many newest products stand in when nothing is featured. */
const NEWEST_COUNT = 10;
/** Fix 72.7: Best sellers shows at most this many. */
export const BEST_SELLERS_MAX = 12;

/** Featured products in the shop's featured order, else the newest 10. */
export function bestSellerList(active: ProductListItem[]): ProductListItem[] {
  const featured = sortFeaturedFirst(active).filter((p) => p.is_featured);
  if (featured.length > 0) return featured;
  return [...active].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, NEWEST_COUNT);
}

/** One number per page load: Best sellers keeps the same order while the
 *  customer looks at it, and a new order on the next visit. */
const PAGE_LOAD_SEED = Math.floor(Math.random() * 0x7fffffff);

function seededRank(id: string, seed: number): number {
  let h = seed ^ 0x9e3779b9;
  for (let i = 0; i < id.length; i += 1) h = Math.imul(h ^ id.charCodeAt(i), 0x5bd1e995) ^ (h >>> 13);
  return h >>> 0;
}

/** The first 12 of bestSellerList, in an order shuffled by `seed`. */
export function shuffledBestSellers(list: ProductListItem[], seed: number = PAGE_LOAD_SEED): ProductListItem[] {
  return list
    .slice(0, BEST_SELLERS_MAX)
    .map((p) => ({ p, rank: seededRank(p.id, seed) }))
    .sort((a, b) => a.rank - b.rank || a.p.id.localeCompare(b.p.id))
    .map(({ p }) => p);
}

function Greeting() {
  const { profile, isCustomer } = useAuth();
  const [hour, setHour] = useState(() => new Date().getHours());
  const [photoFailed, setPhotoFailed] = useState(false);
  useEffect(() => {
    const id = window.setInterval(() => setHour(new Date().getHours()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  if (!isCustomer || !profile) return null;
  const name = (profile.full_name ?? '').trim();
  return (
    <div className="b71-hello" data-testid="home-greeting">
      {profile.photo_url && !photoFailed ? (
        <img className="b71-hello__av" src={profile.photo_url} alt="" onError={() => setPhotoFailed(true)} />
      ) : (
        <span className="b71-hello__av" aria-hidden="true">
          {initialsOf(name || 'Skincare fan')}
        </span>
      )}
      <div>
        <small>{homeGreeting(greetingFor(hour).text)}</small>
        {name !== '' && <b>{name}</b>}
      </div>
    </div>
  );
}

/**
 * Batch 71: the new Home (the product grid moved to /shop). Top to bottom:
 * wordmark and theme button, the greeting (signed-in customers), Naeem's
 * skin tip, the search pill, live campaigns, the banner, Best sellers
 * (Fix 167), Picked for you, Browse, Shop by brand, the optional skin type /
 * concern rows, the optional combos, videos, Talk with Naeem and the footer.
 */
export function HomePage() {
  const { theme, toggleTheme } = useTheme();
  const [themeTurns, setThemeTurns] = useState(0);
  const navigate = useAppNavigate();
  const { products, categories, settings, isLoading } = useProducts();
  const activeProducts = useMemo(() => products.filter((p) => p.is_active), [products]);
  const bestSellers = useMemo(() => shuffledBestSellers(bestSellerList(activeProducts)), [activeProducts]);
  const concerns = useMemo(() => parseConcerns(settings.home_concerns), [settings.home_concerns]);
  const comboCodes = useMemo(() => parseComboCodes(settings.home_combo_codes), [settings.home_combo_codes]);
  const videos = useMemo(() => parseVideos(settings.home_videos), [settings.home_videos]);
  // Batch 72: a customer who saved "My skin" sees "Picked for you" (when
  // at least 3 products fit). Fix 72.7: Best sellers shows as well, and
  // only the concerns "My skin" shows count.
  const { profile, isCustomer } = useAuth();
  const { mySkinConcerns } = useRoutineSettings();
  const skin = useMemo(
    () => (isCustomer ? withShownConcerns(skinProfileOf(profile), mySkinConcerns) : null),
    [isCustomer, profile, mySkinConcerns]
  );
  const picked = useMemo(
    () => (skin ? pickedForYou(activeProducts, skin, categories) : []),
    [skin, activeProducts, categories]
  );

  const openCategory = (id: string | null) => {
    const slug = id === null ? null : categories.find((c) => c.id === id)?.slug ?? null;
    navigate(categoryPath(slug));
  };

  return (
    <div className="viewer-shell b71-home" data-testid="home-page">
      {/* Batch 78: the live campaign's strip, first thing on Home. */}
      <CampaignStrip />
      <header className="b71-top">
        <h1 className="b71-mark">NAEEM&apos;S</h1>
        {/* Fix 174: parcel news and messages. */}
        <NoticeBell />
        <button
          type="button"
          className="b71-icon-btn"
          onClick={() => {
            toggleTheme();
            setThemeTurns((n) => n + 1);
          }}
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          data-testid="home-theme"
        >
          <span key={themeTurns} className={themeTurns > 0 ? 'b71-theme-spin' : undefined} style={{ display: 'grid', placeItems: 'center' }}>
            <ThemeIcon theme={theme} />
          </span>
        </button>
      </header>

      <Greeting />
      <HomeTip />

      <button type="button" className="b71-search" onClick={() => navigate('/search', { state: { focusSearch: true } })} data-testid="home-search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-4.35-4.35" />
        </svg>
        Search products, brands, concerns
      </button>

      <div className="b71-camps" data-testid="home-campaigns">
        <HomeCampaigns />
      </div>

      <div className="b71-banner" data-testid="home-banner">
        <HeroBanner slides={settings.banner_slides} />
      </div>

      {/* Fix 167: Best sellers right under the banner. While the products
          load, empty cards keep the space, so nothing below jumps. */}
      {(bestSellers.length > 0 || isLoading) && (
        <section aria-label="Best sellers" data-testid="home-best">
          <SectionHead title="Best sellers" link={{ label: 'See all', to: '/shop' }} />
          {bestSellers.length > 0 ? <BestSellers products={bestSellers} /> : <BestSellersWait />}
        </section>
      )}

      {skin && picked.length > 0 && <PickedForYou picked={picked} line={pickedForYouLine(skin)} />}

      <div className="b71-browse" data-testid="home-browse">
        <BrowseCircles categories={categories} products={activeProducts} selectedId={null} onSelect={openCategory} />
      </div>

      <BrandRow activeProducts={activeProducts} variant="home" />

      {isOn(settings.home_show_skin_types) && <SkinTypes />}
      {isOn(settings.home_show_concerns) && <Concerns concerns={concerns} />}

      {isOn(settings.home_show_combos) && comboCodes.length > 0 && <BestCombos codes={comboCodes} />}

      <Videos videos={videos} channelUrl={settings.expert_youtube_url} />

      <ExpertCard settings={settings} />

      <SiteFooter social />

      {/* Admin only (renders nothing for everyone else): edit the banner
          and the Browse circles in place. */}
      <EditModeToggle />
    </div>
  );
}
