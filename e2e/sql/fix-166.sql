-- Fix 166 (an optional receipt number on each lot), tested on the database
-- (run by e2e/fix-166.spec.ts through the Supabase command line, right
-- after migration-100 in the same transaction).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. It borrows the newest real lot only inside the
-- transaction: its receipt number is set, set again, cleared and refused,
-- then every cost, stock and profit figure is compared with before. Nothing
-- stays. money_position() is never called.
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
  c_admin   text;
  c_cust    text;
  v_lot     uuid;
  v_code    text;
  v_before  text;
  v_after   text;
  v_acts    integer;
  v_err     text;
  v_saved   text;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  SELECT id INTO v_cust FROM auth.users WHERE lower(email) = lower('{{CUSTOMER_EMAIL}}');
  IF v_admin IS NULL OR v_cust IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test accounts were not found';
  END IF;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;
  c_cust := json_build_object('sub', v_cust, 'role', 'authenticated', 'aal', 'aal1')::text;

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;

  SELECT id, code INTO v_lot, v_code FROM lots WHERE kind <> 'opening' ORDER BY lot_date DESC, code DESC LIMIT 1;
  IF v_lot IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:there is no lot to borrow';
  END IF;

  -- Every cost, stock and profit figure the change could touch.
  EXECUTE $q$CREATE FUNCTION pg_temp.figures() RETURNS text LANGUAGE sql AS $b$
    SELECT md5(concat_ws('|',
      (SELECT json_agg(to_jsonb(l) - 'receipt_no' ORDER BY l.id)::text FROM lots l),
      (SELECT json_agg(to_jsonb(i) ORDER BY i.id)::text FROM lot_items i),
      (SELECT json_agg(to_jsonb(c) ORDER BY c.id)::text FROM lot_costs c),
      (SELECT sum(stock_quantity)::text FROM products),
      (SELECT md5(COALESCE(json_agg(to_jsonb(y) ORDER BY to_jsonb(y)::text)::text, '')) FROM order_item_lots y),
      (SELECT md5(COALESCE(json_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text)::text, '')) FROM order_item_costs x)
    ))
  $b$$q$;
  v_before := pg_temp.figures();

  PERFORM set_config('request.jwt.claims', c_admin, true);
  SELECT count(*) INTO v_acts FROM activity_log WHERE entity_id = v_lot::text AND action = 'inventory.lot_receipt_no';

  -- 1. Saves (spaces trimmed), then the same number again changes nothing.
  PERFORM inventory_set_lot_receipt_no(v_lot, '  E2E-F166-10482 ');
  SELECT receipt_no INTO v_saved FROM lots WHERE id = v_lot;
  PERFORM pg_temp.ck('1 The receipt number is saved, spaces trimmed', v_saved = 'E2E-F166-10482', v_saved);
  PERFORM inventory_set_lot_receipt_no(v_lot, 'E2E-F166-10482');
  SELECT receipt_no INTO v_saved FROM lots WHERE id = v_lot;
  PERFORM pg_temp.ck('1 Running it twice keeps it', v_saved = 'E2E-F166-10482', v_saved);
  PERFORM pg_temp.ck('1 Only one activity line for the two runs',
    (SELECT count(*) FROM activity_log WHERE entity_id = v_lot::text AND action = 'inventory.lot_receipt_no') = v_acts + 1,
    (SELECT count(*)::text FROM activity_log WHERE entity_id = v_lot::text AND action = 'inventory.lot_receipt_no'));
  PERFORM pg_temp.ck('1 The activity line names the lot and the number',
    (SELECT summary FROM activity_log WHERE entity_id = v_lot::text AND action = 'inventory.lot_receipt_no' ORDER BY created_at DESC LIMIT 1)
      = format('Receipt number of lot %s: E2E-F166-10482', v_code), v_code);

  -- 2. A long number keeps its first 60 characters.
  PERFORM inventory_set_lot_receipt_no(v_lot, repeat('7', 70));
  SELECT receipt_no INTO v_saved FROM lots WHERE id = v_lot;
  PERFORM pg_temp.ck('2 A long number is cut to 60 characters', length(v_saved) = 60, length(v_saved)::text);

  -- 3. Clears.
  PERFORM inventory_set_lot_receipt_no(v_lot, '   ');
  SELECT receipt_no INTO v_saved FROM lots WHERE id = v_lot;
  PERFORM pg_temp.ck('3 An empty box clears it', v_saved = '', v_saved);
  PERFORM inventory_set_lot_receipt_no(v_lot, NULL);
  SELECT receipt_no INTO v_saved FROM lots WHERE id = v_lot;
  PERFORM pg_temp.ck('3 No number (null) also clears it', v_saved = '', v_saved);

  -- 4. A lot that does not exist.
  v_err := 'allowed';
  BEGIN
    PERFORM inventory_set_lot_receipt_no('00000000-0000-4000-8000-000000016600', 'X');
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('4 A missing lot is refused', v_err = 'Lot not found.', v_err);

  -- 5. A person without the permission (a customer).
  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_err := 'allowed';
  BEGIN
    PERFORM inventory_set_lot_receipt_no(v_lot, 'E2E-F166-NO');
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('5 A customer is refused', v_err = 'Not authorized.', v_err);
  PERFORM set_config('request.jwt.claims', c_admin, true);
  SELECT receipt_no INTO v_saved FROM lots WHERE id = v_lot;
  PERFORM pg_temp.ck('5 The refused try changed nothing', v_saved = '', v_saved);

  -- 6. Nothing else moved.
  v_after := pg_temp.figures();
  PERFORM pg_temp.ck('6 No cost, stock or profit figure changed', v_after = v_before, v_before || ' / ' || v_after);
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
