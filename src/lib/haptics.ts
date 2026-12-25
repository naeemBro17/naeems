/** A tiny vibration on taps, only where the phone supports it and the person
 *  has not asked for reduced motion. Never throws. */
export function tapFeel(pattern: number | number[] = 8): void {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
    if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    navigator.vibrate(pattern);
  } catch {
    /* ignore */
  }
}
