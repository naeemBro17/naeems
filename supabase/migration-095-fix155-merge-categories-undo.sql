-- ============================================================
-- Fix 155 — UNDO of migration-095 (merged expense categories)
-- ============================================================
-- Puts back what money_category_merge_undo saved: each moved entry goes
-- back to its old category (only if it is still in the category it was
-- moved to), each renamed or archived category gets its old name and
-- archived flag, each Kaarbar import gets its old list. Then the undo
-- table is removed. No amount, date or account changes; it checks itself
-- like the migration and stops with an error if any number would change.
-- Safe to run twice (the second time there is nothing left to undo).
-- ============================================================

BEGIN;

DO $undo$
DECLARE
  v_before  jsonb;
  v_after   jsonb;
  v_off     boolean := false;
BEGIN
  IF to_regclass('public.money_category_merge_undo') IS NULL THEN
    RETURN;
  END IF;

  SELECT jsonb_build_object(
           'count', count(*),
           'total', COALESCE(sum(amount), 0),
           'months', COALESCE((SELECT jsonb_object_agg(m, t) FROM (
              SELECT to_char(entry_date, 'YYYY-MM') AS m, sum(amount) AS t
              FROM money_movements WHERE type = 'expense' GROUP BY 1) x), '{}'::jsonb))
  INTO v_before
  FROM money_movements WHERE type = 'expense';

  IF to_regprocedure('money_month_locked(date)') IS NOT NULL THEN
    EXECUTE $q$SELECT EXISTS (
      SELECT 1 FROM money_movements m JOIN money_category_merge_undo u ON u.kind = 'entry' AND u.ref_id = m.id
      WHERE m.category_id = u.new_category_id AND money_month_locked(m.entry_date))$q$ INTO v_off;
  END IF;
  IF v_off THEN
    ALTER TABLE money_movements DISABLE TRIGGER zz_money_lock;
  END IF;

  -- Names first (a renamed category gets its old name back), then entries.
  UPDATE money_categories c SET name = u.old_name, archived = u.old_archived
  FROM money_category_merge_undo u
  WHERE u.kind = 'category' AND u.ref_id = c.id;

  UPDATE money_movements m SET category_id = u.old_category_id
  FROM money_category_merge_undo u
  WHERE u.kind = 'entry' AND u.ref_id = m.id AND m.category_id = u.new_category_id
    AND EXISTS (SELECT 1 FROM money_categories c WHERE c.id = u.old_category_id);

  UPDATE kaarbar_imports k SET created_categories = u.old_list
  FROM money_category_merge_undo u
  WHERE u.kind = 'import' AND u.ref_id = k.id;

  IF v_off THEN
    ALTER TABLE money_movements ENABLE TRIGGER zz_money_lock;
  END IF;

  SELECT jsonb_build_object(
           'count', count(*),
           'total', COALESCE(sum(amount), 0),
           'months', COALESCE((SELECT jsonb_object_agg(m, t) FROM (
              SELECT to_char(entry_date, 'YYYY-MM') AS m, sum(amount) AS t
              FROM money_movements WHERE type = 'expense' GROUP BY 1) x), '{}'::jsonb))
  INTO v_after
  FROM money_movements WHERE type = 'expense';

  IF v_after IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'Fix 155 undo stopped: the expense numbers would change (before %, after %). Nothing was changed.', v_before, v_after;
  END IF;
END
$undo$;

DROP TABLE IF EXISTS public.money_category_merge_undo;

COMMIT;

SELECT c.name, c.archived, count(m.id) AS entries, COALESCE(-sum(m.amount), 0) AS total
FROM money_categories c
LEFT JOIN money_movements m ON m.category_id = c.id AND m.type = 'expense'
GROUP BY c.id
ORDER BY c.archived, c.name;
