import { formatTakaBd } from '../../../lib/adminNav';
import type { BalanceView } from '../../../lib/customerBalance';

/** Fix 74.1: amount + one word, coloured by Naeem's rule. */
export function CustomerAmount({ view, big = false }: { view: BalanceView; big?: boolean }) {
  return (
    <span className={`cx-amt cx-amt--${view.tone}${big ? ' cx-amt--big' : ''}`} data-testid="customer-amount" data-tone={view.tone}>
      {big && <span className="cx-amt__word">{view.word === 'to receive' ? 'To receive' : view.word === 'in advance' ? 'In advance' : 'Settled'}</span>}
      <span className="cx-amt__num">{formatTakaBd(view.amount)}</span>
      {!big && <span className="cx-amt__word">{view.word}</span>}
      {big && view.walletAside > 0 && <span className="cx-amt__aside">{formatTakaBd(view.walletAside)} in wallet</span>}
    </span>
  );
}
