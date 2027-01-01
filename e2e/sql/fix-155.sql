-- Fix 155 (duplicate expense categories become one), tested on the
-- database (run by e2e/fix-155.spec.ts through the Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up expenses are added ("E2E F155 …").
-- A month is locked only inside this transaction. money_position() is
-- read only inside it. The spec puts the migration and its undo below
-- (marked MIGRATION and UNDO; without BEGIN / COMMIT / the last SELECT).
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
CREATE TEMP TABLE t_snap (tag text PRIMARY KEY, nums jsonb, diff numeric, cats jsonb) ON COMMIT DROP;
CREATE TEMP TABLE t_ids (tag text PRIMARY KEY, id uuid) ON COMMIT DROP;

CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
  LANGUAGE sql AS $$ INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, '')) $$;
CREATE FUNCTION pg_temp.cat(p_name text) RETURNS uuid
  LANGUAGE sql AS $$ SELECT id FROM money_categories WHERE kaarbar_name_key(name) = kaarbar_name_key(p_name) ORDER BY archived, sort_order LIMIT 1 $$;
-- Count, total and every month's total of the expenses, and each
-- category's name + archived flag.
CREATE FUNCTION pg_temp.snap(p_tag text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO t_snap (tag, nums, diff, cats)
  SELECT p_tag,
         (SELECT jsonb_build_object('count', count(*), 'total', COALESCE(sum(amount), 0),
                   'months', COALESCE((SELECT jsonb_object_agg(m, t) FROM (SELECT to_char(entry_date, 'YYYY-MM') m, sum(amount) t
                                       FROM money_movements WHERE type = 'expense' GROUP BY 1) x), '{}'::jsonb))
          FROM money_movements WHERE type = 'expense'),
         (money_position() ->> 'difference')::numeric,
         (SELECT jsonb_object_agg(id, jsonb_build_object('name', name, 'archived', archived)) FROM money_categories)
  ON CONFLICT (tag) DO UPDATE SET nums = EXCLUDED.nums, diff = EXCLUDED.diff, cats = EXCLUDED.cats
$$;

-- The live shop already ran migration-095, and its undo table holds the
-- real merge. Undo it first (inside this rolled-back transaction), so the
-- test always starts from the shop as it was before Fix 155 (Fix 178).
{{UNDO}}

DO $setup$
DECLARE
  v_admin uuid;
  v_acc   uuid;
  v_id    uuid;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test admin account was not found';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  SELECT id INTO v_acc FROM money_accounts WHERE NOT archived ORDER BY sort_order LIMIT 1;

  -- The names this test needs (made up here if the database has none).
  INSERT INTO money_categories (name, sort_order)
  SELECT n, 900 FROM unnest(ARRAY['Bank Fees', 'Bank & mobile fees', 'Subscriptions', 'Customer gifts & offers', 'Salaries & bonus', 'Salaries']) n
  WHERE pg_temp.cat(n) IS NULL;
  -- "Customers Gifts / …" is missing in this test: the other one is renamed to it.
  UPDATE money_movements SET category_id = pg_temp.cat('Customer gifts & offers')
  WHERE category_id = pg_temp.cat('Customers Gifts / Disbursement / Offer');
  UPDATE money_categories SET name = 'E2E F155 old customers gifts', archived = true WHERE id = pg_temp.cat('Customers Gifts / Disbursement / Offer');
  -- "Subscriptions (Ai / Services)" starts archived: it must come back.
  UPDATE money_categories SET archived = true WHERE id = pg_temp.cat('Subscriptions (Ai / Services)');
  INSERT INTO money_categories (name, sort_order, archived)
  SELECT 'Subscriptions (Ai / Services)', 901, true WHERE pg_temp.cat('Subscriptions (Ai / Services)') IS NULL;

  INSERT INTO t_ids VALUES
    ('bank_from', pg_temp.cat('Bank & mobile fees')), ('bank_keep', pg_temp.cat('Bank Fees')),
    ('subs_from', pg_temp.cat('Subscriptions')), ('subs_keep', pg_temp.cat('Subscriptions (Ai / Services)')),
    ('gift_from', pg_temp.cat('Customer gifts & offers')), ('bonus', pg_temp.cat('Salaries & bonus')),
    ('salaries', pg_temp.cat('Salaries'));

  -- Made-up expenses: one in October (locked below), others in December.
  INSERT INTO money_movements (entry_date, account_id, amount, type, category_id, note, created_by_username)
  VALUES ('2026-10-15', v_acc, -111.11, 'expense', pg_temp.cat('Bank & mobile fees'), 'E2E F155 locked bank', 'e2e')
  RETURNING id INTO v_id;
  INSERT INTO t_ids VALUES ('locked_entry', v_id);
  INSERT INTO money_movements (entry_date, account_id, amount, type, category_id, note, created_by_username)
  VALUES ('2026-12-02', v_acc, -222.22, 'expense', pg_temp.cat('Bank & mobile fees'), 'E2E F155 bank', 'e2e'),
         ('2026-12-03', v_acc, -333.33, 'expense', pg_temp.cat('Subscriptions'), 'E2E F155 subs', 'e2e'),
         ('2026-12-04', v_acc, -444.44, 'expense', pg_temp.cat('Customer gifts & offers'), 'E2E F155 gift', 'e2e'),
         ('2026-12-05', v_acc, -555.55, 'expense', pg_temp.cat('Salaries & bonus'), 'E2E F155 bonus', 'e2e');

  -- October locked (only in this transaction).
  INSERT INTO money_month_locks (month, locked, locked_at, locked_by_username) VALUES ('2026-10-01', true, now(), 'e2e')
  ON CONFLICT (month) DO UPDATE SET locked = true;

  -- A Kaarbar import that "made" Subscriptions: its list must drop it.
  UPDATE kaarbar_imports SET created_categories = created_categories || pg_temp.cat('Subscriptions')
  WHERE id = (SELECT id FROM kaarbar_imports ORDER BY created_at LIMIT 1);

  PERFORM pg_temp.snap('before');
END
$setup$;

{{MIGRATION}}

DO $after1$
DECLARE
  v_b t_snap%ROWTYPE;
  v_a t_snap%ROWTYPE;
  id_of jsonb := (SELECT jsonb_object_agg(tag, id) FROM t_ids);
BEGIN
  PERFORM pg_temp.snap('after1');
  SELECT * INTO v_b FROM t_snap WHERE tag = 'before';
  SELECT * INTO v_a FROM t_snap WHERE tag = 'after1';
  PERFORM pg_temp.ck('1 Count, total and every month the same', v_a.nums = v_b.nums, v_a.nums::text);
  PERFORM pg_temp.ck('2 Balance check difference the same', v_a.diff IS NOT DISTINCT FROM v_b.diff, format('%s / %s', v_b.diff, v_a.diff));
  PERFORM pg_temp.ck('3 Bank & mobile fees entries now in Bank Fees',
    NOT EXISTS (SELECT 1 FROM money_movements WHERE category_id = (id_of ->> 'bank_from')::uuid)
    AND EXISTS (SELECT 1 FROM money_movements WHERE note = 'E2E F155 bank' AND category_id = (id_of ->> 'bank_keep')::uuid));
  PERFORM pg_temp.ck('4 The entry in a locked month moved too',
    (SELECT category_id FROM money_movements WHERE id = (id_of ->> 'locked_entry')::uuid) = (id_of ->> 'bank_keep')::uuid);
  PERFORM pg_temp.ck('5 The month-lock trigger is on again',
    (SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'money_movements'::regclass AND tgname = 'zz_money_lock') = 'O');
  PERFORM pg_temp.ck('6 Subscriptions entries in Subscriptions (Ai / Services), which is no longer archived',
    (SELECT category_id FROM money_movements WHERE note = 'E2E F155 subs') = (id_of ->> 'subs_keep')::uuid
    AND NOT (SELECT archived FROM money_categories WHERE id = (id_of ->> 'subs_keep')::uuid));
  PERFORM pg_temp.ck('7 Customer gifts & offers renamed to Kaarbar''s name, not archived',
    (SELECT name || '/' || archived FROM money_categories WHERE id = (id_of ->> 'gift_from')::uuid) = 'Customers Gifts / Disbursement / Offer/false',
    (SELECT name FROM money_categories WHERE id = (id_of ->> 'gift_from')::uuid));
  PERFORM pg_temp.ck('8 The emptied categories are archived, not deleted',
    (SELECT bool_and(archived) AND count(*) = 2 FROM money_categories WHERE id IN ((id_of ->> 'bank_from')::uuid, (id_of ->> 'subs_from')::uuid)));
  PERFORM pg_temp.ck('9 Salaries & bonus is now Bonus (same id, same entries)',
    (SELECT name FROM money_categories WHERE id = (id_of ->> 'bonus')::uuid) = 'Bonus'
    AND (SELECT category_id FROM money_movements WHERE note = 'E2E F155 bonus') = (id_of ->> 'bonus')::uuid);
  PERFORM pg_temp.ck('10 Nothing moved to Salaries',
    (v_a.nums IS NOT NULL) AND NOT EXISTS (
      SELECT 1 FROM money_category_merge_undo WHERE kind = 'entry' AND new_category_id = (id_of ->> 'salaries')::uuid));
  PERFORM pg_temp.ck('11 The Kaarbar import list no longer holds the archived category',
    NOT EXISTS (SELECT 1 FROM kaarbar_imports WHERE (id_of ->> 'subs_from')::uuid = ANY (created_categories)));
  PERFORM pg_temp.ck('12 The undo table is staff only (RLS on, nothing for anon)',
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'money_category_merge_undo'::regclass)
    AND NOT has_table_privilege('anon', 'money_category_merge_undo', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'money_category_merge_undo', 'UPDATE'));
END
$after1$;

-- Safe to run twice.
{{MIGRATION}}

DO $after2$
DECLARE
  v_1 t_snap%ROWTYPE;
  v_2 t_snap%ROWTYPE;
BEGIN
  PERFORM pg_temp.snap('after2');
  SELECT * INTO v_1 FROM t_snap WHERE tag = 'after1';
  SELECT * INTO v_2 FROM t_snap WHERE tag = 'after2';
  PERFORM pg_temp.ck('13 A second run changes nothing', v_1.nums = v_2.nums AND v_1.cats = v_2.cats AND v_1.diff IS NOT DISTINCT FROM v_2.diff);
END
$after2$;

{{UNDO}}

DO $undone$
DECLARE
  v_b t_snap%ROWTYPE;
  v_u t_snap%ROWTYPE;
  id_of jsonb := (SELECT jsonb_object_agg(tag, id) FROM t_ids);
BEGIN
  PERFORM pg_temp.snap('undone');
  SELECT * INTO v_b FROM t_snap WHERE tag = 'before';
  SELECT * INTO v_u FROM t_snap WHERE tag = 'undone';
  PERFORM pg_temp.ck('14 Undo: count, total and every month the same', v_u.nums = v_b.nums);
  PERFORM pg_temp.ck('15 Undo: Balance check difference the same', v_u.diff IS NOT DISTINCT FROM v_b.diff);
  PERFORM pg_temp.ck('16 Undo: every category name and archived flag as before', v_u.cats = v_b.cats);
  PERFORM pg_temp.ck('17 Undo: each entry back in its old category',
    (SELECT category_id FROM money_movements WHERE note = 'E2E F155 bank') = (id_of ->> 'bank_from')::uuid
    AND (SELECT category_id FROM money_movements WHERE id = (id_of ->> 'locked_entry')::uuid) = (id_of ->> 'bank_from')::uuid
    AND (SELECT category_id FROM money_movements WHERE note = 'E2E F155 subs') = (id_of ->> 'subs_from')::uuid);
  PERFORM pg_temp.ck('18 Undo: the Kaarbar import list as before',
    NOT EXISTS (SELECT 1 FROM kaarbar_imports LIMIT 1)
    OR EXISTS (SELECT 1 FROM kaarbar_imports WHERE (id_of ->> 'subs_from')::uuid = ANY (created_categories)));
  PERFORM pg_temp.ck('19 Undo: the undo table is gone, the lock trigger is on',
    to_regclass('public.money_category_merge_undo') IS NULL
    AND (SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'money_movements'::regclass AND tgname = 'zz_money_lock') = 'O');
END
$undone$;

-- The undo is safe to run twice (nothing left to undo).
{{UNDO}}

DO $undone2$
DECLARE
  v_b t_snap%ROWTYPE;
  v_u t_snap%ROWTYPE;
BEGIN
  PERFORM pg_temp.snap('undone2');
  SELECT * INTO v_b FROM t_snap WHERE tag = 'before';
  SELECT * INTO v_u FROM t_snap WHERE tag = 'undone2';
  PERFORM pg_temp.ck('20 Undo twice changes nothing', v_u.nums = v_b.nums AND v_u.cats = v_b.cats);
END
$undone2$;

SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
