import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type TouchEvent } from 'react';
import { useModalBackClose } from '../../hooks/useModalBackClose';

interface BottomSheetProps {
  isOpen: boolean;
  onClose: () => void;
  /** Accessible name for the dialog. */
  title: string;
  children: ReactNode;
  /** Batch 31: an icon button shown in the header, left of the close button. */
  headerAction?: ReactNode;
  /** Batch 31: extra class on the panel (e.g. a fixed height for a picker). */
  panelClassName?: string;
  /** Batch 62: no × in the header (the sheet has its own button to close). */
  hideClose?: boolean;
  /** Batch 62: a finger dragging the sheet down closes it. */
  swipeToClose?: boolean;
  /** Fix 72.9: a sheet with a search box. On a phone, once a text box in it
   *  is focused the sheet fills the visible screen above the keyboard (the
   *  results list scrolls there) until it closes. */
  keyboardAware?: boolean;
}

/** The part of the screen the keyboard leaves visible. */
interface VisibleArea {
  top: number;
  height: number;
}

function visibleArea(): VisibleArea {
  const vv = window.visualViewport;
  return vv ? { top: vv.offsetTop, height: vv.height } : { top: 0, height: window.innerHeight };
}

function isTextBox(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLTextAreaElement) return true;
  return target instanceof HTMLInputElement && !['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'range', 'color'].includes(target.type);
}

/**
 * Fix 72.9: the visible area while a text box in the sheet has been focused
 * on a touch screen (null otherwise). Android Chrome and the Facebook
 * in-app browser keep the page's own height when the keyboard opens, so a
 * sheet pinned to the bottom sat under the keyboard; window.visualViewport
 * says what is really visible.
 */
function useKeyboardArea(active: boolean, panelRef: { current: HTMLDivElement | null }): VisibleArea | null {
  const [area, setArea] = useState<VisibleArea | null>(null);
  useEffect(() => {
    const panel = panelRef.current;
    if (!active || !panel) {
      setArea(null);
      return;
    }
    if (!window.matchMedia('(pointer: coarse)').matches) return;
    let grown = false;
    const update = () => {
      if (grown) setArea(visibleArea());
    };
    const onFocusIn = (e: FocusEvent) => {
      if (!isTextBox(e.target)) return;
      grown = true;
      update();
    };
    panel.addEventListener('focusin', onFocusIn);
    if (isTextBox(document.activeElement) && panel.contains(document.activeElement)) {
      grown = true;
      update();
    }
    const vv = window.visualViewport;
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      panel.removeEventListener('focusin', onFocusIn);
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      setArea(null);
    };
  }, [active, panelRef]);
  return area;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Must match the .sheet-panel--closing animation duration in app.css. */
const CLOSE_ANIMATION_MS = 220;

/**
 * Sheet that slides up from the bottom edge over a dimmed backdrop. Traps
 * focus, closes on Escape or a backdrop tap, and locks page scroll while open.
 * Shared by the hamburger menu, the bottom-nav account sheet and the review
 * submission form.
 *
 * Closing keeps the sheet mounted for one animation so it slides back down
 * instead of vanishing.
 */
/** Batch 62: how far down (px) a swipe must pull the sheet to close it. */
const SWIPE_CLOSE_PX = 80;

export function BottomSheet({
  isOpen,
  onClose,
  title,
  children,
  headerAction,
  panelClassName,
  hideClose = false,
  swipeToClose = false,
  keyboardAware = false,
}: BottomSheetProps) {
  // Batch 62: swipe down to close. Only a downward, mostly vertical drag
  // that starts with the sheet scrolled to its top moves it; only its
  // transform changes (no layout), and it snaps back when not pulled far.
  const dragRef = useRef<{ x: number; y: number; active: boolean } | null>(null);
  const onDragStart = (e: TouchEvent<HTMLDivElement>) => {
    const p = e.touches[0];
    dragRef.current = p && (panelRef.current?.scrollTop ?? 0) <= 0 ? { x: p.clientX, y: p.clientY, active: false } : null;
  };
  const onDragMove = (e: TouchEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const p = e.touches[0];
    const panel = panelRef.current;
    if (!drag || !p || !panel) return;
    const dx = p.clientX - drag.x;
    const dy = p.clientY - drag.y;
    if (!drag.active) {
      if (dy > 10 && Math.abs(dy) > Math.abs(dx)) drag.active = true;
      else if (Math.abs(dx) > 10 || dy < -10) {
        dragRef.current = null;
        return;
      } else return;
    }
    panel.style.transition = 'none';
    panel.style.transform = `translateY(${Math.max(0, dy)}px)`;
  };
  const onDragEnd = (e: TouchEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    const panel = panelRef.current;
    if (!drag?.active || !panel) return;
    const p = e.changedTouches[0];
    const dy = p ? p.clientY - drag.y : 0;
    panel.style.transition = '';
    panel.style.transform = '';
    if (dy > SWIPE_CLOSE_PX) onClose();
  };

  const panelRef = useRef<HTMLDivElement>(null);
  // Batch 31 Part 3: the focus effect below must run only when the sheet
  // opens or closes. Callers often pass a new onClose on every render; with
  // onClose in its dependencies, every keystroke in a search box inside the
  // sheet re-ran it — focus jumped back to the page and then to the first
  // button, and the phone keyboard closed after each letter.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [isRendered, setIsRendered] = useState(isOpen);
  const [isClosing, setIsClosing] = useState(false);

  // Device/browser back closes the sheet instead of leaving the page.
  useModalBackClose(isOpen, onClose);

  useEffect(() => {
    if (isOpen) {
      setIsRendered(true);
      setIsClosing(false);
      return;
    }
    if (!isRendered) return;
    setIsClosing(true);
    const timer = window.setTimeout(() => {
      setIsRendered(false);
      setIsClosing(false);
    }, CLOSE_ANIMATION_MS);
    return () => window.clearTimeout(timer);
  }, [isOpen, isRendered]);

  useEffect(() => {
    if (!isOpen) return;

    previousFocusRef.current = document.activeElement as HTMLElement | null;
    document.body.style.overflow = 'hidden';

    const panel = panelRef.current;
    const firstFocusable = panel?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    (firstFocusable ?? panel)?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !panel) return;

      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      );
      if (focusables.length === 0) return;

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = '';
      previousFocusRef.current?.focus();
    };
  }, [isOpen]);

  const keyboardArea = useKeyboardArea(keyboardAware && isOpen && isRendered, panelRef);

  if (!isRendered) return null;

  return (
    <div
      className={`sheet-backdrop${isClosing ? ' sheet-backdrop--closing' : ''}${keyboardArea ? ' sheet-backdrop--kb' : ''}`}
      style={
        keyboardArea
          ? ({ top: `${keyboardArea.top}px`, height: `${keyboardArea.height}px`, '--sheet-vv-h': `${keyboardArea.height}px` } as CSSProperties)
          : undefined
      }
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className={`sheet-panel${panelClassName ? ` ${panelClassName}` : ''}${isClosing ? ' sheet-panel--closing' : ''}${keyboardArea ? ' sheet-panel--kb' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onTouchStart={swipeToClose ? onDragStart : undefined}
        onTouchMove={swipeToClose ? onDragMove : undefined}
        onTouchEnd={swipeToClose ? onDragEnd : undefined}
        onTouchCancel={swipeToClose ? onDragEnd : undefined}
      >
        <div className="sheet-handle" aria-hidden="true" />
        <header className="sheet-header">
          <h2 className="sheet-title">{title}</h2>
          {headerAction && <div className="sheet-header__actions">{headerAction}</div>}
          {!hideClose && (
          <button
            type="button"
            className="sheet-close"
            onClick={onClose}
            aria-label="Close"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
          )}
        </header>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}
