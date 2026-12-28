import { runExclusiveTransition, isTransitionRunning, setHeroReverseTarget } from './heroTransition';
import { clearHeroNames, prefersReducedMotion, productHeroName, runWithViewTransition, supportsViewTransitions } from './viewTransition';
import { prepareHeroCornerMorph } from './heroCorners';

/**
 * THE switch for the phone-back reverse hero (fix/back-known-good Part 3,
 * step 2). `false` means a phone/browser Back off a product page is a clean
 * instant switch — the guaranteed baseline. `true` means it tries the
 * reverse-hero morph below instead. See reports/fix-back-known-good.txt for
 * why it is set the way it is.
 */
export const PHONE_BACK_HERO_ENABLED = true;

/**
 * Called by lib/appHistory.ts for a phone/browser Back (never for the in-app
 * <- button, which drives its own transition — see lib/viewTransition.ts's
 * navigateBack — and never for any forward navigation). `applyRoute` hands
 * the Back to react-router and commits it synchronously; it has NOT run yet
 * when this is called, so the page on screen is still the product page.
 *
 * Returns true when it took over (it then runs `applyRoute` itself, inside
 * `document.startViewTransition`, so the browser's "before" picture is
 * captured from the product page that is genuinely still on screen — the
 * route update is held back until the browser asks for it, instead of racing
 * a separate listener). Returns false to mean "not mine": the caller then
 * applies the route instantly, exactly as if this module did not exist.
 */
export function tryPhoneBackHero(applyRoute: () => void, leavingProductId: string | null, hasUAVisualTransition: boolean): boolean {
  if (!PHONE_BACK_HERO_ENABLED) return false;
  if (!leavingProductId) return false;
  // The browser already played its own back animation (e.g. a predictive
  // back-swipe preview) — a second one on top would be the double motion
  // this whole fix exists to remove.
  if (hasUAVisualTransition) return false;
  if (!supportsViewTransitions() || prefersReducedMotion()) return false;
  // Another transition still animating: its snapshots are already taken, so
  // an instant switch underneath it is the only thing that can't glitch.
  if (isTransitionRunning()) return false;

  void runExclusiveTransition(async () => {
    setHeroReverseTarget(leavingProductId);
    // Fix 159: vt-back = the reverse of the forward open (app.css).
    document.documentElement.classList.add('vt-hero', 'vt-back');
    const morphCorners = prepareHeroCornerMorph(productHeroName(leavingProductId));
    const transition = document.startViewTransition(applyRoute);
    morphCorners(transition);
    transition.ready.catch(() => undefined);
    try {
      await transition.finished;
    } catch {
      // A skipped transition has still applied the route — only cleanup left.
    } finally {
      document.documentElement.classList.remove('vt-hero', 'vt-back');
      setHeroReverseTarget(null);
      clearHeroNames();
    }
  });
  return true;
}

/**
 * Fix 159: a phone/browser Back to another PAGE that is not a product page
 * (a category, a brand, Account, Search...) plays the same 180ms crossfade
 * as the in-app <- button, through the very same runWithViewTransition +
 * vt-fade path (lib/viewTransition.ts's navigateBack), instead of an instant
 * switch. Same rules as the hero above: the browser's own back animation
 * (predictive back swipe), reduced motion, no View Transitions support, or a
 * transition still running all mean "not mine" (the caller switches
 * instantly). Returns true when it took over and will run `applyRoute`.
 */
export function tryPhoneBackFade(applyRoute: () => void, isPageBack: boolean, hasUAVisualTransition: boolean): boolean {
  if (!isPageBack) return false;
  if (hasUAVisualTransition) return false;
  if (!supportsViewTransitions() || prefersReducedMotion()) return false;
  if (isTransitionRunning()) return false;
  runWithViewTransition(applyRoute, 'vt-fade');
  return true;
}
