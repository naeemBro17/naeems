import { describe, expect, it } from 'vitest';
import { moonLitPath, moonPhase } from './moonPhase';

describe('Fix 172: the real moon', () => {
  it('follows the calendar', () => {
    // Known full moon: 20 February 2027 (UTC). New moon: 6 February 2027.
    expect(moonPhase(Date.UTC(2027, 1, 20, 23))).toBeCloseTo(0.5, 1);
    const young = moonPhase(Date.UTC(2027, 1, 9));
    expect(young).toBeGreaterThan(0.03);
    expect(young).toBeLessThan(0.15);
    expect(moonPhase(Date.UTC(1999, 0, 1))).toBeGreaterThanOrEqual(0);
  });

  it('draws a path for every phase', () => {
    for (let p = 0; p <= 1; p += 0.01) expect(moonLitPath(p, 49)).toMatch(/^M0 -49A49 49 0 0 [01] 0 49A[\d.e-]+ 49 0 0 [01] 0 -49Z$/);
  });
});
