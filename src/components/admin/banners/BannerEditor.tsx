import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useToast } from '../../../hooks/useToast';
import { coloursFromPhoto } from '../../../lib/bannerColours';
import { DEFAULT_COLOUR, LINE_MAX, PICTURE_SIZE, TITLE_MAX, dhakaToday, resolveBanner, type BannerShop } from '../../../lib/bannerSlides';
import { campaignProductIds } from '../../../lib/campaigns';
import type { AdminCampaign } from '../../../lib/campaignsAdmin';
import { productCategoryIds } from '../../../lib/categoryFilter';
import { normalizeText } from '../../../lib/format';
import { IMAGE_ACCEPT, MAX_IMAGE_BYTES, isAcceptedImageType } from '../../../lib/imageResize';
import { coverImage, productImages, smallImageFor } from '../../../lib/productImages';
import { uploadAdminImage } from '../../../lib/supabase';
import type { BannerSlide, BannerTarget, ProductListItem } from '../../../types';
import { BannerFace } from '../../viewer/BannerFace';

type Purpose = 'product' | 'brand' | 'category' | 'campaign' | 'picture';
const PURPOSES: [Purpose, string][] = [
  ['product', 'Product'],
  ['brand', 'Brand'],
  ['category', 'Category'],
  ['campaign', 'Campaign'],
  ['picture', 'My own picture'],
];
const PICTURE_OPENS: [BannerTarget, string][] = [
  ['shop', 'The shop'],
  ['product', 'A product'],
  ['brand', 'A brand'],
  ['category', 'A category'],
  ['campaign', 'A campaign'],
  ['contact', 'Talk with Naeem'],
  ['url', 'A link'],
];
const MAX_PHOTOS = 12;
const MAX_FOUND = 8;

interface Photo {
  full: string;
  small: string;
}

/** The photos to choose from for what the banner is for. */
function photosFor(slide: BannerSlide, shop: BannerShop): Photo[] {
  const covers = (list: ProductListItem[]): Photo[] =>
    [...list]
      .sort((a, b) => Number(b.is_featured) - Number(a.is_featured))
      .flatMap((p) => {
        const full = coverImage(p);
        return full ? [{ full, small: smallImageFor(full, p, shop.variantsFor(p.id)) }] : [];
      })
      .slice(0, MAX_PHOTOS);
  const active = shop.products.filter((p) => p.is_active);
  if (slide.target === 'product') {
    const product = shop.products.find((p) => p.id === slide.target_id);
    return product ? productImages(product).slice(0, MAX_PHOTOS).map((full) => ({ full, small: smallImageFor(full, product, shop.variantsFor(product.id)) })) : [];
  }
  if (slide.target === 'brand') return covers(active.filter((p) => p.brand_id === slide.target_id));
  if (slide.target === 'category') return covers(active.filter((p) => productCategoryIds(p).includes(slide.target_id)));
  if (slide.target === 'campaign') {
    const campaign = shop.campaigns.find((c) => c.id === slide.target_id);
    const ids = campaign ? campaignProductIds(campaign) : [];
    return covers(active.filter((p) => ids.includes(p.id)));
  }
  return [];
}

/** Fix 181: also used by Notifications → New message. */
export function ProductPick({ shop, value, onPick }: { shop: BannerShop; value: string; onPick: (p: ProductListItem) => void }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(value === '');
  const chosen = shop.products.find((p) => p.id === value);
  const found = useMemo(() => {
    const words = normalizeText(query).split(/\s+/).filter(Boolean);
    return shop.products
      .filter((p) => p.is_active && words.every((w) => normalizeText(`${p.name} ${p.brand ?? ''}`).includes(w)))
      .slice(0, MAX_FOUND);
  }, [shop.products, query]);
  const thumb = (p: ProductListItem) => {
    const full = coverImage(p);
    return full ? <img loading="lazy" src={smallImageFor(full, p)} alt="" /> : <i />;
  };
  if (chosen && !open) {
    return (
      <button type="button" className="bna__pick" onClick={() => setOpen(true)} data-testid="banner-product-chosen">
        {thumb(chosen)}
        <span>{chosen.name}</span>
        <small>Change</small>
      </button>
    );
  }
  return (
    <div>
      <input className="form-input" type="search" placeholder="Search a product" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search a product" data-testid="banner-product-search" />
      <div className="bna__found">
        {found.map((p) => (
          <button
            key={p.id}
            type="button"
            className="bna__pick"
            onClick={() => {
              onPick(p);
              setOpen(false);
              setQuery('');
            }}
          >
            {thumb(p)}
            <span>{p.name}</span>
          </button>
        ))}
        {found.length === 0 && <p className="bna__note">No product with that name.</p>}
      </div>
    </div>
  );
}

/** One banner, seen at the top exactly as customers will see it. */
export function BannerEditor({
  start,
  isNew,
  shop,
  campaigns,
  onSave,
  onCancel,
  onDelete,
}: {
  start: BannerSlide;
  isNew: boolean;
  shop: BannerShop;
  campaigns: AdminCampaign[];
  onSave: (slide: BannerSlide) => Promise<void>;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const { showToast } = useToast();
  const [slide, setSlide] = useState(start);
  const [colours, setColours] = useState<string[]>([start.colour]);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // The words we put there ourselves may be replaced; typed words never.
  const suggested = useRef(isNew ? '' : null);
  const patch = (next: Partial<BannerSlide>) => setSlide((s) => ({ ...s, ...next }));

  const purpose: Purpose = slide.kind === 'picture' ? 'picture' : slide.target === 'shop' || slide.target === 'contact' || slide.target === 'url' ? 'product' : slide.target;
  const photos = useMemo(() => photosFor(slide, shop), [slide.target, slide.target_id, shop]); // eslint-disable-line react-hooks/exhaustive-deps

  // The photo's own colours, whenever the photo or its side changes.
  const colourOf = useRef(start.image_url === null ? '' : `${start.image_url}|${start.side}`);
  useEffect(() => {
    if (slide.kind !== 'made' || !slide.image_url) return undefined;
    let live = true;
    const key = `${slide.image_url}|${slide.side}`;
    void coloursFromPhoto(slide.image_url, slide.side === 'right' ? 'left' : 'right').then((list) => {
      if (!live) return;
      const keep = colourOf.current === key;
      colourOf.current = key;
      setSlide((s) => (keep ? s : { ...s, colour: list[0] }));
      setColours(list);
    });
    return () => {
      live = false;
    };
  }, [slide.kind, slide.image_url, slide.side]);

  const choose = (target: BannerTarget, target_id: string, name: string) => {
    setSlide((s) => {
      const next = { ...s, target, target_id };
      if (next.kind === 'made') {
        next.image_url = photosFor(next, shop)[0]?.full ?? null;
        if (!next.image_url) next.colour = DEFAULT_COLOUR;
        if (suggested.current !== null && s.title === suggested.current) {
          next.title = name.slice(0, TITLE_MAX).trim();
          suggested.current = next.title;
        }
      }
      return next;
    });
  };

  const setPurpose = (p: Purpose) => {
    if (p === purpose && (p === 'picture') === (slide.kind === 'picture')) return;
    setSlide((s) => {
      const title = suggested.current !== null && s.title === suggested.current ? '' : s.title;
      if (suggested.current !== null) suggested.current = '';
      return p === 'picture'
        ? { ...s, kind: 'picture', title, target: 'shop', target_id: '', image_url: null }
        : { ...s, kind: 'made', title, target: p, target_id: '', image_url: null, colour: DEFAULT_COLOUR };
    });
  };

  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!isAcceptedImageType(file) || file.size > MAX_IMAGE_BYTES) {
      showToast('Choose a JPG, PNG, WebP or AVIF picture up to 10 MB.', 'error');
      return;
    }
    setUploading(true);
    try {
      patch({ image_url: await uploadAdminImage(`banners/${slide.id}.webp`, file) });
    } catch {
      showToast('Could not upload the picture. Please try again.', 'error');
    }
    setUploading(false);
  };

  const needsPick = ['product', 'brand', 'category', 'campaign'].includes(slide.target);
  const problem =
    needsPick && slide.target_id === ''
      ? `Choose a ${slide.target} first.`
      : slide.kind === 'picture' && !slide.image_url
        ? 'Add your picture first.'
        : slide.target === 'url' && !resolveBanner(slide, shop)
          ? 'Paste a full link that starts with https://'
          : (slide.kind === 'made' || slide.show_words) && slide.title.trim() === ''
            ? 'Write the words for it.'
            : slide.starts_on !== '' && slide.ends_on !== '' && slide.ends_on < slide.starts_on
              ? 'The last day is before the first day.'
              : null;

  const save = async () => {
    if (problem) {
      showToast(problem, 'error');
      return;
    }
    setSaving(true);
    await onSave({ ...slide, title: slide.title.trim(), line: slide.line.trim(), target_id: slide.target_id.trim() });
    setSaving(false);
  };

  const auto = resolveBanner({ ...slide, line: '' }, shop)?.line ?? '';
  const line = slide.line.trim() !== '' ? slide.line : auto;

  const list = (kind: 'brand' | 'category' | 'campaign') => {
    const options =
      kind === 'brand'
        ? shop.brands.map((b) => ({ id: b.id, name: b.name }))
        : kind === 'category'
          ? shop.categories.map((c) => ({ id: c.id, name: c.name }))
          : campaigns.filter((c) => Date.parse(c.ends_at) > Date.now() || c.id === slide.target_id).map((c) => ({ id: c.id, name: c.name }));
    return (
      <>
        <select
          className="form-input form-select"
          value={slide.target_id}
          onChange={(e) => choose(kind, e.target.value, options.find((o) => o.id === e.target.value)?.name ?? '')}
          aria-label={`Choose a ${kind}`}
          data-testid={`banner-${kind}`}
        >
          <option value="">Choose…</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
        {kind === 'campaign' && <p className="bna__hint">It shows only while the campaign is live.</p>}
      </>
    );
  };
  const picker =
    slide.target === 'product' ? (
      <ProductPick shop={shop} value={slide.target_id} onPick={(p) => choose('product', p.id, p.name)} />
    ) : slide.target === 'brand' || slide.target === 'category' || slide.target === 'campaign' ? (
      list(slide.target)
    ) : null;

  const check = (label: string, on: boolean, change: (v: boolean) => void) => (
    <label className="bna__check">
      <input type="checkbox" checked={on} onChange={(e) => change(e.target.checked)} />
      {label}
    </label>
  );

  return (
    <div className="bna__edit">
      <div className="bna__head">
        <h3 className="admin-panel__title">{isNew ? 'New banner' : 'Edit banner'}</h3>
      </div>
      <div className="bna__preview" data-testid="banner-preview">
        <BannerFace slide={slide} line={line} />
      </div>

      <h4>What is it for?</h4>
      <div className="bna__chips">
        {PURPOSES.map(([id, label]) => (
          <button key={id} type="button" className={purpose === id ? 'is-on' : undefined} aria-pressed={purpose === id} onClick={() => setPurpose(id)} data-testid={`banner-for-${id}`}>
            {label}
          </button>
        ))}
      </div>

      {slide.kind === 'made' ? (
        <>
          <h4>{PURPOSES.find(([id]) => id === purpose)?.[1]}</h4>
          {picker ?? <ProductPick shop={shop} value="" onPick={(p) => choose('product', p.id, p.name)} />}

          {(photos.length > 0 || slide.image_url) && (
            <>
              <h4>Photo</h4>
              <div className="bna__photos">
                {slide.image_url && !photos.some((p) => p.full === slide.image_url) && (
                  <button type="button" className="is-on" aria-label="Your photo">
                    <img src={slide.image_url} alt="" />
                  </button>
                )}
                {photos.map((p, i) => (
                  <button key={p.full} type="button" className={p.full === slide.image_url ? 'is-on' : undefined} onClick={() => patch({ image_url: p.full })} aria-label={`Photo ${i + 1}`}>
                    <img loading="lazy" src={p.small} alt="" />
                  </button>
                ))}
                <button type="button" className="bna__add" onClick={() => fileRef.current?.click()} disabled={uploading} aria-label="Add another photo">
                  {uploading ? <span className="spinner" aria-hidden="true" /> : '+'}
                </button>
              </div>
              <div className="bna__two">
                <div>
                  <h4>Colour</h4>
                  <div className="bna__colours">
                    {colours.map((c) => (
                      <button key={c} type="button" className={c === slide.colour ? 'is-on' : undefined} style={{ background: c }} onClick={() => patch({ colour: c })} aria-label={`Colour ${c}`} aria-pressed={c === slide.colour} />
                    ))}
                  </div>
                </div>
                <div>
                  <h4>Photo side</h4>
                  <div className="bna__chips">
                    {(['right', 'left'] as const).map((side) => (
                      <button key={side} type="button" className={slide.side === side ? 'is-on' : undefined} aria-pressed={slide.side === side} onClick={() => patch({ side })}>
                        {side === 'right' ? 'Right' : 'Left'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}
        </>
      ) : (
        <>
          <h4>Your picture</h4>
          <button type="button" className="bna__upload" onClick={() => fileRef.current?.click()} disabled={uploading} data-testid="banner-upload">
            {uploading ? <span className="spinner" aria-hidden="true" /> : slide.image_url ? 'Change the picture' : 'Choose a picture'}
          </button>
          <p className="bna__hint">
            Best size {PICTURE_SIZE.width} × {PICTURE_SIZE.height}. A long picture (like 1200 × 480) gets a lower banner. Keep words in the middle.
          </p>
          <h4>What does it open?</h4>
          <select
            className="form-input form-select"
            value={slide.target}
            onChange={(e) => patch({ target: PICTURE_OPENS.find(([id]) => id === e.target.value)?.[0] ?? 'shop', target_id: '' })}
            aria-label="What does it open?"
          >
            {PICTURE_OPENS.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
          {picker && <div className="bna__sub">{picker}</div>}
          {slide.target === 'url' && (
            <input className="form-input bna__sub" type="url" placeholder="https://…" value={slide.target_id} onChange={(e) => patch({ target_id: e.target.value })} aria-label="Link" />
          )}
          <div className="bna__checks">
            {check('Write words on the picture', slide.show_words, (show_words) => patch({ show_words }))}
            {check('Show the arrow', slide.show_arrow, (show_arrow) => patch({ show_arrow }))}
          </div>
        </>
      )}
      <input ref={fileRef} type="file" accept={IMAGE_ACCEPT} className="visually-hidden" onChange={(e) => void upload(e)} tabIndex={-1} aria-label="Banner picture" />

      <h4>{slide.kind === 'made' || slide.show_words ? 'Words on it' : 'Name (only you see it)'}</h4>
      <input className="form-input" type="text" maxLength={TITLE_MAX} placeholder="Short and simple" value={slide.title} onChange={(e) => patch({ title: e.target.value })} aria-label="Words on it" data-testid="banner-title" />
      {(slide.kind === 'made' || slide.show_words) && (
        <>
          <h4>Small line</h4>
          <input className="form-input" type="text" maxLength={LINE_MAX} placeholder={auto !== '' ? `${auto} (by itself)` : 'You can leave it empty'} value={slide.line} onChange={(e) => patch({ line: e.target.value })} aria-label="Small line" />
        </>
      )}

      <h4>Show it</h4>
      <div className="bna__two">
        <label className="bna__day">
          From
          <input className="form-input" type="date" value={slide.starts_on} onChange={(e) => patch({ starts_on: e.target.value })} />
        </label>
        <label className="bna__day">
          Last day
          <input className="form-input" type="date" min={slide.starts_on || dhakaToday()} value={slide.ends_on} onChange={(e) => patch({ ends_on: e.target.value })} data-testid="banner-ends" />
        </label>
      </div>
      <p className="bna__hint">Leave them empty to show it from today with no end.</p>

      <button type="button" className="bna__save" onClick={() => void save()} disabled={saving || uploading} data-testid="banner-save">
        {saving ? <span className="spinner" aria-hidden="true" /> : 'Save'}
      </button>
      <div className="bna__foot">
        <button type="button" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
        {onDelete && (
          <button type="button" className="is-red" onClick={onDelete} disabled={saving} data-testid="banner-delete">
            Delete
          </button>
        )}
      </div>
    </div>
  );
}
