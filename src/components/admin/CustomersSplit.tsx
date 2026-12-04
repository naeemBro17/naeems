import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AdminIcon } from './ui/AdminIcon';
import '../../styles/fix74-4.css';

const WIDE = '(min-width: 1024px)';

/** Fix 74.4: true on a computer-sized screen (1024px and wider), kept live. */
export function useWideScreen(): boolean {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia(WIDE).matches);
  useEffect(() => {
    const media = window.matchMedia(WIDE);
    const onChange = () => setWide(media.matches);
    onChange();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return wide;
}

interface CustomersSplitProps {
  /** The Customers list. It gets a number that goes up whenever the open customer changed money. */
  list: (refresh: number) => ReactNode;
  /** The open customer's page, or null (the right side then says "Choose a customer"). */
  detail: ((refreshList: () => void) => ReactNode) | null;
}

/**
 * Fix 74.4: the Customers list and the open customer side by side (computer
 * screens only). The two sides scroll on their own.
 */
export function CustomersSplit({ list, detail }: CustomersSplitProps) {
  const box = useRef<HTMLDivElement>(null);
  const [refresh, setRefresh] = useState(0);
  const refreshList = useCallback(() => setRefresh((n) => n + 1), []);

  // The box is as tall as the space from where it starts (below the safety
  // bar, if one shows) to the bottom of the window.
  useEffect(() => {
    const measure = () => {
      const el = box.current;
      if (!el) return;
      el.style.setProperty('--cx-top', `${Math.max(el.getBoundingClientRect().top + window.scrollY, 0)}px`);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  return (
    <div className="cx-split" ref={box} data-testid="customers-split">
      <div className="cx-split__list">{list(refresh)}</div>
      <div className="cx-split__detail">
        {detail ? (
          detail(refreshList)
        ) : (
          <div className="cx-split__empty" data-testid="customers-detail-empty">
            <AdminIcon name="customers" />
            <p>Choose a customer on the left</p>
          </div>
        )}
      </div>
    </div>
  );
}
