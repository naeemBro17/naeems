// Fix 176: the Home card "Who is behind NAEEM'S?" opens the profile with its
// photo growing into the profile's photo. The shared name is given only for
// that one tap: a name that stayed on the card would lift it out of every
// other page change.
import { prefersReducedMotion, supportsViewTransitions } from './viewTransition';

export const EXPERT_FACE = 'expert-face';

let coming = false;

/** Call right before navigating to /contact. */
export function beginExpertMorph(card: HTMLElement): void {
  if (!supportsViewTransitions() || prefersReducedMotion()) return;
  card.style.viewTransitionName = EXPERT_FACE;
  coming = true;
  window.setTimeout(() => {
    coming = false;
    card.style.viewTransitionName = '';
  }, 1500);
}

/** The profile page asks once, while it first renders. */
export function takeExpertMorph(): boolean {
  const was = coming;
  coming = false;
  return was;
}
