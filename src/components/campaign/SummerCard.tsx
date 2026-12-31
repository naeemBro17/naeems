import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Left } from './useCountdown';
import type { CampaignCardData } from './CampaignCard';
import { SeasonDrift } from './SeasonBackdrop';
import { ArrowIcon, SeasonHero, SeasonTimer } from './SeasonParts';

/** A small sun (product tag, Home strip, bottom bar). */
export function SunIcon({ size = 10, color = 'currentColor' }: { size?: number; color?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="5" fill={color} />
      <g stroke={color} strokeWidth="2.4" strokeLinecap="round">
        <path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3M4.6 4.6l2.1 2.1M17.3 17.3l2.1 2.1M4.6 19.4l2.1-2.1M17.3 6.7l2.1-2.1" />
      </g>
    </svg>
  );
}

/** The shadow of a palm leaf over the pool, swaying slowly. */
function PalmShadow() {
  const leaves = Array.from({ length: 17 }, (_, i) => {
    const t = i / 16;
    const x = 10 + t * 170;
    const y = 96 - Math.sin(t * 2.2) * 46;
    const len = 26 + Math.sin(Math.PI * Math.min(1, t * 0.92 + 0.12)) * 44;
    return { x, y, len, a: 58 - t * 34 };
  });
  return (
    <svg className="ssn-palm" viewBox="0 0 220 190" aria-hidden="true" focusable="false">
      <path d="M0 104C60 48 130 38 196 66" fill="none" stroke="#023A4C" strokeWidth="3.4" strokeLinecap="round" />
      {leaves.map((l, i) => (
        <g key={i} fill="#023A4C">
          <path transform={`translate(${l.x} ${l.y}) rotate(${l.a})`} d={`M0 0Q${l.len * 0.45} 8 ${l.len} 0Q${l.len * 0.45} -4 0 0Z`} />
          <path transform={`translate(${l.x} ${l.y}) rotate(${-l.a - 6})`} d={`M0 0Q${l.len * 0.4} -7 ${l.len * 0.86} 0Q${l.len * 0.4} 4 0 0Z`} />
        </g>
      ))}
    </svg>
  );
}

function SummerBody({ left }: { left: Left }) {
  return (
    <>
      <span className="ssn-art" aria-hidden="true" />
      <PalmShadow />
      <SeasonDrift season="summer" kind="card" />
      <span className="ssn-txt">
        <span className="ssn-eyebrow">SUMMER SHIELD</span>
        <span className="ssn-headline">Made for the Bangladesh sun</span>
        <span className="ssn-sub">Authentic sunscreens and summer essentials at their best prices of the season.</span>
        <span className="ssn-ends">OFFER ENDS IN</span>
        <SeasonTimer left={left} />
        <span className="ssn-cta">
          Shop Summer
          <ArrowIcon />
        </span>
      </span>
    </>
  );
}

export function SummerHomeCard({ campaign, left }: { campaign: CampaignCardData; left: Left }) {
  return (
    <Link to={`/campaign/${campaign.slug}`} className="ssn ssn--summer ssn-card" data-testid="campaign-card" data-style="summer" aria-label={`${campaign.name}, Shop Summer`}>
      <SummerBody left={left} />
    </Link>
  );
}

export function SummerPreviewCard({ left }: { left: Left }) {
  return (
    <div className="ssn ssn--summer ssn-card" data-testid="campaign-preview" aria-hidden="true">
      <SummerBody left={left} />
    </div>
  );
}

export function SummerHero({ campaign, left, back }: { campaign: CampaignCardData; left: Left; back?: ReactNode }) {
  return <SeasonHero season="summer" name={campaign.name} line="Hand-picked, 100% authentic sun care for long, bright days." left={left} back={back} scene={<PalmShadow />} />;
}
