import { useEffect, useMemo, useState } from 'react';
import { useProducts } from '../../../contexts/ProductContext';
import { useToast } from '../../../hooks/useToast';
import {
  BANNER_SLIDES_KEY,
  GOOD_COUNT,
  bannerState,
  bannerStateText,
  emptyBannerSlide,
  resolveBanner,
  serializeBannerSlides,
  type BannerShop,
} from '../../../lib/bannerSlides';
import { fetchAdminCampaigns, type AdminCampaign } from '../../../lib/campaignsAdmin';
import { liveCampaignsNow } from '../../../lib/campaigns';
import { saveSettings } from '../../../lib/settingsLists';
import type { BannerSlide, BannerTarget } from '../../../types';
import { ConfirmDialog } from '../../shared/ConfirmDialog';
import { BannerFace } from '../../viewer/BannerFace';
import { BannerEditor } from './BannerEditor';
import '../../../styles/fix174-banners.css';

const OPENS: Record<BannerTarget, string> = {
  shop: 'Opens the shop',
  product: 'Opens the product',
  brand: 'Opens the brand',
  category: 'Opens the category',
  campaign: 'Opens the campaign',
  contact: 'Opens Talk with Naeem',
  url: 'Opens a link',
};

function Move({ up }: { up: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={up ? 'M6 14l6-6 6 6' : 'M6 10l6 6 6-6'} />
    </svg>
  );
}

/**
 * Fix 174: Admin → Banner & Texts → Banner slides, and the same on Home in
 * Edit Mode. Every row is the real banner in small, with what it opens and
 * whether customers see it now. A switch, a move or a save is written at once.
 */
export function BannersPanel({ inSheet = false }: { inSheet?: boolean }) {
  const { settings, refetch, products, brands, categories, variantsFor } = useProducts();
  const { showToast } = useToast();
  const [slides, setSlides] = useState<BannerSlide[]>(settings.banner_slides);
  const [draft, setDraft] = useState<BannerSlide | null>(null);
  const [removing, setRemoving] = useState<BannerSlide | null>(null);
  const [campaigns, setCampaigns] = useState<AdminCampaign[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => setSlides(settings.banner_slides), [settings.banner_slides]);
  useEffect(() => {
    let live = true;
    void fetchAdminCampaigns().then((r) => {
      if (live) setCampaigns(r.campaigns);
    });
    return () => {
      live = false;
    };
  }, []);

  // To draw one: every campaign. To say whether it shows now: the live ones.
  const shop = useMemo<BannerShop>(() => ({ products, brands, categories, campaigns, variantsFor }), [products, brands, categories, campaigns, variantsFor]);
  const now = useMemo<BannerShop>(() => ({ ...shop, campaigns: liveCampaignsNow() }), [shop]);

  const write = async (next: BannerSlide[], done?: string): Promise<boolean> => {
    const before = slides;
    setSlides(next);
    setBusy(true);
    const error = await saveSettings({ [BANNER_SLIDES_KEY]: serializeBannerSlides(next) });
    if (error) {
      setSlides(before);
      setBusy(false);
      showToast('Could not save. Please try again.', 'error');
      return false;
    }
    await refetch();
    setBusy(false);
    if (done) showToast(done);
    return true;
  };

  const move = (from: number, to: number) => {
    const next = [...slides];
    next.splice(to, 0, ...next.splice(from, 1));
    void write(next);
  };

  if (draft) {
    const known = slides.some((s) => s.id === draft.id);
    return (
      <div className={`bna${inSheet ? '' : ' admin-panel'}`} data-testid="banner-editor">
        <BannerEditor
          start={draft}
          isNew={!known}
          shop={shop}
          campaigns={campaigns}
          onCancel={() => setDraft(null)}
          onDelete={known ? () => setRemoving(draft) : undefined}
          onSave={async (slide) => {
            const next = known ? slides.map((s) => (s.id === slide.id ? slide : s)) : [slide, ...slides];
            if (await write(next, 'Saved')) setDraft(null);
          }}
        />
        <ConfirmDialog
          isOpen={removing !== null}
          title="Delete this banner?"
          message="It goes away for good. To only hide it, use the switch in the list."
          confirmLabel="Delete"
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            const gone = removing;
            setRemoving(null);
            if (gone) void write(slides.filter((s) => s.id !== gone.id), 'Deleted').then((ok) => ok && setDraft(null));
          }}
        />
      </div>
    );
  }

  const liveCount = slides.filter((s) => bannerState(s, now) === 'live').length;
  return (
    <div className={`bna${inSheet ? '' : ' admin-panel'}`} data-testid="banner-list">
      <div className="bna__head">
        {!inSheet && <h3 className="admin-panel__title">Banners</h3>}
        <button type="button" className="bna__new" onClick={() => setDraft(emptyBannerSlide())} data-testid="banner-new">
          + New
        </button>
      </div>
      {liveCount > GOOD_COUNT && (
        <p className="bna__note">
          {liveCount} banners are live. Most visitors only see the first {GOOD_COUNT}, so keep the best ones on top.
        </p>
      )}
      {slides.length === 0 && <p className="bna__note">No banners yet. Tap New to make one.</p>}
      <ul className="bna__list">
        {slides.map((slide, index) => {
          const state = bannerState(slide, now);
          const name = slide.title !== '' ? slide.title : slide.kind === 'picture' ? 'My picture' : 'Banner';
          return (
            <li key={slide.id} className={state === 'live' || state === 'soon' ? undefined : 'is-dim'} data-testid="banner-row">
              <button type="button" className="bna__open" onClick={() => setDraft(slide)} aria-label={`Edit ${name}`}>
                <span className="bna__mini">
                  <BannerFace slide={slide} line={resolveBanner(slide, shop)?.line ?? slide.line} />
                </span>
                <span className="bna__words">
                  <b>{name}</b>
                  <span>{OPENS[slide.target]}</span>
                  <span data-testid="banner-state">{bannerStateText(slide, state)}</span>
                </span>
              </button>
              <span className="bna__side">
                <button
                  type="button"
                  className={`n174-switch${slide.is_active ? ' is-on' : ''}`}
                  role="switch"
                  aria-checked={slide.is_active}
                  aria-label={`Show ${name}`}
                  disabled={busy}
                  onClick={() => void write(slides.map((s) => (s.id === slide.id ? { ...s, is_active: !s.is_active } : s)))}
                >
                  <i />
                </button>
                <span className="bna__move">
                  <button type="button" onClick={() => move(index, index - 1)} disabled={busy || index === 0} aria-label={`Move ${name} up`}>
                    <Move up />
                  </button>
                  <button type="button" onClick={() => move(index, index + 1)} disabled={busy || index === slides.length - 1} aria-label={`Move ${name} down`}>
                    <Move up={false} />
                  </button>
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
