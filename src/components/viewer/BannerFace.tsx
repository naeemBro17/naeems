import { useState, type CSSProperties } from 'react';
import type { BannerSlide } from '../../types';

/** The banner's own shape on a phone. */
const SHAPE = 318 / 206;
const CLOSE_ENOUGH = 0.12;
/** Fix 177: a long picture (the old banners, about 1200 x 480) gets a lower
 *  card of its own shape instead of bars above and below. All long ones get
 *  the same height, so a row of them stays even. */
const LONG = 1.8;
const LONG_SHAPE = 2.5;
const VERY_LONG = 3.1;

type Fit = { kind: 'fill' } | { kind: 'long'; shape: number } | { kind: 'whole' };

export function pictureFit(width: number, height: number): Fit {
  const ratio = width / height;
  if (!Number.isFinite(ratio) || ratio <= 0) return { kind: 'fill' };
  if (ratio > VERY_LONG) return { kind: 'long', shape: ratio };
  if (ratio > LONG) return { kind: 'long', shape: LONG_SHAPE };
  // A little wider than the card: the sides lose a thin strip.
  if (ratio >= SHAPE * (1 - CLOSE_ENOUGH)) return { kind: 'fill' };
  return { kind: 'whole' };
}

/** The picture's shape from last time, so its card has the right height
 *  before the picture is here. Only a convenience: may be missing. */
const MEMORY = 'nph_banner_shapes';
function readShapes(): Record<string, number> {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(MEMORY) ?? '{}');
    return typeof data === 'object' && data !== null ? (data as Record<string, number>) : {};
  } catch {
    return {};
  }
}
function rememberShape(src: string, ratio: number): void {
  const now = readShapes();
  if (now[src] === ratio) return;
  try {
    // Only the last 20: old banners go by themselves.
    const kept = Object.entries(now).filter(([key]) => key !== src).slice(-19);
    localStorage.setItem(MEMORY, JSON.stringify(Object.fromEntries([...kept, [src, ratio]])));
  } catch {
    // Private window: the card takes its height when the picture arrives.
  }
}

function Arrow() {
  return (
    <i className="bnr__go" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 12h14M13 6l6 6-6 6" />
      </svg>
    </i>
  );
}

function OwnPicture({ src, first, fit, onShape }: { src: string; first: boolean; fit: Fit; onShape: (ratio: number) => void }) {
  return (
    <>
      {fit.kind === 'whole' && <img className="bnr__blur" loading="lazy" src={src} alt="" aria-hidden="true" />}
      <img
        className={`hero-banner__image bnr__own${fit.kind === 'whole' ? ' bnr__own--whole' : ''}`}
        loading={first ? 'eager' : 'lazy'}
        fetchPriority={first ? 'high' : undefined}
        src={src}
        alt=""
        onLoad={(e) => {
          const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
          if (w > 0 && h > 0) onShape(w / h);
        }}
      />
    </>
  );
}

/**
 * Fix 174: how one banner looks: the very same piece on Home, in the admin's
 * list and in the preview while making one. Words and arrow on one side, the
 * photo on the other, in a colour of the photo.
 */
export function BannerFace({ slide, line, photo, first = false }: { slide: BannerSlide; line: string; photo?: string | null; first?: boolean }) {
  const src = photo ?? slide.image_url;
  const words = slide.kind === 'made' || slide.show_words;
  const own = slide.kind === 'picture' ? src : null;
  const [seen, setSeen] = useState<{ src: string; ratio: number } | null>(null);
  const ratio = own ? (seen?.src === own ? seen.ratio : readShapes()[own]) : undefined;
  const fit: Fit = ratio !== undefined ? pictureFit(ratio, 1) : { kind: 'fill' };
  return (
    <span
      className={`bnr bnr--${slide.kind === 'picture' ? 'picture' : slide.side}${src ? '' : ' bnr--plain'}${slide.kind === 'picture' && words ? ' bnr--shade' : ''}${fit.kind === 'long' ? ' bnr--long' : ''}`}
      style={{ '--bnr': slide.colour, ...(fit.kind === 'long' ? { '--bnr-shape': fit.shape } : {}) } as CSSProperties}
    >
      {src &&
        (slide.kind === 'picture' ? (
          <OwnPicture
            key={src}
            src={src}
            first={first}
            fit={fit}
            onShape={(shape) => {
              rememberShape(src, shape);
              setSeen({ src, ratio: shape });
            }}
          />
        ) : (
          <img className="hero-banner__image bnr__photo" loading={first ? 'eager' : 'lazy'} fetchPriority={first ? 'high' : undefined} src={src} alt="" />
        ))}
      {(words || slide.show_arrow) && (
        <span className="bnr__text">
          {words && slide.title !== '' && <b>{slide.title}</b>}
          {words && line !== '' && <span>{line}</span>}
          {slide.show_arrow && <Arrow />}
        </span>
      )}
    </span>
  );
}
