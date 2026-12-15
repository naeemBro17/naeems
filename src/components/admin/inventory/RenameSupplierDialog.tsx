import { useEffect, useRef, useState, type FormEvent } from 'react';
import { renameSupplier } from '../../../lib/inventory/api';
import '../../../styles/fix95-lot.css';

/**
 * Fix 95: Rename supplier — a small dialog inside the page (never a browser
 * prompt). Renames the supplier record; its lots show the new name at once
 * (supplier_rename, Super Admin only, written to the Activity Log). A name
 * another supplier already has is refused by the database.
 */
export function RenameSupplierDialog({
  supplierId,
  currentName,
  onClose,
  onRenamed,
}: {
  supplierId: string;
  currentName: string;
  onClose: () => void;
  onRenamed: (newName: string, lots: number) => void;
}) {
  const [name, setName] = useState(currentName);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.select();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const next = name.trim();
    if (!next) {
      setError('Type the supplier’s name.');
      return;
    }
    if (next === currentName.trim()) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    const answer = await renameSupplier(supplierId, next);
    setSaving(false);
    if (!answer.ok) {
      setError(answer.error ?? 'Could not rename the supplier.');
      return;
    }
    onRenamed(next, answer.data ?? 0);
  };

  return (
    <div className="f95 f95-dlg" role="presentation" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <form className="f95-dlg__box" role="dialog" aria-modal="true" aria-labelledby="f95-rename-title" onSubmit={(e) => void submit(e)} data-testid="f95-rename-dialog">
        <h2 className="f95-dlg__title" id="f95-rename-title">
          Rename supplier
        </h2>
        <p className="f95-sub">Every lot from {currentName} shows the new name.</p>
        <label className="f95-dlg__field">
          <span className="f95-label">
            Name
          </span>
          <input
            ref={inputRef}
            className="f95-field f95-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
            autoComplete="off"
            aria-label="New supplier name"
            data-testid="f95-rename-input"
          />
        </label>
        {error && (
          <p className="f95-error" role="alert" data-testid="f95-rename-error">
            {error}
          </p>
        )}
        <div className="f95-dlg__btns">
          <button type="button" className="f95-cancel" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="f95-save" disabled={saving} data-testid="f95-rename-save">
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
