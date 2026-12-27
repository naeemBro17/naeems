-- Fix 153 tested on the database (run by e2e/fix-153.spec.ts through the
-- Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. The spec puts migration-093 in front of this
-- file (same transaction, without its BEGIN / COMMIT). Nothing is added to
-- Money (every money call here is refused before it writes), no lot and no
-- order is made, money_position() is not called.
--
-- Checks:
--   A. Part A was stopped (reports/fix-153.txt): every kind of money entry
--      still refuses a future date, and the Kaarbar import still refuses a
--      future profit share. (Fix 154 lets expenses only be dated up to 60
--      days ahead; e2e/fix-154.spec.ts tests those, so they are left out
--      here and this test passes before and after migration-094.)
--   B. lot_pdf_aliases: staff write, read and update (one row per supplier
--      and invoice line); anonymous visitors and customers can't read or
--      write it.
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
GRANT ALL ON t_res TO authenticated, anon;
GRANT ALL ON SEQUENCE t_res_n_seq TO authenticated, anon;

DO $test$
DECLARE
  v_admin   uuid;
  v_cust    uuid;
  v_claims  text;
  v_err     text;
  v_type    text;
  v_p1      uuid;
  v_p2      uuid;
  v_n       integer;
  v_cash    uuid;
  v_ahead   date := money_dhaka_date(now()) + 10;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test admin account was not found';
  END IF;
  -- Staff, with the password typed again just now (the Kaarbar import asks for it).
  v_claims := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2',
    'amr', json_build_array(json_build_object('method', 'password', 'timestamp', extract(epoch FROM now())::bigint)))::text;
  PERFORM set_config('request.jwt.claims', v_claims, true);

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;

  SELECT id INTO v_cash FROM money_accounts WHERE kind = 'cash' AND NOT archived ORDER BY sort_order LIMIT 1;

  -- A. Future dates are still refused for every kind of entry.
  FOREACH v_type IN ARRAY ARRAY['transfer', 'investor_in', 'investor_profit_share', 'investor_capital_back',
                                'owner_withdrawal', 'owner_money_in', 'non_business_in', 'non_business_out',
                                'supplier_payment', 'adjustment'] LOOP
    v_err := NULL;
    BEGIN
      PERFORM money_add_entry(v_type, 100, v_cash, v_ahead, 'e2e fix-153');
    EXCEPTION WHEN OTHERS THEN
      v_err := SQLERRM;
    END;
    PERFORM pg_temp.ck(format('A %s dated 10 days ahead is refused', v_type), v_err = 'The date can''t be in the future.', COALESCE(v_err, 'accepted'));
  END LOOP;

  v_err := NULL;
  BEGIN
    PERFORM kaarbar_import_expenses(jsonb_build_array(jsonb_build_object(
      'bill_no', 'e2e-f153-1', 'date', v_ahead, 'kind', 'owner_withdrawal', 'category', NULL,
      'account_id', v_cash, 'party_id', NULL, 'amount', 100, 'note', 'e2e fix-153')));
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('A Kaarbar import: a future withdrawal row is refused (nothing imported)',
    v_err LIKE '%future date%' AND NOT EXISTS (SELECT 1 FROM money_movements WHERE kaarbar_bill_no = 'e2e-f153-1'),
    COALESCE(v_err, 'accepted'));

  -- B. lot_pdf_aliases.
  SELECT id INTO v_p1 FROM products ORDER BY created_at LIMIT 1;
  SELECT id INTO v_p2 FROM products WHERE id <> v_p1 ORDER BY created_at LIMIT 1;
  PERFORM pg_temp.ck('B The table exists after migration-093', to_regclass('public.lot_pdf_aliases') IS NOT NULL, '');

  EXECUTE 'SET LOCAL ROLE authenticated';
  INSERT INTO lot_pdf_aliases (supplier_key, alias_key, product_id) VALUES ('e2e f153 supplier', 'e2e f153 cleanser 87 ml', v_p1);
  PERFORM pg_temp.ck('B Staff can add a match and read it back',
    (SELECT count(*) FROM lot_pdf_aliases WHERE supplier_key = 'e2e f153 supplier') = 1, '');
  PERFORM pg_temp.ck('B created_by is the staff member',
    (SELECT created_by FROM lot_pdf_aliases WHERE supplier_key = 'e2e f153 supplier') = v_admin, '');
  INSERT INTO lot_pdf_aliases (supplier_key, alias_key, product_id) VALUES ('e2e f153 supplier', 'e2e f153 cleanser 87 ml', v_p2)
  ON CONFLICT (supplier_key, alias_key) DO UPDATE SET product_id = EXCLUDED.product_id, variant_id = EXCLUDED.variant_id;
  SELECT count(*) INTO v_n FROM lot_pdf_aliases WHERE supplier_key = 'e2e f153 supplier';
  PERFORM pg_temp.ck('B Choosing again replaces the match (still one row, new product)',
    v_n = 1 AND (SELECT product_id FROM lot_pdf_aliases WHERE supplier_key = 'e2e f153 supplier') = v_p2, v_n::text);
  v_err := NULL;
  BEGIN
    DELETE FROM lot_pdf_aliases WHERE supplier_key = 'e2e f153 supplier';
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('B Staff can''t delete matches from the app (no delete right)', v_err LIKE '%permission denied%', COALESCE(v_err, 'deleted'));
  EXECUTE 'RESET ROLE';

  EXECUTE 'SET LOCAL ROLE anon';
  v_err := NULL;
  BEGIN
    PERFORM count(*) FROM lot_pdf_aliases;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('B Anonymous: can''t read the matches', v_err LIKE '%permission denied%', COALESCE(v_err, 'allowed'));
  v_err := NULL;
  BEGIN
    INSERT INTO lot_pdf_aliases (supplier_key, alias_key, product_id) VALUES ('e2e f153 anon', 'x', v_p1);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('B Anonymous: can''t add a match', v_err LIKE '%permission denied%', COALESCE(v_err, 'allowed'));
  EXECUTE 'RESET ROLE';

  SELECT p.id INTO v_cust FROM profiles p WHERE p.role = 'customer' AND p.status = 'approved' LIMIT 1;
  IF v_cust IS NULL THEN
    SELECT p.id INTO v_cust FROM profiles p WHERE p.role = 'customer' LIMIT 1;
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cust, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM pg_temp.ck('B A customer login reads no matches', (SELECT count(*) FROM lot_pdf_aliases) = 0,
    (SELECT count(*) FROM lot_pdf_aliases)::text);
  v_err := NULL;
  BEGIN
    INSERT INTO lot_pdf_aliases (supplier_key, alias_key, product_id) VALUES ('e2e f153 customer', 'x', v_p1);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('B A customer login can''t add a match', v_err LIKE '%row-level security%', COALESCE(v_err, 'allowed'));
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', v_claims, true);
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
