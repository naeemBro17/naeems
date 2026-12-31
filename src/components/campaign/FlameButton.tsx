import { ActionLink } from '../shared/ActionLink';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { playWhoosh } from '../../lib/campaignSound';
import type { LiveCampaign } from '../../lib/campaigns';
import { SunIcon } from './SummerCard';

/** The white flame: one tall tip curving a little right, a small lick on
 *  the left, a round bottom. */
const FLAME_PATH = 'M26 2C27 9 31 14 36 20C42 27 45 34 44 43C43 55 35 62 24 62C13 62 4 55 4.5 44C5 36 9 31 13 27C13.5 32 15.5 35.5 19 37.5C17.5 26 20 13 26 2Z';
/** The small tear-shaped hole in its lower part (the circle shows through). */
const HOLE_PATH = 'M26 38C28 43 32 46 32 51C32 55.5 29.5 58.5 26 58.5C22.5 58.5 20 55.5 20 51C20 46 24 43 26 38Z';

/**
 * Batch 78: the round campaign button in the middle of the bottom bar, only
 * while a campaign is live. A warm orange ball rising above the bar with a
 * living white flame (it sways and stretches, its hole flickers on its own
 * beat, a spark drifts up from the tip, the glow breathes), the campaign's
 * button label under it. Everything moves with transform and opacity only,
 * each moving part on its own layer; with reduced motion it all stands
 * still (batch78.css). A tap dips it, plays a soft whoosh (when sound is on)
 * and opens the campaign page.
 */
export function FlameButton({ campaign }: { campaign: LiveCampaign }) {
  const navigate = useAppNavigate();
  const to = `/campaign/${campaign.slug}`;
  const label = campaign.button_label;
  // Fix 172: a Ramadan campaign shows a gold crescent on a green ball.
  if (campaign.style === 'ramadan') {
    return (
      <ActionLink
        to={to}
        onOpen={() => {
          playWhoosh();
          navigate(to);
        }}
        className="b78-fire ssn-fire ssn-fire--ramadan"
        aria-label={label ? `${campaign.name}, ${label}` : campaign.name}
        data-testid="campaign-fire"
      >
        <span className="b78-fire__ball" aria-hidden="true">
          <span className="ssn-fire__icon">
            <svg viewBox="0 0 24 24" focusable="false">
              <path d="M10.27 3.85A9 9 0 1 0 19.69 15.78A7.6 7.6 0 1 1 10.27 3.85Z" fill="#E2B55A" />
              <circle cx="17.6" cy="7.6" r="1.25" fill="#F7E9C4" />
            </svg>
          </span>
        </span>
        {label && <span className="b78-fire__label">{label}</span>}
      </ActionLink>
    );
  }
  // Fix 172: a Summer campaign's shows a dark sun, turning slowly, on a yellow ball.
  if (campaign.style === 'summer') {
    return (
      <ActionLink
        to={to}
        onOpen={() => {
          playWhoosh();
          navigate(to);
        }}
        className="b78-fire ssn-fire ssn-fire--summer"
        aria-label={label ? `${campaign.name}, ${label}` : campaign.name}
        data-testid="campaign-fire"
      >
        <span className="b78-fire__ball" aria-hidden="true">
          <span className="ssn-fire__icon">
            <SunIcon size={32} color="#2B1A00" />
          </span>
        </span>
        {label && <span className="b78-fire__label">{label}</span>}
      </ActionLink>
    );
  }
  return (
    <ActionLink
      to={to}
      onOpen={() => {
        playWhoosh();
        navigate(to);
      }}
      className="b78-fire"
      aria-label={label ? `${campaign.name}, ${label}` : campaign.name}
      data-testid="campaign-fire"
    >
      <span className="b78-fire__glow" aria-hidden="true" />
      <span className="b78-fire__ball" aria-hidden="true">
        <span className="b78-fire__flame">
          <svg viewBox="0 0 48 64" width="36" height="48" focusable="false">
            <path d={FLAME_PATH} fill="#ffffff" />
          </svg>
          <svg className="b78-fire__hole" viewBox="20 38 12 20.5" width="9" height="15.4" focusable="false">
            <path d={HOLE_PATH} fill="#ff7a45" />
          </svg>
        </span>
        <span className="b78-fire__spark" />
      </span>
      {label && <span className="b78-fire__label">{label}</span>}
    </ActionLink>
  );
}
