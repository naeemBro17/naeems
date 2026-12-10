import type { CampaignBundle } from '../../lib/campaignBundles';

export interface BundleCardLine {
  key: string;
  name: string;
  imageUrl: string | null;
}

interface BundleCardProps {
  bundle: CampaignBundle;
  lines: BundleCardLine[];
  separateTotal: number;
  inStock: boolean;
  hiddenFromCustomers: boolean;
}

function formatTaka(n: number): string {
  return `৳${Math.round(n).toLocaleString('en-US')}`;
}

/**
 * Batch 80: one bundle on the campaign page (full width, above the product
 * grid). Up to 3 product photos, the bundle's name, its products, the
 * bundle price with what the same items cost one by one struck through,
 * and the stock line. No SKU, brand or category (the card rule). Batch 81
 * adds the "Add bundle" button in the empty right side of the foot.
 */
export function BundleCard({ bundle, lines, separateTotal, inStock, hiddenFromCustomers }: BundleCardProps) {
  const saving = Math.max(0, Math.round(separateTotal - bundle.bundle_price));
  const shown = lines.slice(0, 3);
  return (
    <article
      className={`cmpb${inStock ? '' : ' cmpb--out'}`}
      data-testid="bundle-card"
      aria-label={`${bundle.name}, bundle of ${lines.length} products`}
    >
      <div className={`cmpb__imgs cmpb__imgs--${shown.length}`}>
        {shown.map((l) => (
          <div className="cmpb__im" key={l.key}>
            {l.imageUrl ? <img src={l.imageUrl} alt="" loading="lazy" decoding="async" /> : null}
          </div>
        ))}
        <span className="cmpb__tag">Bundle, {lines.length} products</span>
      </div>
      <div className="cmpb__body">
        <h3 className="cmpb__name">{bundle.name}</h3>
        <p className="cmpb__sub">{lines.map((l) => l.name).join(', ')}</p>
        <div className="cmpb__price">{formatTaka(bundle.bundle_price)}</div>
        {saving > 0 ? (
          <div className="cmpb__line">
            <span className="cmpb__was">{formatTaka(separateTotal)}</span>
            <span className="cmpb__save">Save {formatTaka(saving)}</span>
          </div>
        ) : null}
        <div className="cmpb__foot">
          <span className="cmpb__stock">
            <span className={`cmpb__dot${inStock ? '' : ' cmpb__dot--out'}`} aria-hidden="true" />
            {inStock ? 'In Stock' : 'Out of stock'}
          </span>
          {inStock ? null : <span className="cmpb__unavail">Unavailable</span>}
        </div>
        {hiddenFromCustomers ? <p className="cmpb__admin">Only you can see this bundle.</p> : null}
      </div>
    </article>
  );
}
