import { Link } from 'react-router-dom';
import { two, type Left } from './useCountdown';
import type { CampaignCardData } from './CampaignCard';
import { splitWinterName } from '../../lib/winterName';
import '../../styles/fix74-5.css';

/** Fix 74.5: the model picture (in public/, served by Vercel, not Supabase). */
export const WINTER_GIRL = '/campaign/winter-girl.webp';

/** left %, size px, opacity, fall seconds, start delay seconds, dot (a snow ball) or a flake. */
type Flake = { left: number; size: number; opacity: number; dur: number; delay: number; dot: boolean };

const CARD_FLAKES: Flake[] = [
  { left: 50, size: 24, opacity: 0.55, dur: 9, delay: 0, dot: false },
  { left: 42, size: 16, opacity: 0.6, dur: 11, delay: -4, dot: false },
  { left: 88, size: 16, opacity: 0.7, dur: 8, delay: -2, dot: false },
  { left: 63, size: 20, opacity: 0.45, dur: 12, delay: -7, dot: false },
  { left: 30, size: 12, opacity: 0.6, dur: 10, delay: -5, dot: false },
  { left: 94, size: 13, opacity: 0.6, dur: 9, delay: -6, dot: false },
  { left: 48, size: 6, opacity: 1, dur: 6, delay: -1, dot: true },
  { left: 70, size: 5, opacity: 1, dur: 7, delay: -3, dot: true },
  { left: 36, size: 4, opacity: 1, dur: 5, delay: -2, dot: true },
  { left: 82, size: 7, opacity: 1, dur: 8, delay: -5, dot: true },
];

const POP_FLAKES: Flake[] = [
  { left: 8, size: 34, opacity: 0.9, dur: 10, delay: 0, dot: false },
  { left: 84, size: 26, opacity: 0.8, dur: 12, delay: -5, dot: false },
  { left: 4, size: 44, opacity: 0.95, dur: 14, delay: -8, dot: false },
  { left: 82, size: 40, opacity: 0.9, dur: 13, delay: -3, dot: false },
  { left: 74, size: 18, opacity: 0.7, dur: 9, delay: -6, dot: false },
  { left: 15, size: 22, opacity: 0.7, dur: 11, delay: -2, dot: false },
  { left: 47, size: 30, opacity: 0.85, dur: 15, delay: -10, dot: false },
  { left: 90, size: 20, opacity: 0.7, dur: 10, delay: -9, dot: false },
  { left: 27, size: 16, opacity: 0.6, dur: 12, delay: -4, dot: false },
  { left: 18, size: 10, opacity: 1, dur: 8, delay: -1, dot: true },
  { left: 86, size: 12, opacity: 1, dur: 9, delay: -4, dot: true },
  { left: 10, size: 8, opacity: 1, dur: 7, delay: -6, dot: true },
  { left: 64, size: 11, opacity: 1, dur: 10, delay: -2, dot: true },
  { left: 37, size: 9, opacity: 1, dur: 8, delay: -7, dot: true },
];

function FlakeIcon() {
  return (
    <svg viewBox="-12 -12 24 24" aria-hidden="true">
      <g stroke="#fff" strokeWidth="1.6" strokeLinecap="round" fill="none">
        {[0, 60, 120].map((r) => (
          <path key={r} transform={`rotate(${r})`} d="M0-11V11M0-7l-3-3M0-7l3-3M0 7l-3 3M0 7l3 3" />
        ))}
      </g>
    </svg>
  );
}

/** Falling snow (only transform and opacity animate; still for reduced motion). */
export function WinterSnow({ kind }: { kind: 'card' | 'pop' }) {
  const flakes = kind === 'card' ? CARD_FLAKES : POP_FLAKES;
  return (
    <span className={`wf-snow wf-snow--${kind}`} aria-hidden="true">
      {flakes.map((f, i) => (
        <span
          key={i}
          className={f.dot ? 'wf-flake wf-flake--dot' : 'wf-flake'}
          style={{ left: `${f.left}%`, width: f.size, height: f.size, opacity: f.opacity, animationDuration: `${f.dur}s`, animationDelay: `${f.delay}s` }}
        >
          {!f.dot && <FlakeIcon />}
        </span>
      ))}
    </span>
  );
}

export function WinterIcicles() {
  return (
    <svg className="wf-ice" viewBox="0 0 420 22" preserveAspectRatio="none" aria-hidden="true">
      <path
        fill="#eaf6fd"
        d="M0 0H420V4L408 4 405 16 402 4 370 4 367 11 364 4 320 4 317 19 314 4 270 4 267 10 264 4 220 4 217 15 214 4 170 4 167 12 164 4 120 4 117 18 114 4 70 4 67 10 64 4 30 4 27 15 24 4 0 4Z"
      />
    </svg>
  );
}

function WinterBody({ campaign, headline, left }: { campaign: CampaignCardData; headline: string; left: Left }) {
  const { big, kicker } = splitWinterName(campaign.name);
  const boxes: [string, string][] = [
    [two(left.d), 'DAYS'],
    [two(left.h), 'HRS'],
    [two(left.m), 'MIN'],
    [two(left.s), 'SEC'],
  ];
  return (
    <>
      <span className="wf-frost" aria-hidden="true" />
      <WinterIcicles />
      <WinterSnow kind="card" />
      <img className="wf-girl" src={WINTER_GIRL} alt="" width={560} height={520} decoding="async" />
      <span className="wf-txt">
        {kicker && <span className="wf-kick">{kicker}</span>}
        <span className={big.length > 6 ? 'wf-big wf-big--long' : 'wf-big'}>
          {big}
          <span className="wf-shine" aria-hidden="true">
            {big}
          </span>
        </span>
        {headline && <span className="wf-off">{headline}</span>}
        <span className="wf-tm" role="timer" aria-label={`Ends in ${left.d} days ${left.h} hours ${left.m} minutes`}>
          {boxes.map(([v, l]) => (
            <span key={l} className="wf-tb" data-testid={`cmp-${l.toLowerCase()}`}>
              <b>{v}</b>
              <small>{l}</small>
            </span>
          ))}
        </span>
        <span className="wf-cta">
          Shop now
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" aria-hidden="true">
            <path d="M9 6l6 6-6 6" />
          </svg>
        </span>
      </span>
      <span className="wf-rim" aria-hidden="true" />
    </>
  );
}

/** Fix 74.5: the Winter campaign on Home (one tap target, opens the campaign page). */
export function WinterHomeCard({ campaign, headline, left }: { campaign: CampaignCardData; headline: string; left: Left }) {
  return (
    <Link to={`/campaign/${campaign.slug}`} className="wf-card" data-testid="campaign-card" data-style="winter">
      <WinterBody campaign={campaign} headline={headline} left={left} />
    </Link>
  );
}

/** The admin's preview of a Winter campaign (frozen countdown, no link). */
export function WinterPreviewCard({ campaign, headline, left }: { campaign: CampaignCardData; headline: string; left: Left }) {
  return (
    <div className="wf-card wf-card--preview" data-testid="campaign-preview" aria-hidden="true">
      <WinterBody campaign={campaign} headline={headline} left={left} />
    </div>
  );
}
