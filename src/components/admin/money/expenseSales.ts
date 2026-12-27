import { monthRange } from '../../../lib/money/format';
import { fetchDashboard } from '../../../lib/reports/api';

/** A month's Sales exactly as Home shows it (delivery included), up to today; null when it can't be read. */
export async function fetchMonthSales(month: string, today: string): Promise<number | null> {
  const { from, to } = monthRange(month);
  const answer = await fetchDashboard({ from, to: to > today ? today : to }, null);
  if (answer.kind !== 'ready') return null;
  return answer.data.sales?.sales ?? answer.data.summary.profit.sales;
}
