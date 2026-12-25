import { useCallback, useId, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
// Fix 149: loaded with the box itself, so every admin screen that shows one
// (some open outside the admin page, e.g. /admin/products/new) has it.
import '../../styles/fix149-dropzone.css';

interface FileDropAreaProps {
  /** Same value as the old <input accept="...">, e.g. "image/*" or "video/mp4,video/webm". */
  accept: string;
  multiple?: boolean;
  disabled?: boolean;
  /** Called with the chosen or dropped files. Must be the SAME function the old input's onChange used. */
  onFiles: (files: File[]) => void;
  /** Spoken name for screen readers, e.g. "Upload logo". */
  label: string;
  /** What the box shows. Hints are added under it automatically. */
  children?: ReactNode;
  className?: string;
  /** Keep an existing data-testid on the real <input type="file"> so old tests keep working. */
  inputTestId?: string;
}

/** True when a dropped file matches the accept list ("image/*", "video/mp4", ".pdf"). */
export function fileMatchesAccept(file: File, accept: string): boolean {
  const rules = accept.split(',').map((r) => r.trim().toLowerCase()).filter(Boolean);
  if (rules.length === 0) return true;
  const type = file.type.toLowerCase();
  const name = file.name.toLowerCase();
  return rules.some((rule) => {
    if (rule.startsWith('.')) return name.endsWith(rule);
    if (rule.endsWith('/*')) return type.startsWith(rule.slice(0, -1));
    return type === rule;
  });
}

export function FileDropArea({
  accept,
  multiple = false,
  disabled = false,
  onFiles,
  label,
  children,
  className,
  inputTestId,
}: FileDropAreaProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const [over, setOver] = useState(false);
  const [wrong, setWrong] = useState(false);
  const depth = useRef(0);

  const open = useCallback(() => {
    if (!disabled) inputRef.current?.click();
  }, [disabled]);

  const take = useCallback(
    (list: FileList | File[]) => {
      const all = Array.from(list);
      const ok = all.filter((f) => fileMatchesAccept(f, accept));
      setWrong(all.length > 0 && ok.length === 0);
      if (ok.length === 0) return;
      onFiles(multiple ? ok : ok.slice(0, 1));
    },
    [accept, multiple, onFiles]
  );

  const onDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (disabled || !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    depth.current += 1;
    setOver(true);
  };
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (disabled || !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = () => {
    depth.current = Math.max(0, depth.current - 1);
    if (depth.current === 0) setOver(false);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    depth.current = 0;
    setOver(false);
    if (e.dataTransfer.files.length > 0) take(e.dataTransfer.files);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  };

  return (
    <div
      className={`file-drop${over ? ' file-drop--over' : ''}${wrong ? ' file-drop--wrong' : ''}${disabled ? ' file-drop--disabled' : ''}${className ? ` ${className}` : ''}`}
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-describedby={hintId}
      aria-disabled={disabled}
      onClick={(e) => {
        // Small buttons inside the box (Replace, Remove, links) keep their own job.
        if ((e.target as HTMLElement).closest('button, a, input, select, textarea')) return;
        open();
      }}
      onKeyDown={onKey}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {children}
      <span className="file-drop__hint" id={hintId}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 16V4M7 9l5-5 5 5M5 20h14" />
        </svg>
        <span className="file-drop__tap">Tap to upload</span>
        <span className="file-drop__click">Drag a file here, or click to choose</span>
        {wrong ? <span className="file-drop__wrong" role="alert">That file type is not allowed here.</span> : null}
      </span>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        hidden
        data-testid={inputTestId}
        onChange={(e) => {
          if (e.target.files) take(e.target.files);
          e.target.value = '';
        }}
      />
    </div>
  );
}
