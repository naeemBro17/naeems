import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { getScroller, prunePlaces, readPlace, restoreScrollWhenReady, watchScroll, writePlace } from '../../lib/placeMemory';
import {
  decideResume,
  isNeverResume,
  isStandalone,
  locationScrollKey,
  readNavType,
  readSavedLocation,
  saveLocation,
} from '../../lib/resumeLocation';

/** How long the resumed screen keeps trying to reach its old spot while its
 *  data arrives (any touch, wheel or key stops it at once). */
const RESUME_RESTORE_MAX_MS = 8000;

/** Once per page load: the first render decides, later ones only save.
 *  Module-level, so React's development double-run cannot decide twice. */
let decided = false;

/**
 * Fix 97 Part 2: "come back to the same place after leaving the app". At
 * the very start of the app it decides once whether to go back to the last
 * remembered address (lib/resumeLocation.ts has the rules), and only after
 * that saves the current address on every change, when the app goes to the
 * background and when the page is closed. It also remembers each address's
 * page scroll, so the screen a resume opens finds its spot. Rendered once,
 * inside the router; removing it switches the whole feature off.
 */
export function ResumeLocation(): null {
  const location = useLocation();
  const navigate = useNavigate();
  const here = `${location.pathname}${location.search}`;
  const hereRef = useRef(here);
  hereRef.current = here;
  // The start page a resume is leaving: never saved, or it would replace the place.
  const leavingStart = useRef<string | null>(null);
  // Decided in the first layout effect; moved to in a normal effect, because
  // the router only starts listening to the address in its own layout effect,
  // which runs after this (child) component's.
  const resumeTo = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (!decided) {
      decided = true;
      const target = decideResume({
        pathname: location.pathname,
        search: location.search,
        hash: location.hash,
        saved: readSavedLocation(),
        navType: readNavType(),
        standalone: isStandalone(),
        alreadyDecided: false,
      });
      if (target !== null) {
        leavingStart.current = here;
        resumeTo.current = target;
        return undefined;
      }
    }
    if (here === leavingStart.current) return undefined;
    leavingStart.current = null;
    saveLocation(here);
    if (isNeverResume(here)) return undefined;
    return watchScroll(getScroller, (top) => writePlace(locationScrollKey(here), Math.round(top)));
    // Runs per address; `location.hash` only matters for the first decision.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [here]);

  useEffect(() => {
    const target = resumeTo.current;
    if (target === null) return;
    resumeTo.current = null;
    // Replace, so Back from the resumed place does not bounce through the start page.
    navigate(target, { replace: true });
    const scroll = readPlace<number>(locationScrollKey(target));
    if (scroll !== null && scroll > 0) restoreScrollWhenReady(getScroller, scroll, RESUME_RESTORE_MAX_MS);
  }, [navigate]);

  useLayoutEffect(() => {
    const flush = (): void => {
      if (decided && hereRef.current !== leavingStart.current) saveLocation(hereRef.current);
    };
    const onHidden = (): void => {
      if (document.visibilityState !== 'hidden') return;
      flush();
      prunePlaces();
    };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', flush);
    };
  }, []);

  return null;
}
