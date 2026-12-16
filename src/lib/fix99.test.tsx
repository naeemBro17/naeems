import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { paisaRounding, paisaRoundingText } from './money/format';
import type { MoneyPosition } from './money/types';
import { PaisaRoundingLine } from '../components/admin/money/PaisaRoundingLine';

// Fix 99: the Balance check shows paisa rounding as its own grey line.

describe('paisaRounding', () => {
  it('reads the server value', () => {
    expect(paisaRounding({ rounding: 0.0208 })).toBe(0.0208);
    expect(paisaRounding({ rounding: -0.0031 })).toBe(-0.0031);
  });

  it('treats a missing value (an old cached answer) as 0', () => {
    expect(paisaRounding({})).toBe(0);
    expect(paisaRounding({ rounding: null })).toBe(0);
    expect(paisaRounding({} as MoneyPosition)).toBe(0);
  });
});

describe('paisaRoundingText', () => {
  it('always shows two decimals', () => {
    expect(paisaRoundingText(0.0208)).toBe('৳0.02');
    expect(paisaRoundingText(0)).toBe('৳0.00');
    expect(paisaRoundingText(0.004)).toBe('৳0.00');
    expect(paisaRoundingText(-0.012)).toBe('−৳0.01');
    expect(paisaRoundingText(1.5)).toBe('৳1.50');
  });
});

describe('PaisaRoundingLine', () => {
  it('shows the line and the helper when there is rounding', () => {
    const html = renderToStaticMarkup(<PaisaRoundingLine pos={{ rounding: 0.0208 }} />);
    expect(html).toContain('data-testid="money-check-rounding"');
    expect(html).toContain('Paisa rounding ৳0.02');
    expect(html).toContain('Tiny rounding from splitting costs. This is normal.');
  });

  it('shows ৳0.00 without the helper when there is none, also when the value is missing', () => {
    for (const pos of [{ rounding: 0 }, {}, { rounding: 0.003 }]) {
      const html = renderToStaticMarkup(<PaisaRoundingLine pos={pos} />);
      expect(html).toContain('Paisa rounding ৳0.00');
      expect(html).not.toContain('money-check-rounding-help');
    }
  });

  it('uses plain grey text only (no colour class)', () => {
    const html = renderToStaticMarkup(<PaisaRoundingLine pos={{ rounding: 0.0208 }} />);
    expect(html.match(/class="([^"]+)"/g)).toEqual(['class="inv-muted"', 'class="inv-muted"']);
  });
});
