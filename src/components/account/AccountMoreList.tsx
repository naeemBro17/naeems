import { useTheme } from '../../contexts/ThemeContext';

/**
 * Batch 71: what the old hamburger menu held, now at the bottom of the
 * Account page: Dark mode. Fix 91: the "About and policies" card is gone;
 * those pages are the small links in the footer at the very bottom
 * (SiteFooter). The Admin panel and Wholesale account rows stay the staff /
 * wholesaler Account view's own "Open admin panel" / "Open wholesaler
 * account" row (role from the session, AuthContext), so a customer never
 * sees them.
 */
export function AccountMoreList() {
  const { theme, toggleTheme } = useTheme();
  const isDark = theme === 'dark';

  return (
    <div className="b71-acct-list" data-testid="account-more">
      <div className="b71-card">
        <div className="b71-row">
          <span>Dark mode</span>
          <button
            type="button"
            className={`toggle${isDark ? ' toggle--on' : ''}`}
            onClick={toggleTheme}
            role="switch"
            aria-checked={isDark}
            aria-label="Dark mode"
            data-testid="account-dark-mode"
          >
            <span className="toggle__thumb" />
          </button>
        </div>
      </div>
    </div>
  );
}
