import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useProducts } from '../../contexts/ProductContext';
import { whatsAppUrl } from '../../lib/expertLinks';
import SocialLinks from '../footer/SocialLinks';

interface SiteFooterProps {
  /** Fix 91: FOLLOW US on top and the copyright line at the bottom (Home
   *  and Account). Without it: the policy links only, as before. */
  social?: boolean;
}

/** Policy/trust links shown at the bottom of Home, Shop and the account
 *  page (Batch 19 Part 4). Batch 71: the hamburger menu is gone, so this
 *  (and the Account page list) is where these pages live; the Wholesale
 *  account link only for an approved wholesaler (the real role from the
 *  session, as the menu did). */
export function SiteFooter({ social = false }: SiteFooterProps) {
  const { profile } = useAuth();
  const { settings } = useProducts();
  const isApprovedWholesaler = profile?.role === 'wholesaler' && profile?.status === 'approved';
  const links = (
    <>
      <Link to="/about">About us</Link>
      <Link to="/delivery">Delivery info</Link>
      <Link to="/return-policy">Return policy</Link>
      <Link to="/terms">Terms</Link>
      <Link to="/privacy">Privacy policy</Link>
      {isApprovedWholesaler && <Link to="/wholesaler-access">Wholesale account</Link>}
    </>
  );
  if (!social) return <footer className="site-footer">{links}</footer>;

  // WhatsApp: the same number and link as "Need help? Chat with us on
  // WhatsApp" on the Account page.
  return (
    <footer className="site-footer site-footer--f91" data-testid="site-footer">
      <SocialLinks
        facebook={settings.social_facebook_url.trim() || null}
        group={settings.social_group_url.trim() || null}
        youtube={settings.social_youtube_url.trim() || null}
        whatsapp={whatsAppUrl(settings.expert_whatsapp_url)}
        instagram={settings.social_instagram_url.trim() || null}
        threads={settings.social_threads_url.trim() || null}
      />
      <nav className="site-footer__links" aria-label="About and policies">
        {links}
      </nav>
      <p className="site-footer__copy">© {new Date().getFullYear()} NAEEM'S · Authentic skincare</p>
    </footer>
  );
}
