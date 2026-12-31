import { ActionLink } from '../shared/ActionLink';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { useFeaturedCampaign } from '../../contexts/CampaignContext';
import { useProducts } from '../../contexts/ProductContext';
import { campaignMaxPercent, campaignOfProduct, endsInText, type LiveCampaign } from '../../lib/campaigns';
import { useCountdown } from './useCountdown';
import { CrescentIcon } from './RamadanCard';
import { SunIcon } from './SummerCard';

/** A small solid flame (tags, the Home strip). */
export function FlameIcon({ size = 10 }: { size?: number }) {
  return (
    <svg viewBox="0 0 48 64" width={size * 0.75} height={size} aria-hidden="true" focusable="false">
      <path d="M26 2C27 9 31 14 36 20C42 27 45 34 44 43C43 55 35 62 24 62C13 62 4 55 4.5 44C5 36 9 31 13 27C13.5 32 15.5 35.5 19 37.5C17.5 26 20 13 26 2Z" fill="currentColor" />
    </svg>
  );
}

export function TruckIcon() {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 6.5h11v9h-11z" />
      <path d="M13.5 9.5h4l3 3.2v2.8h-7" />
      <circle cx="6.5" cy="17.5" r="1.8" />
      <circle cx="17" cy="17.5" r="1.8" />
    </svg>
  );
}

/**
 * Batch 66 / 78: the campaign tag at the top-left of a product photo: a small
 * dark pill with a tiny flame and the campaign's name in capitals (CSS;
 * shortened with "..." when long), or `text` instead (the campaign page's
 * own "-X%").
 */
export function CampaignTag({ campaign, text }: { campaign: LiveCampaign; text?: string }) {
  // Fix 172: a Ramadan campaign's tag is always "Ramadan Price" with a crescent.
  if (campaign.style === 'ramadan') {
    return (
      <span className="cmp-tag b78-tag ssn-tag ssn-tag--ramadan" data-testid="campaign-tag">
        <CrescentIcon size={10} />
        <span className="b78-tag__t">Ramadan Price</span>
      </span>
    );
  }
  // Fix 172: a Summer campaign's tag is always "Summer Price" with a sun.
  if (campaign.style === 'summer') {
    return (
      <span className="cmp-tag b78-tag ssn-tag ssn-tag--summer" data-testid="campaign-tag">
        <SunIcon size={10} />
        <span className="b78-tag__t">Summer Price</span>
      </span>
    );
  }
  return (
    <span className={`cmp-tag b78-tag${campaign.style === 'glitter' ? ' cmp-tag--glitter' : ''}`} data-testid="campaign-tag">
      <FlameIcon />
      <span className="b78-tag__t">{text ?? campaign.name}</span>
    </span>
  );
}

/** The tag for a product, when it is in a live campaign. */
export function ProductCampaignTag({ productId }: { productId: string }) {
  const campaign = campaignOfProduct(productId);
  return campaign ? <CampaignTag campaign={campaign} /> : null;
}

function Strip({ campaign }: { campaign: LiveCampaign }) {
  const navigate = useAppNavigate();
  const { products, variantsFor } = useProducts();
  const left = useCountdown(campaign.ends_at);
  const max = campaignMaxPercent(campaign, products, variantsFor);
  const to = `/campaign/${campaign.slug}`;
  if (left.done) return null;
  return (
    <ActionLink to={to} onOpen={() => navigate(to)} className="b78-strip" data-testid="campaign-strip">
      <span className="b78-strip__flame" aria-hidden="true">
        {campaign.style === 'ramadan' ? <CrescentIcon size={18} /> : campaign.style === 'summer' ? <SunIcon size={20} /> : <FlameIcon size={18} />}
      </span>
      <span className="b78-strip__text">
        <b>{campaign.name}</b>
        <small>
          {max > 0 && <span data-testid="campaign-strip-off">Up to {max}% off</span>}
          <span data-testid="campaign-strip-ends">{endsInText(left)}</span>
        </small>
      </span>
      <span className="b78-strip__cta">Shop now</span>
    </ActionLink>
  );
}

/** Batch 78: the slim campaign strip at the top of Home (live only). */
export function CampaignStrip() {
  const campaign = useFeaturedCampaign();
  return campaign ? <Strip key={campaign.id} campaign={campaign} /> : null;
}
