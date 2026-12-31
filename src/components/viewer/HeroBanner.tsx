import { useCallback, useEffect, useMemo, useRef, useState, type UIEvent } from 'react';
import { useAdminEdit } from '../../contexts/AdminEditContext';
import { useLiveCampaigns } from '../../contexts/CampaignContext';
import { useProducts } from '../../contexts/ProductContext';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { bannerState, resolveBanner, type BannerShop } from '../../lib/bannerSlides';
import { hadContentLastTime, rememberHadContent } from '../../lib/lastSeen';
import { smallImageFor } from '../../lib/productImages';
import { ActionLink } from '../shared/ActionLink';
import { EditButton } from '../admin/EditButton';
import { BannerEditSheet } from '../admin/edit-sheets/deferred';
import { BannerFace } from './BannerFace';
import type { BannerSlide } from '../../types';

/** How often the banner moves on by itself. */
const AUTO_ADVANCE_MS = 6000;
/** It waits this long after a finger touched it. */
const INTERACTION_PAUSE_MS = 10000;

/**
 * Home's banners. Fix 174: each one is a link (the whole card, not a button
 * on top of a picture), the next one peeks in from the side, and one that is
 * over, not started, sold out or whose page is gone is simply not there.
 */
export function HeroBanner({ slides }: { slides: BannerSlide[] }) {
  const navigate = useAppNavigate();
  const { isEditMode } = useAdminEdit();
  const { products, brands, categories, variantsFor, isLoading } = useProducts();
  const campaigns = useLiveCampaigns();
  const [editorOpen, setEditorOpen] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  // Mirrors activeIndex for the timer, which must not read an old value.
  const activeIndexRef = useRef(0);
  const lastInteractionRef = useRef(0);

  const shown = useMemo(() => {
    const shop: BannerShop = { products, brands, categories, campaigns, variantsFor };
    return slides.flatMap((slide) => {
      const go = bannerState(slide, shop) === 'live' ? resolveBanner(slide, shop) : null;
      if (!go) return [];
      // A product's own photo has a small copy: plenty for this size.
      const product = slide.kind === 'made' && slide.image_url ? products.find((p) => p.id === slide.target_id) : undefined;
      return [{ slide, go, photo: product && slide.image_url ? smallImageFor(slide.image_url, product, variantsFor(product.id)) : slide.image_url }];
    });
  }, [slides, products, brands, categories, campaigns, variantsFor]);
  const count = shown.length;

  useEffect(() => {
    if (!isLoading) rememberHadContent('hero', count > 0);
  }, [isLoading, count]);

  const goTo = useCallback((index: number) => {
    const track = trackRef.current;
    const card = track?.children[index] as HTMLElement | undefined;
    if (!track || !card) return;
    const first = track.children[0] as HTMLElement;
    track.scrollTo({ left: card.offsetLeft - first.offsetLeft, behavior: 'smooth' });
  }, []);

  useEffect(() => {
    if (count < 2 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    const timer = window.setInterval(() => {
      const box = trackRef.current?.getBoundingClientRect();
      if (document.hidden || !box || box.bottom < 0 || box.top > window.innerHeight) return;
      if (Date.now() - lastInteractionRef.current < INTERACTION_PAUSE_MS) return;
      goTo((activeIndexRef.current + 1) % count);
    }, AUTO_ADVANCE_MS);
    return () => window.clearInterval(timer);
  }, [count, goTo]);

  const handleScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const step = count > 1 ? (el.children[1] as HTMLElement).offsetLeft - (el.children[0] as HTMLElement).offsetLeft : el.clientWidth;
    // The last card stops at the right edge, a little before its own step.
    const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
    const index = atEnd ? count - 1 : Math.max(0, Math.min(count - 1, Math.round(el.scrollLeft / step)));
    activeIndexRef.current = index;
    setActiveIndex(index);
  };
  const touched = () => {
    lastInteractionRef.current = Date.now();
  };

  const editor = (
    <>
      <EditButton label="Edit banners" className="edit-btn--banner" onClick={() => setEditorOpen(true)} />
      <BannerEditSheet isOpen={editorOpen} onClose={() => setEditorOpen(false)} />
    </>
  );

  if (count === 0 && isLoading && hadContentLastTime('hero')) {
    // Holds the banner's exact place until the shop's data is here.
    return (
      <section className="hero-banner bnrs" aria-hidden="true" data-testid="hero-placeholder">
        <div className="bnrs__track bnrs__track--one">
          <span className="bnrs__card">
            <span className="bnr skeleton" />
          </span>
        </div>
      </section>
    );
  }
  if (count === 0) {
    if (!isEditMode) return null;
    return (
      <section className="hero-banner hero-banner--empty" aria-label="Promotions">
        <p className="hero-banner__empty-text">No banner is showing</p>
        {editor}
      </section>
    );
  }

  return (
    <section className="hero-banner bnrs" aria-label="Promotions">
      <div ref={trackRef} className={`bnrs__track${count === 1 ? ' bnrs__track--one' : ''}`} onScroll={handleScroll} onPointerDown={touched} onTouchStart={touched} data-testid="banner-track">
        {shown.map(({ slide, go, photo }, index) => {
          const face = <BannerFace slide={slide} line={go.line} photo={photo} first={index === 0} />;
          const label = slide.title !== '' ? slide.title : 'See this offer';
          return go.external ? (
            <a key={slide.id} className="bnrs__card" href={go.href} target="_blank" rel="noopener noreferrer" aria-label={label} data-testid="banner">
              {face}
            </a>
          ) : (
            <ActionLink key={slide.id} className="bnrs__card" to={go.href} onOpen={() => navigate(go.href)} aria-label={label} data-testid="banner">
              {face}
            </ActionLink>
          );
        })}
      </div>
      {count > 1 && (
        <div className="bnrs__bars">
          {shown.map(({ slide }, index) => (
            <button
              key={slide.id}
              type="button"
              className={index === activeIndex ? 'is-on' : undefined}
              onClick={() => {
                touched();
                goTo(index);
              }}
              aria-label={`Go to slide ${index + 1}`}
              aria-current={index === activeIndex}
            />
          ))}
        </div>
      )}
      {editor}
    </section>
  );
}
