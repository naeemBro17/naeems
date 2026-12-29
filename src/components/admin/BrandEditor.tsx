import { useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { BRAND_SLUG_PATTERN, brandSlugify } from '../../lib/brands';
import { checkMediaFile, saveBrand, uploadBrandMedia, uploadBrandVideo, type MediaKind } from '../../lib/brandAdmin';
import { extractYouTubeId } from '../../lib/youtube';
import { formatDhakaTime } from '../../lib/staff';
import { AdminIcon } from './ui/AdminIcon';
import { BrandLogoImage, brandCardStyle, useBrandLogo } from '../viewer/BrandLogo';
import type { Brand } from '../../types';
import { FileDropArea } from './FileDropArea';
import '../../styles/fix166.css';

interface BrandEditorProps {
  /** null = a new brand. */
  brand: Brand | null;
  nextOrder: number;
  productCount: number;
  onSaved: (brand: Brand) => void | Promise<void>;
  onCancel: () => void;
  onDelete: () => void;
}

type VideoSource = 'upload' | 'youtube';

interface FormState {
  name: string;
  slug: string;
  logo_url: string | null;
  logo_dark_url: string | null;
  banner_image_url: string | null;
  banner_video_url: string | null;
  banner_youtube_url: string;
  show_on_home: boolean;
}

function initialState(brand: Brand | null): FormState {
  return {
    name: brand?.name ?? '',
    slug: brand?.slug ?? '',
    logo_url: brand?.logo_url ?? null,
    logo_dark_url: brand?.logo_dark_url ?? null,
    banner_image_url: brand?.banner_image_url ?? null,
    banner_video_url: brand?.banner_video_url ?? null,
    banner_youtube_url: brand?.banner_youtube_url ?? '',
    show_on_home: brand?.show_on_home ?? false,
  };
}

/** One preview card — the shop's own brand card, logo rule and clean-up
 *  (BrandLogo.tsx), so it shows exactly what customers will see. */
function PreviewCard({
  label,
  logo,
  logoDark,
  theme,
  testId,
}: {
  label: string;
  logo: string | null;
  logoDark: string | null;
  theme: 'light' | 'dark';
  testId: string;
}) {
  const view = useBrandLogo({ logo_url: logo, logo_dark_url: logoDark }, theme);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showLogo = view.src !== null && view.src !== failedSrc;
  return (
    <span
      className={`brand-card brand-card--${view.tone} adm-brand-preview__card adm-brand-preview__card--on-${theme}`}
      style={brandCardStyle(view)}
      data-testid={testId}
    >
      {showLogo ? (
        <BrandLogoImage view={view} className="brand-card__logo" width={160} height={80} onError={() => setFailedSrc(view.src)} />
      ) : (
        <span className="brand-card__name">{label}</span>
      )}
    </span>
  );
}

function MediaField({
  kind,
  label,
  value,
  onChange,
  onVideoStill,
  preview,
  fallback,
  empty,
  testId,
}: {
  kind: MediaKind;
  label: string;
  value: string | null;
  onChange: (url: string | null) => void;
  /** Video only (Batch 40): the still picture to show when the chosen video
   *  could not be made small. */
  onVideoStill?: (url: string) => void;
  /** Fix 166: what the box shows when it has a file (logos: the shop's own card). */
  preview?: ReactNode;
  /** Fix 166: shown in the empty box instead of "Add …" (the dark logo
   *  falls back to the light one: the real result, with a small note). */
  fallback?: { view: ReactNode; note: string } | null;
  empty: { title: string; small: string };
  testId: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; warn: boolean } | null>(null);

  const choose = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void chooseFile(file);
  };

  // Fix 149: a chosen, dropped or tapped-in file all end here.
  const chooseFile = async (file: File) => {
    const problem = checkMediaFile(kind, file);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setNote(null);
    setBusy(true);
    try {
      if (kind === 'video') {
        setProgress(0);
        const result = await uploadBrandVideo(file, setProgress);
        if (result.videoUrl) onChange(result.videoUrl);
        if (result.stillUrl) onVideoStill?.(result.stillUrl);
        setNote(result.note);
      } else {
        onChange(await uploadBrandMedia(kind, file));
      }
    } catch (err) {
      console.error('Brand upload failed:', err);
      setError('Could not upload. Please try again.');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const isVideo = kind === 'video';
  const accept = isVideo ? 'video/mp4,video/webm' : 'image/png,image/jpeg,image/webp,image/avif,.avif';

  return (
    <div className="form-field adm-media-field n66-md2" data-kind={kind}>
      <FileDropArea accept={accept} disabled={busy} onFiles={(files) => void chooseFile(files[0])} label={`Upload ${label.toLowerCase()}`}>
        <div className={`adm-media-field__box adm-media-field__box--${kind} n66-pic`}>
          {value ? (
            isVideo ? (
              <video className="adm-media-field__preview" src={value} muted loop autoPlay playsInline preload="metadata" aria-label={label} />
            ) : (
              (preview ?? <img className="adm-media-field__preview" src={value} alt={label} data-testid={`${testId}-img`} />)
            )
          ) : fallback ? (
            fallback.view
          ) : (
            <span className="adm-media-field__empty n66-emp">
              {empty.title}
              <small>{empty.small}</small>
            </span>
          )}
          {busy && (
            <span className="adm-media-field__busy" role="status" aria-label={progress === null ? 'Uploading' : 'Making the video smaller'}>
              <span className="spinner" aria-hidden="true" />
              {progress !== null && (
                <span className="adm-media-field__progress" data-testid={`${testId}-progress`}>
                  Making it smaller… {Math.round(progress * 100)}%
                </span>
              )}
            </span>
          )}
        </div>
      </FileDropArea>
      <div className="adm-media-field__actions n66-cp2">
        <span className="n66-cp2__name">{label}</span>
        {!value && fallback && <small className="n66-cp2__note">{fallback.note}</small>}
        <span className="n66-cp2__sp" />
        <button type="button" className="n66-b1" disabled={busy} onClick={() => inputRef.current?.click()}>
          {value ? 'Replace' : 'Upload'}
        </button>
        {value && (
          <button type="button" className="n66-b1 n66-b1--x" disabled={busy} onClick={() => onChange(null)} aria-label="Remove">
            <AdminIcon name="close" className="adm-icon--sm" />
          </button>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="visually-hidden"
        onChange={choose}
        aria-label={label}
        data-testid={`${testId}-input`}
      />
      {note && (
        <p className={note.warn ? 'form-error' : 'form-helper'} role="status" data-testid={`${testId}-size-note`}>
          {note.text}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** "5 products · Updated by naeem, 2 Oct 2026" (phone: only the products). */
export function brandEditorMeta(brand: Brand | null, productCount: number): ReactNode {
  if (!brand) return null;
  const updated = brand.updated_by && brand.updated_by !== 'system' ? `Updated by ${brand.updated_by}, ${formatDhakaTime(brand.updated_at)}` : null;
  return (
    <span className="n66-mh__m" data-testid="brand-editor-meta">
      {productCountText(productCount)}
      {updated && <span className="n66-mh__upd"> · {updated}</span>}
    </span>
  );
}

const productCountText = (n: number) => `${n} product${n === 1 ? '' : 's'}`;

/**
 * Add / edit one brand (Batch 26 Part 2). Pictures upload as soon as
 * they're chosen (logos are trimmed and resized in the browser first);
 * nothing is saved to the brand until Save. Fix 166: the approved new
 * layout: the preview IS the upload box (the shop's own card for logos).
 */
export function BrandEditor({ brand, nextOrder, productCount, onSaved, onCancel, onDelete }: BrandEditorProps) {
  const [form, setForm] = useState<FormState>(() => initialState(brand));
  // A new brand's link follows its name until someone edits the link.
  const [slugTouched, setSlugTouched] = useState(brand !== null);
  const [videoSource, setVideoSource] = useState<VideoSource>(
    brand?.banner_youtube_url && !brand.banner_video_url ? 'youtube' : 'upload'
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));

  const slug = slugTouched ? form.slug : brandSlugify(form.name);
  const slugOk = BRAND_SLUG_PATTERN.test(slug);
  const youtubeOk = form.banner_youtube_url.trim() === '' || extractYouTubeId(form.banner_youtube_url) !== null;
  const nameOk = form.name.trim().length > 0 && form.name.trim().length <= 60;
  const label = form.name.trim() || 'Brand';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!nameOk) {
      setError('Type the brand name.');
      return;
    }
    if (!slugOk) {
      setError('The link may only have small letters, numbers and single dashes, e.g. la-roche-posay.');
      return;
    }
    if (videoSource === 'youtube' && !youtubeOk) {
      setError('That is not a YouTube link.');
      return;
    }
    setError(null);
    setSaving(true);
    const result = await saveBrand(
      brand?.id ?? null,
      {
        name: form.name.trim(),
        slug,
        logo_url: form.logo_url,
        logo_dark_url: form.logo_dark_url,
        banner_image_url: form.banner_image_url,
        banner_video_url: videoSource === 'upload' ? form.banner_video_url : null,
        banner_youtube_url: videoSource === 'youtube' && form.banner_youtube_url.trim() !== '' ? form.banner_youtube_url.trim() : null,
        show_on_home: form.show_on_home,
      },
      nextOrder
    );
    setSaving(false);
    if (result.error || !result.brand) {
      setError(result.error ?? 'Could not save the brand.');
      return;
    }
    await onSaved(result.brand);
  };

  const lightCard = <PreviewCard label={label} logo={form.logo_url} logoDark={form.logo_dark_url} theme="light" testId="logo-preview-light" />;
  const darkCard = <PreviewCard label={label} logo={form.logo_url} logoDark={form.logo_dark_url} theme="dark" testId="logo-preview-dark" />;
  const deleteButton = brand && (
    <button type="button" className="n66-del" onClick={onDelete}>
      Delete brand
    </button>
  );

  return (
    <form className="form adm-brand-form n66 n66-brand" onSubmit={(e) => void submit(e)} noValidate>
      <div className="n66-mb0">
        <div className="n66-r3">
          <div className="form-field n66-r3__name">
            <label className="form-label" htmlFor="bf-name">
              Name <span className="form-required" aria-hidden="true">*</span>
            </label>
            <input
              id="bf-name"
              className="form-input"
              value={form.name}
              maxLength={60}
              onChange={(e) => set('name', e.target.value)}
              placeholder="Brand name"
              required
            />
            {brand && productCount > 0 && form.name.trim() !== brand.name && (
              <p className="form-helper" data-testid="brand-name-note">
                The new name shows on all {productCountText(productCount)}.
              </p>
            )}
          </div>

          <div className="form-field n66-r3__link">
            <label className="form-label" htmlFor="bf-slug">
              Link
            </label>
            <div className={`n66-linkf${slugOk ? '' : ' n66-linkf--bad'}`}>
              <span className="n66-dim" data-testid="brand-link-preview">
                {window.location.host}/brand/
              </span>
              <input
                id="bf-slug"
                className="n66-linkf__in"
                value={slug}
                maxLength={80}
                onChange={(e) => {
                  setSlugTouched(true);
                  set('slug', e.target.value.toLowerCase().replace(/\s+/g, '-'));
                }}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
              />
            </div>
            {brand && slug !== brand.slug && (
              <p className="form-helper" data-testid="brand-link-note">
                Links people already shared will stop working.
              </p>
            )}
          </div>

          <div className="form-field n66-r3__home">
            <span className="form-label" id="bf-home-label">
              Shop by Brand row
            </span>
            <div className="n66-sw0">
              <span className="n66-long">Show on Home</span>
              <span className="n66-short">On Home</span>
              <button
                type="button"
                role="switch"
                aria-checked={form.show_on_home}
                aria-label="Show on home"
                className={`adm-switch${form.show_on_home ? ' adm-switch--on' : ''}`}
                onClick={() => set('show_on_home', !form.show_on_home)}
              >
                <span className="adm-switch__thumb" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        <div className="n66-tt">
          <h3>Logo</h3>
          <span className="n66-long">Exactly how customers see it. The dark one is optional: use a white version.</span>
          <span className="n66-short">How customers see it</span>
        </div>
        <div className="n66-pp">
          <MediaField
            kind="logo"
            label="Light"
            value={form.logo_url}
            onChange={(url) => set('logo_url', url)}
            preview={<span data-testid="brand-logo-img">{lightCard}</span>}
            empty={{ title: 'Add logo', small: 'PNG, JPG or WebP' }}
            testId="brand-logo"
          />
          <MediaField
            kind="logo-dark"
            label="Dark"
            value={form.logo_dark_url}
            onChange={(url) => set('logo_dark_url', url)}
            preview={darkCard}
            fallback={form.logo_url ? { view: darkCard, note: 'Using the light logo' } : null}
            empty={{ title: 'Optional', small: 'A white version of the logo' }}
            testId="brand-logo-dark"
          />
        </div>

        <div className="n66-tt n66-tt--seg">
          <h3>Top of the brand page</h3>
          <span className="n66-long">Wide picture, and an optional clip of 5 to 20 seconds</span>
          <div className="n66-segm n66-segm--sm" role="radiogroup" aria-label="Video source">
            <button type="button" role="radio" aria-checked={videoSource === 'upload'} className={videoSource === 'upload' ? 'n66-on' : undefined} onClick={() => setVideoSource('upload')}>
              File
            </button>
            <button type="button" role="radio" aria-checked={videoSource === 'youtube'} className={videoSource === 'youtube' ? 'n66-on' : undefined} onClick={() => setVideoSource('youtube')}>
              YouTube
            </button>
          </div>
        </div>
        <div className="n66-pp">
          <MediaField
            kind="banner"
            label="Picture"
            value={form.banner_image_url}
            onChange={(url) => set('banner_image_url', url)}
            empty={{ title: 'Add picture', small: 'Wide works best' }}
            testId="brand-banner"
          />
          {videoSource === 'upload' ? (
            <MediaField
              kind="video"
              label="Video"
              value={form.banner_video_url}
              onChange={(url) => set('banner_video_url', url)}
              onVideoStill={(url) => {
                if (!form.banner_image_url) set('banner_image_url', url);
              }}
              empty={{ title: 'Optional', small: '5 to 20 seconds, no sound' }}
              testId="brand-video"
            />
          ) : (
            <div className="form-field n66-md2 n66-yt">
              <div className="n66-pic n66-yt__box">
                <label className="form-label" htmlFor="bf-youtube">
                  YouTube link
                </label>
                <input
                  id="bf-youtube"
                  className={`form-input${youtubeOk ? '' : ' form-input--error'}`}
                  value={form.banner_youtube_url}
                  onChange={(e) => set('banner_youtube_url', e.target.value)}
                  placeholder="https://youtu.be/…"
                  inputMode="url"
                />
                {!youtubeOk && (
                  <p className="form-error" role="alert">
                    That is not a YouTube link.
                  </p>
                )}
              </div>
              <div className="n66-cp2">
                <span className="n66-cp2__name">Video</span>
              </div>
            </div>
          )}
        </div>

        <div className="n66-del-phone">{deleteButton}</div>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>

      <div className="adm-brand-form__footer n66-mf">
        <span className="n66-del-pc">{deleteButton}</span>
        <span className="n66-cp2__sp" />
        <button type="button" className="n66-btn n66-mf__btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="n66-btn n66-btn--pri n66-mf__btn" disabled={saving}>
          {saving ? <span className="spinner" aria-hidden="true" /> : brand ? 'Save' : 'Add brand'}
        </button>
      </div>
    </form>
  );
}
