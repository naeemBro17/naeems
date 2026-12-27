import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { canOpenSection } from '../../../lib/adminNav';
import { fetchKaarbarStatus, NEEDS_UPDATE, type KaarbarStatus } from '../../../lib/kaarbar/api';
import { AdminPageHeader, EmptyState, SkeletonRows } from '../ui/AdminUi';
import { KaarbarExpensesCard } from '../kaarbar/KaarbarExpensesCard';
import '../../../styles/kaarbar.css';

/**
 * Fix 154: Money → Expenses → Upload PDF. The Kaarbar expense card (PDF or
 * Excel, preview, "Paid from", password, undo), moved here from Import from
 * Kaarbar. Only for whoever may open Import from Kaarbar (Super Admin); the
 * database checks the same again.
 */
export function UploadExpensesView({ onBack }: { onBack: () => void }) {
  const { can, isAdmin } = useAuth();
  const allowed = canOpenSection('kaarbar', { isAdmin, can });
  const [status, setStatus] = useState<KaarbarStatus | null>(null);
  const [error, setError] = useState<{ text: string; needsUpdate: boolean } | null>(null);

  const load = useCallback(async () => {
    const answer = await fetchKaarbarStatus();
    if (answer.ok) {
      setStatus(answer.data);
      setError(null);
    } else {
      setError({ text: answer.error, needsUpdate: answer.needsUpdate });
    }
  }, []);

  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);

  return (
    <section className="inv money kb" aria-label="Upload expenses">
      <AdminPageHeader title="Upload expenses" onBack={onBack} />
      {!allowed ? (
        <EmptyState icon="alert" title="Super Admin only" hint="Ask the Super Admin to upload expenses, or add one with Add expense." />
      ) : error ? (
        error.needsUpdate ? (
          <div className="kb-notice" role="alert" data-testid="kb-needs-update">
            <b>{NEEDS_UPDATE.replace('This needs', 'This screen needs')}</b>
            <span>Run the SQL from the Batch 49 report in the Supabase SQL Editor, then open this page again.</span>
          </div>
        ) : (
          <EmptyState icon="alert" title="Could not load" hint={error.text} />
        )
      ) : !status ? (
        <SkeletonRows rows={4} thumb={false} />
      ) : (
        <KaarbarExpensesCard status={status} onChanged={load} />
      )}
    </section>
  );
}
