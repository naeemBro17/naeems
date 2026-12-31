import { useState, type CSSProperties } from 'react';
import type { BannerSlide } from '../../types';

/** A picture this close to the banner's own shape fills it; any other shape
 *  is shown whole on a blurred copy of itself, so nothing is ever cut. */
const SHAPE = 318 / 206;
const CLOSE_ENOUGH = 0.12;

function Arrow() {
  return (
    <i className="bnr__go" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 12h14M13 6l6 6-6 6" />
      </svg>
    </i>
  );
}

function OwnPicture({ src, first }: { src: string; first: boolean }) {
  const [whole, setWhole] = useState(false);
  return (
    <>
      {whole && <img className="bnr__blur" src={src} alt="" aria-hidden="true" />}
      <img
        className={`hero-banner__image bnr__own${whole ? ' bnr__own--whole' : ''}`}
        loading={first ? 'eager' : 'lazy'}
        fetchPriority={first ? 'high' : undefined}
        src={src}
        alt=""
        onLoad={(e) => {
          const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
          if (w > 0 && h > 0) setWhole(Math.abs(w / h / SHAPE - 1) > CLOSE_ENOUGH);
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
  return (
    <span
      className={`bnr bnr--${slide.kind === 'picture' ? 'picture' : slide.side}${src ? '' : ' bnr--plain'}${slide.kind === 'picture' && words ? ' bnr--shade' : ''}`}
      style={{ '--bnr': slide.colour } as CSSProperties}
    >
      {src &&
        (slide.kind === 'picture' ? (
          <OwnPicture key={src} src={src} first={first} />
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
