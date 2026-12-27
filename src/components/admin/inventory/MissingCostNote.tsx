import { Link } from 'react-router-dom';

/**
 * Batch 45 Part 7: under a profit figure — sold items with no buying price
 * have no cost yet, so the profit would look too high without this note.
 * Links to Inventory → Set buying prices. Batch 58: their orders are
 * counted (the missing cost as ৳0), so the note says so.
 * Fix 156: the link is the admin's normal text colour (underlined), not the
 * browser's default blue / visited purple, which was hard to read in dark.
 */
export function MissingCostNote({ count }: { count: number | undefined }) {
  if (!count || count <= 0) return null;
  return (
    <p className="inv-muted" data-testid="missing-cost-note">
      {count} delivered item{count === 1 ? ' has' : 's have'} no cost (counted as ৳0).{' '}
      <Link to="/admin?tab=inventory&inv=prices" className="inv-note-link" data-testid="missing-cost-link">
        Set buying prices
      </Link>
    </p>
  );
}
