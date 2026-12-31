/** Fix 172: the real moon. 0 = new moon, 0.5 = full moon, 1 = new again. */
const SYNODIC_DAYS = 29.530588853;
const NEW_MOON_MS = Date.UTC(2000, 0, 6, 18, 14);

export function moonPhase(now: number): number {
  const p = ((now - NEW_MOON_MS) / 86400000 / SYNODIC_DAYS) % 1;
  return p < 0 ? p + 1 : p;
}

/** The lit part of a disc (radius r, centre 0,0) as an SVG path. Lit on the right while it grows. */
export function moonLitPath(phase: number, r: number): string {
  // Never thinner than a crescent people can see.
  const p = Math.min(0.94, Math.max(0.06, phase));
  const growing = p <= 0.5;
  const k = Math.cos(2 * Math.PI * p);
  const rx = Math.abs(k) * r;
  const outer = growing ? 1 : 0;
  const inner = (growing ? k > 0 : k <= 0) ? 0 : 1;
  const innerSweep = growing ? inner : k > 0 ? 1 : 0;
  return `M0 ${-r}A${r} ${r} 0 0 ${outer} 0 ${r}A${rx} ${r} 0 0 ${innerSweep} 0 ${-r}Z`;
}
