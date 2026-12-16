import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { useModalBackClose } from '../../../hooks/useModalBackClose';

interface SearchSheetProps {
  open: boolean;
  query: string;
  onQuery: (value: string) => void;
  onClose: () => void;
  doneLabel: string;
  children: ReactNode;
}

/**
 * Fix 96 Part C4: the phone's full-screen product search. Its height follows
 * the part of the screen the keyboard leaves free (visualViewport), so the
 * results are never hidden behind the keyboard. The phone's Back closes it
 * (the same history step every admin sheet uses, useModalBackClose).
 */
export function SearchSheet({ open, query, onQuery, onClose, doneLabel, children }: SearchSheetProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  useModalBackClose(open, onClose);

  useEffect(() => {
    if (!open) return undefined;
    const vv = window.visualViewport;
    const apply = (): void => {
      const height = vv ? vv.height : window.innerHeight;
      const top = vv ? vv.offsetTop : 0;
      document.documentElement.style.setProperty('--f96-vh', `${height}px`);
      document.documentElement.style.setProperty('--f96-vt', `${top}px`);
    };
    apply();
    if (vv) {
      vv.addEventListener('resize', apply);
      vv.addEventListener('scroll', apply);
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    inputRef.current?.focus();
    return () => {
      if (vv) {
        vv.removeEventListener('resize', apply);
        vv.removeEventListener('scroll', apply);
      }
      document.documentElement.style.removeProperty('--f96-vh');
      document.documentElement.style.removeProperty('--f96-vt');
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="f95 f96-sheet" role="dialog" aria-modal="true" aria-label="Search products" data-testid="f96-search-sheet" data-own-save>
      <div className="f96-sheet-top">
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder="Search product name..."
          aria-label="Search product name"
          autoComplete="off"
        />
        <button type="button" className="f96-btn" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="f96-sheet-list" data-testid="f96-sheet-list">
        {children}
      </div>
      <div className="f96-sheet-foot">
        <button type="button" className="f96-btn f96-btn--primary" style={{ width: '100%' }} onClick={onClose} data-testid="f96-sheet-done">
          {doneLabel}
        </button>
      </div>
    </div>
  );
}
