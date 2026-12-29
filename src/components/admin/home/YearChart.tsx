import { useEffect, useMemo, useState } from 'react';
import { moneyText, signedMoney } from '../../../lib/money/format';
import { fetchProfitLoss } from '../../../lib/reports/api';
import type { ProfitLossReport } from '../../../lib/reports/types';
import { axisMoney, bestMonth, expenseRatio, monthBars, niceCeil, yearRange } from '../../../lib/homeDash';
import { readSwr, writeSwr } from '../../../lib/swrCache';

interface Props {
  year: number;
  /** "2026-12": the month the dashboard is on (null for a whole year). */
  highlight: string | null;
  today: string;
  /** The signed-in user: the saved copy is kept per user (null: no copy). */
  userId: string | null;
}

/** The chart's drawing size: wide on a computer, narrower (so the text
 *  stays readable) on a phone. */
const WIDE = { W: 720, H: 240, LEFT: 56, RIGHT: 712, TOP: 18, BOTTOM: 214, BAR: 12 };
const NARROW = { W: 360, H: 230, LEFT: 40, RIGHT: 356, TOP: 12, BOTTOM: 204, BAR: 8 };
const PHONE = '(max-width: 767px)';

function usePhone(): boolean {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(PHONE).matches);
  useEffect(() => {
    const list = window.matchMedia(PHONE);
    const onChange = () => setPhone(list.matches);
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, []);
  return phone;
}

/**
 * Batch 75 Part 1: "Month by month": sales, expenses and Your profit for
 * each month of one year. The numbers are report_profit_loss's, which uses
 * the same money_profit_parts as the Money page. Tap or hover a month to
 * see its three numbers. Nothing animates.
 * Batch 76: the last copy of the year shows at once (saved in this browser
 * per user) and is refreshed quietly in the background.
 */
export function YearChart({ year, highlight, today, userId }: Props) {
  const swrKey = userId ? `home-year-chart:${userId}:${year}` : null;
  const [report, setReport] = useState<ProfitLossReport | null>(() => (swrKey ? readSwr<ProfitLossReport>(swrKey)?.data ?? null : null));
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const range = useMemo(() => yearRange(year, today), [year, today]);
  const phone = usePhone();
  const { W, H, LEFT, RIGHT, TOP, BOTTOM, BAR } = phone ? NARROW : WIDE;
  const SLOT = (RIGHT - LEFT) / 12;

  useEffect(() => {
    let alive = true;
    // This year's saved copy (or the loading state) while the fresh numbers
    // load — never another year's bars.
    setReport(swrKey ? readSwr<ProfitLossReport>(swrKey)?.data ?? null : null);
    setError(null);
    void fetchProfitLoss(range).then((answer) => {
      if (!alive) return;
      if (answer.kind === 'ready') {
        setReport(answer.data);
        if (swrKey) writeSwr<ProfitLossReport>(swrKey, answer.data);
      } else setError(answer.kind === 'error' ? answer.message : 'The Batch 42 database step has not been run.');
    });
    return () => {
      alive = false;
    };
  }, [range, swrKey]);

  const bars = useMemo(() => monthBars(report, year, today), [report, year, today]);
  const highlightIndex = highlight ? bars.findIndex((b) => b.month === highlight) : -1;
  const shown = active ?? (highlightIndex >= 0 ? highlightIndex : null);

  const top = niceCeil(Math.max(...bars.map((b) => Math.max(b.sales, b.expenses, b.yourProfit)), 0));
  const lowest = Math.min(...bars.map((b) => b.yourProfit), 0);
  const bottom = lowest < 0 ? -niceCeil(-lowest) : 0;
  const y = (v: number) => BOTTOM - ((v - bottom) / (top - bottom)) * (BOTTOM - TOP);
  const x = (i: number) => LEFT + SLOT * i + SLOT / 2;
  const ticks = [0, 1, 2, 3, 4].map((i) => bottom + ((top - bottom) * i) / 4);
  const zero = y(0);
  const line = bars
    .map((b, i) => ({ b, i }))
    .filter(({ b }) => !b.future)
    .map(({ b, i }) => `${x(i)},${y(b.yourProfit)}`)
    .join(' ');

  const parts = report?.parts;
  const best = bestMonth(bars);
  const ratio = parts ? expenseRatio(parts.expenses, parts.sales) : null;
  const tip = shown !== null ? bars[shown] : null;
  /** The dark box shows only while a month is pointed at (computer). */
  const hover = active !== null ? bars[active] : null;
  const tipX = shown !== null ? Math.min(Math.max(x(shown) - 80, LEFT), RIGHT - 160) : 0;

  return (
    <div className="adm-ocard hd-card hd-chart n66-card" data-testid="home-year-chart">
      <div className="hd-card__head n66-h">
        <i className="n66-mk n66-blue" aria-hidden="true" />
        <h2 className="hd-card__title">{year} by month</h2>
        <div className="hd-legend" aria-hidden="true">
          <span>
            <i className="hd-dot hd-dot--sales" />
            Sales
          </span>
          <span>
            <i className="hd-dot hd-dot--exp" />
            Expenses
          </span>
          <span>
            <i className="hd-dot hd-dot--profit" />
            Your profit
          </span>
        </div>
      </div>

      {error ? (
        <p className="inv-error" role="alert">
          {error}
        </p>
      ) : !report ? (
        <div className="hd-chart__loading" role="status" aria-label="Loading" />
      ) : (
        <>
          <svg
            className="hd-chart__svg"
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label={`Sales, expenses and your profit for each month of ${year}`}
            onMouseLeave={() => setActive(null)}
          >
            {ticks.map((t) => (
              <g key={t}>
                <line className="hd-grid" x1={LEFT} x2={RIGHT} y1={y(t)} y2={y(t)} />
                <text className="hd-axis" x={LEFT - 8} y={y(t) + 4} textAnchor="end">
                  {axisMoney(t)}
                </text>
              </g>
            ))}
            {shown !== null && <rect className="hd-col" x={x(shown) - SLOT / 2 + 3} y={TOP - 8} width={SLOT - 6} height={BOTTOM - TOP + 30} rx={8} />}
            {bars.map((b, i) => (
              <g key={b.month}>
                {b.sales > 0 && <rect className="hd-bar hd-bar--sales" x={x(i) - BAR - 1} y={Math.min(y(b.sales), zero)} width={BAR} height={Math.abs(zero - y(b.sales))} rx={3} />}
                {b.expenses > 0 && <rect className="hd-bar hd-bar--exp" x={x(i) + 1} y={Math.min(y(b.expenses), zero)} width={BAR} height={Math.abs(zero - y(b.expenses))} rx={3} />}
                <text className={`hd-axis hd-axis--month${i === highlightIndex ? ' hd-axis--on' : ''}`} x={x(i)} y={BOTTOM + 20} textAnchor="middle">
                  {phone ? b.short.charAt(0) : b.short}
                </text>
              </g>
            ))}
            {line && <polyline className="hd-line" points={line} />}
            {bars.map((b, i) => (b.future ? null : <circle key={b.month} className="hd-point" cx={x(i)} cy={y(b.yourProfit)} r={3.5} />))}
            {bars.map((b, i) => (
              <rect
                key={`hit-${b.month}`}
                className="hd-hit"
                x={x(i) - SLOT / 2}
                y={0}
                width={SLOT}
                height={H}
                onMouseEnter={() => setActive(i)}
                onClick={() => setActive(i)}
              />
            ))}
            {hover && !phone && (
              <g className="hd-tip" transform={`translate(${tipX}, ${TOP - 16})`} pointerEvents="none">
                <rect width={160} height={78} rx={8} />
                <text x={11} y={18} className="hd-tip__head">
                  {hover.short} {year}
                </text>
                <text x={11} y={34}>
                  Sales {moneyText(hover.sales)}
                </text>
                <text x={11} y={50}>
                  Expenses {moneyText(hover.expenses)}
                </text>
                <text x={11} y={66} className="hd-tip__profit">
                  Profit {signedMoney(hover.yourProfit)}
                </text>
              </g>
            )}
          </svg>
          {tip && (
            <p className="hd-pick" data-testid="home-year-pick">
              <b>
                {tip.short} {year}
              </b>
              <span>Sales {moneyText(tip.sales)}</span>
              <span>Expenses {moneyText(tip.expenses)}</span>
              <span>Your profit {signedMoney(tip.yourProfit)}</span>
            </p>
          )}
          {parts && (
            <div className="hd-sum" data-testid="home-year-sum">
              <div>
                <span>Sales in {year}</span>
                <b data-testid="home-year-sales">{moneyText(parts.sales)}</b>
              </div>
              <div>
                <span>Expenses</span>
                <b>{moneyText(parts.expenses)}</b>
              </div>
              <div>
                <span>Your profit</span>
                <b className={parts.your_profit < 0 ? 'money-out' : undefined} data-testid="home-year-profit">
                  {signedMoney(parts.your_profit)}
                </b>
              </div>
              <div>
                <span>Expenses vs sales</span>
                <b>{ratio === null ? '—' : `${ratio}%`}</b>
              </div>
              <div>
                <span>Best month</span>
                <b>{best ? best.short : '—'}</b>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
