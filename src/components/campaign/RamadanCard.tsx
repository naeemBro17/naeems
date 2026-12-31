import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Left } from './useCountdown';
import type { CampaignCardData } from './CampaignCard';
import { SeasonDrift } from './SeasonBackdrop';
import { ArrowIcon, RealMoon, SeasonHero, SeasonTimer } from './SeasonParts';

/** The crescent (product tag, Home strip). */
export function CrescentIcon({ size = 10, color = 'currentColor' }: { size?: number; color?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      <path d="M15 3 A10 10 0 1 0 21 17 A8 8 0 1 1 15 3 Z" fill={color} />
    </svg>
  );
}

function RamadanScene() {
  return (
    <>
      <RealMoon className="ssn-moon" />
      <span className="ssn-star ssn-star--1" aria-hidden="true" />
      <span className="ssn-star ssn-star--2" aria-hidden="true" />
      <span className="ssn-star ssn-star--3" aria-hidden="true" />
    </>
  );
}

function RamadanBody({ left }: { left: Left }) {
  return (
    <>
      <span className="ssn-art" aria-hidden="true" />
      <RamadanScene />
      <SeasonDrift season="ramadan" kind="card" />
      <span className="ssn-txt">
        <span className="ssn-eyebrow">RAMADAN KAREEM</span>
        <span className="ssn-headline">Calm, hydrated skin all Ramadan</span>
        <span className="ssn-sub">Authentic essentials at special Ramadan prices, for the holy month only.</span>
        <span className="ssn-ends">OFFER ENDS IN</span>
        <SeasonTimer left={left} />
        <span className="ssn-cta">
          Shop Ramadan
          <ArrowIcon />
        </span>
      </span>
    </>
  );
}

export function RamadanHomeCard({ campaign, left }: { campaign: CampaignCardData; left: Left }) {
  return (
    <Link to={`/campaign/${campaign.slug}`} className="ssn ssn--ramadan ssn-card" data-testid="campaign-card" data-style="ramadan" aria-label={`${campaign.name}, Shop Ramadan`}>
      <RamadanBody left={left} />
    </Link>
  );
}

export function RamadanPreviewCard({ left }: { left: Left }) {
  return (
    <div className="ssn ssn--ramadan ssn-card" data-testid="campaign-preview" aria-hidden="true">
      <RamadanBody left={left} />
    </div>
  );
}

export function RamadanHero({ campaign, left, back }: { campaign: CampaignCardData; left: Left; back?: ReactNode }) {
  return <SeasonHero season="ramadan" name={campaign.name} line="Hand-picked, 100% authentic essentials for the holy month." left={left} back={back} scene={<RamadanScene />} />;
}
