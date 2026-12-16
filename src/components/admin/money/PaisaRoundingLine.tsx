import { paisaRounding, paisaRoundingText } from '../../../lib/money/format';
import type { MoneyPosition } from '../../../lib/money/types';

/**
 * Fix 99: the Balance check's "Paisa rounding" line — the sub-paisa crumbs
 * from splitting costs, counted like an accountant's rounding account.
 * Always shown (৳0.00 too); the helper only when there is any rounding.
 */
export function PaisaRoundingLine({ pos }: { pos: Pick<MoneyPosition, 'rounding'> }) {
  const value = paisaRounding(pos);
  return (
    <>
      <p className="inv-muted" data-testid="money-check-rounding">
        Paisa rounding {paisaRoundingText(value)}
      </p>
      {Math.round(value * 100) !== 0 && (
        <p className="inv-muted" data-testid="money-check-rounding-help">
          Tiny rounding from splitting costs. This is normal.
        </p>
      )}
    </>
  );
}
