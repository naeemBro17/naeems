import { useState, type ReactNode } from 'react';

/* Fix 167: the order page's notes as lines that open on a tap. Each line
   keeps its own text while it is open, so opening another line never loses
   what was typed. Saving goes through the caller (the same calls as
   before). Marked data-own-save, so typing never makes the page ask
   "Discard changes?". */

function Chevron() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 9.5l6 6 6-6" />
    </svg>
  );
}

export interface NoteLineProps {
  title: string;
  /** Small grey line under the title. */
  hint?: string;
  /** The saved text, or null / '' for none. */
  value: string | null;
  canEdit: boolean;
  /** Saves the trimmed text ('' removes it); true when it was saved. */
  onSave: (text: string) => Promise<boolean>;
  multiline?: boolean;
  placeholder?: string;
  maxLength?: number;
  /** The text box's accessible name. */
  inputLabel: string;
  /** Under the saved text (e.g. "Sent 26 Dec, Seen"). */
  meta?: ReactNode;
  /** A Remove button beside Cancel / Save while the line is open. */
  removable?: boolean;
  testId: string;
  textTestId?: string;
  inputTestId?: string;
}

export function NoteLine({
  title,
  hint,
  value,
  canEdit,
  onSave,
  multiline = false,
  placeholder,
  maxLength,
  inputLabel,
  meta,
  removable = false,
  testId,
  textTestId,
  inputTestId,
}: NoteLineProps) {
  const saved = (value ?? '').trim();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(saved);
  const [busy, setBusy] = useState(false);
  const filled = saved !== '';

  // Someone without the right sees a filled line only, without buttons.
  if (!canEdit && !filled) return null;

  const save = async (next: string) => {
    setBusy(true);
    const ok = await onSave(next.trim());
    setBusy(false);
    if (!ok) return;
    setOpen(false);
    setText(next.trim());
  };

  const headInner = (
    <>
      <span>
        {title}
        {hint && <small>{hint}</small>}
      </span>
      {canEdit && <span className="n67-line__end">{open ? <Chevron /> : filled ? 'Edit' : '+ Add'}</span>}
    </>
  );

  return (
    <div className="n67-line" data-testid={testId} data-own-save="">
      {canEdit ? (
        <button
          type="button"
          className="n67-line__head"
          aria-expanded={open}
          onClick={() => {
            if (!open) setText((t) => (t === '' ? saved : t));
            setOpen((o) => !o);
          }}
        >
          {headInner}
        </button>
      ) : (
        <div className="n67-line__head">{headInner}</div>
      )}
      {filled && !open && (
        <div className="n67-line__text">
          <span data-testid={textTestId}>{saved}</span>
          {meta}
        </div>
      )}
      {open && (
        <div className="n67-line__body">
          {multiline ? (
            <textarea
              rows={3}
              value={text}
              maxLength={maxLength}
              onChange={(e) => setText(e.target.value)}
              placeholder={placeholder}
              aria-label={inputLabel}
              data-testid={inputTestId}
            />
          ) : (
            <input
              type="text"
              value={text}
              maxLength={maxLength}
              onChange={(e) => setText(e.target.value)}
              placeholder={placeholder}
              aria-label={inputLabel}
              data-testid={inputTestId}
            />
          )}
          <div className="n67-line__acts">
            {maxLength !== undefined && (
              <span className="n67-line__count">
                {text.length} / {maxLength}
              </span>
            )}
            {removable && filled && (
              <button type="button" className="n67-link" disabled={busy} onClick={() => void save('')}>
                Remove
              </button>
            )}
            <button
              type="button"
              className="n67-link"
              onClick={() => {
                setText(saved);
                setOpen(false);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="n67-btn n67-btn--line"
              disabled={busy || text.trim() === saved}
              onClick={() => void save(text)}
            >
              {busy ? <span className="spinner" aria-hidden="true" /> : 'Save'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
