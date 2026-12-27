-- ============================================================
-- Fix 155 — duplicate expense categories become one
-- ============================================================
-- Run ONCE in the Supabase SQL Editor. Safe to run twice.
--
-- The site's own default categories and the names Kaarbar's PDF uses sat
-- side by side, so one kind of cost was split in two. This keeps Kaarbar's
-- exact name (so PDF imports keep matching) and moves the other one's
-- entries into it:
--   Bank Fees                              <- Bank & mobile fees
--   Subscriptions (Ai / Services)          <- Subscriptions
--   Customers Gifts / Disbursement / Offer <- Customer gifts & offers
-- Salaries and Bonus stay two categories: "Salaries & bonus" is renamed
-- "Bonus" (or merged into an existing "Bonus"). Nothing moves to Salaries.
--
-- What changes: only money_movements.category_id of the moved entries,
-- category names, and the archived flag (an emptied category is archived,
-- never deleted). No amount, date or account changes. Each moved entry's
-- old category is saved in money_category_merge_undo so the undo file can
-- put it back. If a moved entry sits in a locked month, the month-lock
-- trigger is turned off for this one transaction only and turned on again
-- before COMMIT.
--
-- It checks itself: unless the number of expense entries, their total and
-- the total of every month are the same before and after, it stops with an
-- error and nothing is changed.
-- ============================================================

BEGIN;

-- The undo record (staff only): what each moved entry, renamed or archived
-- category and Kaarbar import list was before Fix 155.
CREATE TABLE IF NOT EXISTS public.money_category_merge_undo (
  kind             text NOT NULL CHECK (kind IN ('entry', 'category', 'import')),
  ref_id           uuid NOT NULL,
  old_category_id  uuid,
  new_category_id  uuid,
  old_name         text,
  old_archived     boolean,
  old_list         uuid[],
  saved_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, ref_id)
);

ALTER TABLE public.money_category_merge_undo ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS money_category_merge_undo_read ON public.money_category_merge_undo;
CREATE POLICY money_category_merge_undo_read ON public.money_category_merge_undo
  FOR SELECT TO authenticated USING (money_can_view());
REVOKE ALL ON public.money_category_merge_undo FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.money_category_merge_undo TO authenticated;
GRANT ALL ON public.money_category_merge_undo TO service_role;

DO $merge$
DECLARE
  v_before   jsonb;
  v_after    jsonb;
  v_locked   boolean := false;
  v_off      boolean := false;
  v_pair     text[];
  v_keep     uuid;
  v_from     uuid;
  v_pairs    text[][] := ARRAY[
    ARRAY['Bank Fees', 'Bank & mobile fees'],
    ARRAY['Subscriptions (Ai / Services)', 'Subscriptions'],
    ARRAY['Customers Gifts / Disbursement / Offer', 'Customer gifts & offers'],
    ARRAY['Bonus', 'Salaries & bonus']
  ];
BEGIN
  -- The numbers that must not change.
  SELECT jsonb_build_object(
           'count', count(*),
           'total', COALESCE(sum(amount), 0),
           'months', COALESCE((SELECT jsonb_object_agg(m, t) FROM (
              SELECT to_char(entry_date, 'YYYY-MM') AS m, sum(amount) AS t
              FROM money_movements WHERE type = 'expense' GROUP BY 1) x), '{}'::jsonb))
  INTO v_before
  FROM money_movements WHERE type = 'expense';

  -- Is any entry that will move in a locked month?
  IF to_regprocedure('money_month_locked(date)') IS NOT NULL THEN
    FOREACH v_pair SLICE 1 IN ARRAY v_pairs LOOP
      SELECT id INTO v_keep FROM money_categories
      WHERE kaarbar_name_key(name) = kaarbar_name_key(v_pair[1]) ORDER BY archived, sort_order LIMIT 1;
      SELECT id INTO v_from FROM money_categories
      WHERE kaarbar_name_key(name) = kaarbar_name_key(v_pair[2]) AND id IS DISTINCT FROM v_keep ORDER BY archived, sort_order LIMIT 1;
      IF v_keep IS NOT NULL AND v_from IS NOT NULL THEN
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM money_movements WHERE category_id = $1 AND money_month_locked(entry_date))'
          INTO v_locked USING v_from;
        IF v_locked THEN
          v_off := true;
        END IF;
      END IF;
    END LOOP;
  END IF;
  IF v_off THEN
    ALTER TABLE money_movements DISABLE TRIGGER zz_money_lock;
  END IF;

  FOREACH v_pair SLICE 1 IN ARRAY v_pairs LOOP
    SELECT id INTO v_keep FROM money_categories
    WHERE kaarbar_name_key(name) = kaarbar_name_key(v_pair[1]) ORDER BY archived, sort_order LIMIT 1;
    SELECT id INTO v_from FROM money_categories
    WHERE kaarbar_name_key(name) = kaarbar_name_key(v_pair[2]) AND id IS DISTINCT FROM v_keep ORDER BY archived, sort_order LIMIT 1;

    IF v_keep IS NULL AND v_from IS NOT NULL THEN
      -- Only the other name exists: it becomes the kept name.
      INSERT INTO money_category_merge_undo (kind, ref_id, old_name, old_archived)
      SELECT 'category', id, name, archived FROM money_categories WHERE id = v_from
      ON CONFLICT (kind, ref_id) DO NOTHING;
      UPDATE money_categories SET name = v_pair[1], archived = false WHERE id = v_from;
    ELSIF v_keep IS NOT NULL THEN
      -- The kept category is never archived.
      IF EXISTS (SELECT 1 FROM money_categories WHERE id = v_keep AND archived) THEN
        INSERT INTO money_category_merge_undo (kind, ref_id, old_name, old_archived)
        SELECT 'category', id, name, archived FROM money_categories WHERE id = v_keep
        ON CONFLICT (kind, ref_id) DO NOTHING;
        UPDATE money_categories SET archived = false WHERE id = v_keep;
      END IF;
      IF v_from IS NOT NULL THEN
        -- Move its entries (category only), then archive it.
        INSERT INTO money_category_merge_undo (kind, ref_id, old_category_id, new_category_id)
        SELECT 'entry', id, category_id, v_keep FROM money_movements WHERE category_id = v_from
        ON CONFLICT (kind, ref_id) DO NOTHING;
        UPDATE money_movements SET category_id = v_keep WHERE category_id = v_from;

        INSERT INTO money_category_merge_undo (kind, ref_id, old_name, old_archived)
        SELECT 'category', id, name, archived FROM money_categories WHERE id = v_from
        ON CONFLICT (kind, ref_id) DO NOTHING;
        UPDATE money_categories SET archived = true WHERE id = v_from;

        -- A Kaarbar import's undo deletes the empty categories it made; the
        -- archived one must stay (so this file's undo can use it again).
        INSERT INTO money_category_merge_undo (kind, ref_id, old_list)
        SELECT 'import', id, created_categories FROM kaarbar_imports WHERE v_from = ANY (created_categories)
        ON CONFLICT (kind, ref_id) DO NOTHING;
        UPDATE kaarbar_imports SET created_categories = array_remove(created_categories, v_from)
        WHERE v_from = ANY (created_categories);
      END IF;
    END IF;
  END LOOP;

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
    RAISE EXCEPTION 'Fix 155 stopped: the expense numbers would change (before %, after %). Nothing was changed.', v_before, v_after;
  END IF;
END
$merge$;

COMMIT;

-- What it did: every expense category, its entries and total.
SELECT c.name, c.archived, count(m.id) AS entries, COALESCE(-sum(m.amount), 0) AS total
FROM money_categories c
LEFT JOIN money_movements m ON m.category_id = c.id AND m.type = 'expense'
GROUP BY c.id
ORDER BY c.archived, c.name;
