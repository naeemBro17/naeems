import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useToast } from '../../../hooks/useToast';
import { fetchCategories, saveCategory } from '../../../lib/money/api';
import type { MoneyCategory } from '../../../lib/money/types';
import { AdminPageHeader, ListGroup, ListRow, SkeletonRows } from '../ui/AdminUi';

/**
 * Batch 41 Part 2.1: the expense categories — rename, add, archive (an
 * archived category keeps its old expenses). Profit share and courier
 * can't be categories (the database refuses them too). Batch 45: weight /
 * cargo is an ordinary expense now (it is not part of product cost).
 */
export function CategoriesView({ onBack }: { onBack: () => void }) {
  const { showToast } = useToast();
  const [list, setList] = useState<MoneyCategory[] | null>(null);
  const [editing, setEditing] = useState<MoneyCategory | 'new' | null>(null);
  const [name, setName] = useState('');
  const [archived, setArchived] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const answer = await fetchCategories();
    setList(answer.kind === 'ready' ? answer.data : []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const start = (c: MoneyCategory | 'new') => {
    setEditing(c);
    setName(c === 'new' ? '' : c.name);
    setArchived(c === 'new' ? false : c.archived);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    const answer = await saveCategory(editing === 'new' ? null : editing.id, name, archived);
    setSaving(false);
    if (!answer.ok) {
      showToast(answer.error ?? 'Could not save', 'error');
      return;
    }
    showToast('Category saved');
    setEditing(null);
    await load();
  };

  return (
    <section className="inv money" aria-label="Expense categories">
      <AdminPageHeader title="Expense categories" onBack={onBack} />
      {list === null ? (
        <SkeletonRows rows={6} thumb={false} />
      ) : (
        <ListGroup>
          {list.map((c) => (
            <ListRow key={c.id} label={`${c.name}${c.archived ? ' (archived)' : ''}`} onClick={() => start(c)} />
          ))}
          <ListRow label="Add a category" onClick={() => start('new')} />
        </ListGroup>
      )}
      <p className="inv-muted">
        Not categories on purpose: courier and COD fees (they are in each order&apos;s profit), investor profit share and your withdrawals
        (not expenses). Weight / cargo is an ordinary expense: add a category for it.
      </p>
      {editing && (
        <form className="adm-ocard inv-stack" onSubmit={save} noValidate>
          <label className="form-field">
            <span className="form-label">Name</span>
            <input className="form-input" value={name} onChange={(e) => setName(e.target.value)} aria-label="Category name" />
          </label>
          {editing !== 'new' && (
            <label className="inv-check">
              <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Archived (not offered for new expenses)
            </label>
          )}
          <div className="inv-actions">
            <button type="button" className="adm-btn" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button type="submit" className="adm-btn adm-btn--primary" disabled={saving}>
              {saving ? <span className="spinner" aria-hidden="true" /> : 'Save category'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
