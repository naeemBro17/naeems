-- Fix 169 (the map of Bangladesh on the admin Home: admin_order_map*,
-- order_map_places), tested on the database (run by e2e/fix-169.spec.ts
-- through the Supabase command line, right after migration-102 has run TWICE
-- in the same transaction).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. The district it chooses for one customer and the
-- test customer made staff exist only inside the transaction.
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK. Details hold
-- numbers only, never a name, a phone or a customer key.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
GRANT ALL ON t_res TO authenticated, anon, service_role;
GRANT ALL ON SEQUENCE t_res_n_seq TO authenticated, anon, service_role;

DO $test$
DECLARE
  v_admin    uuid;
  v_cust     uuid;
  c_admin    text;
  c_cust     text;
  c_staff    text;
  v_orders   bigint;
  v_map      jsonb;
  v_map2     jsonb;
  v_missing  jsonb;
  v_missing2 jsonb;
  v_sum      bigint;
  v_row      jsonb;
  v_key      text;
  v_n        bigint;
  v_district text;
  v_before   bigint;
  v_after    bigint;
  v_hash     text;
  v_hash2    text;
  v_err      text;
  v_fn       text;
  v_places0  bigint;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  SELECT id INTO v_cust FROM auth.users WHERE lower(email) = lower('{{CUSTOMER_EMAIL}}');
  IF v_admin IS NULL OR v_cust IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the admin or customer test account was not found';
  END IF;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;
  c_cust := json_build_object('sub', v_cust, 'role', 'authenticated')::text;
  c_staff := json_build_object('sub', v_cust, 'role', 'authenticated', 'aal', 'aal2')::text;

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;

  SELECT md5(COALESCE(string_agg(o::text, '|' ORDER BY o.id), '')) INTO v_hash FROM orders o;

  -- 1. After two runs: the table is there, row security on, nobody but the
  --    functions may touch it.
  PERFORM pg_temp.ck('1 Table order_map_places is there with row security on',
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.order_map_places'::regclass), '');
  PERFORM pg_temp.ck('1 anon and authenticated have no right on the table',
    NOT (has_table_privilege('anon', 'public.order_map_places', 'SELECT') OR has_table_privilege('anon', 'public.order_map_places', 'INSERT')
      OR has_table_privilege('authenticated', 'public.order_map_places', 'SELECT') OR has_table_privilege('authenticated', 'public.order_map_places', 'INSERT')
      OR has_table_privilege('authenticated', 'public.order_map_places', 'UPDATE') OR has_table_privilege('authenticated', 'public.order_map_places', 'DELETE')), '');
  -- Since Fix 169 Naeem saves real districts here, so every count below is
  -- measured from the rows already on the live shop (Fix 178).
  SELECT count(*) INTO v_places0 FROM order_map_places;
  PERFORM pg_temp.ck('1 The rows already saved can be counted', v_places0 IS NOT NULL, v_places0 || ' rows');

  -- 2. The Super Admin gets an answer that adds up to every order that is
  --    not cancelled or returned.
  PERFORM set_config('request.jwt.claims', c_admin, true);
  SET LOCAL ROLE authenticated;
  v_map := admin_order_map();
  v_missing := admin_order_map_missing();
  RESET ROLE;
  SELECT count(*) INTO v_orders FROM orders WHERE status NOT IN ('cancelled', 'returned');
  SELECT COALESCE(sum((d ->> 'orders')::bigint), 0) INTO v_sum FROM jsonb_array_elements(v_map -> 'districts') d;
  PERFORM pg_temp.ck('2 admin_order_map answers for the Super Admin', v_map ? 'districts' AND v_map ? 'missing',
    jsonb_array_length(v_map -> 'districts') || ' district names');
  PERFORM pg_temp.ck('2 Districts plus missing = orders not cancelled or returned',
    v_sum + (v_map ->> 'missing')::bigint = v_orders,
    v_sum || ' in districts + ' || (v_map ->> 'missing') || ' missing = ' || (v_sum + (v_map ->> 'missing')::bigint) || ' / ' || v_orders || ' orders');
  SELECT COALESCE(sum((m ->> 'orders')::bigint), 0) INTO v_n FROM jsonb_array_elements(v_missing) m;
  PERFORM pg_temp.ck('2 The list of customers with no address holds exactly the missing orders',
    v_n = (v_map ->> 'missing')::bigint, jsonb_array_length(v_missing) || ' customers, ' || v_n || ' orders');

  -- 3. Refused: staff without "View profit & costs", a customer, anon.
  UPDATE profiles SET role = 'moderator', status = 'approved' WHERE id = v_cust;
  INSERT INTO staff_members (id, username, full_name, permissions, is_disabled)
  VALUES (v_cust, 'e2e.f169.staff', 'E2E F169 staff', ARRAY['view_orders'], false)
  ON CONFLICT (id) DO UPDATE SET permissions = EXCLUDED.permissions, role_id = NULL, is_disabled = false;
  FOREACH v_fn IN ARRAY ARRAY['admin_order_map()', 'admin_order_map_missing()', $q$admin_set_order_map_place('p:0000000000', 'Dhaka')$q$] LOOP
    v_err := NULL;
    BEGIN
      PERFORM set_config('request.jwt.claims', c_staff, true);
      SET LOCAL ROLE authenticated;
      EXECUTE 'SELECT ' || v_fn;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
    END;
    RESET ROLE;
    PERFORM pg_temp.ck('3 Staff without View profit & costs refused: ' || split_part(v_fn, '(', 1), v_err = 'Not authorized.', COALESCE(v_err, 'it answered'));
  END LOOP;
  DELETE FROM staff_members WHERE id = v_cust;
  UPDATE profiles SET role = 'customer' WHERE id = v_cust;
  FOREACH v_fn IN ARRAY ARRAY['admin_order_map()', 'admin_order_map_missing()', $q$admin_set_order_map_place('p:0000000000', 'Dhaka')$q$] LOOP
    v_err := NULL;
    BEGIN
      PERFORM set_config('request.jwt.claims', c_cust, true);
      SET LOCAL ROLE authenticated;
      EXECUTE 'SELECT ' || v_fn;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
    END;
    RESET ROLE;
    PERFORM pg_temp.ck('3 A customer refused: ' || split_part(v_fn, '(', 1), v_err = 'Not authorized.', COALESCE(v_err, 'it answered'));
    v_err := NULL;
    BEGIN
      PERFORM set_config('request.jwt.claims', '', true);
      SET LOCAL ROLE anon;
      EXECUTE 'SELECT ' || v_fn;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
    END;
    RESET ROLE;
    PERFORM pg_temp.ck('3 anon refused: ' || split_part(v_fn, '(', 1), v_err LIKE 'permission denied%', COALESCE(v_err, 'it answered'));
  END LOOP;
  PERFORM pg_temp.ck('3 Nothing was kept by the refused calls', (SELECT count(*) FROM order_map_places) = v_places0, '');

  -- 4. Choosing a district moves only that customer's orders out of missing.
  v_row := v_missing -> 0;
  IF v_row IS NULL THEN
    PERFORM pg_temp.ck('4 A customer with no address to try it on', true, 'none on the live shop: step skipped');
  ELSE
    v_key := v_row ->> 'key';
    v_n := (v_row ->> 'orders')::bigint;
    -- A district other than the one the customer already has, so the
    -- count for it can be compared.
    v_district := CASE WHEN COALESCE(v_row ->> 'guess', '') = 'Bandarban' THEN 'Rangamati' ELSE 'Bandarban' END;
    SELECT COALESCE(sum((d ->> 'orders')::bigint), 0) INTO v_before FROM jsonb_array_elements(v_map -> 'districts') d WHERE d ->> 'district' = v_district;
    PERFORM set_config('request.jwt.claims', c_admin, true);
    SET LOCAL ROLE authenticated;
    PERFORM admin_set_order_map_place(v_key, v_district);
    v_map2 := admin_order_map();
    v_missing2 := admin_order_map_missing();
    RESET ROLE;
    SELECT COALESCE(sum((d ->> 'orders')::bigint), 0) INTO v_after FROM jsonb_array_elements(v_map2 -> 'districts') d WHERE d ->> 'district' = v_district;
    PERFORM pg_temp.ck('4 Missing went down by exactly that customer''s orders',
      (v_map ->> 'missing')::bigint - (v_map2 ->> 'missing')::bigint = v_n,
      (v_map ->> 'missing') || ' -> ' || (v_map2 ->> 'missing') || ', customer has ' || v_n);
    PERFORM pg_temp.ck('4 The chosen district went up by the same number', v_after - v_before = v_n, v_before || ' -> ' || v_after);
    PERFORM pg_temp.ck('4 That customer left the list, every other one stayed',
      NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_missing2) m WHERE m ->> 'key' = v_key)
      AND jsonb_array_length(v_missing2) = jsonb_array_length(v_missing) - 1
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_missing) a
        WHERE a ->> 'key' <> v_key
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_missing2) b WHERE b ->> 'key' = a ->> 'key' AND b ->> 'orders' = a ->> 'orders')),
      jsonb_array_length(v_missing) || ' -> ' || jsonb_array_length(v_missing2) || ' customers');
    PERFORM pg_temp.ck('4 One row kept, with who saved it', (SELECT count(*) FROM order_map_places WHERE place_key = v_key AND updated_by = v_admin) = 1
      AND (SELECT count(*) FROM order_map_places) = v_places0 + 1, '');
    -- Choosing again changes the row; an empty district takes it away.
    PERFORM set_config('request.jwt.claims', c_admin, true);
    SET LOCAL ROLE authenticated;
    PERFORM admin_set_order_map_place(v_key, 'Sylhet');
    RESET ROLE;
    PERFORM pg_temp.ck('4 Choosing again changes the same row', (SELECT district FROM order_map_places WHERE place_key = v_key) = 'Sylhet'
      AND (SELECT count(*) FROM order_map_places) = v_places0 + 1, '');
    PERFORM set_config('request.jwt.claims', c_admin, true);
    SET LOCAL ROLE authenticated;
    PERFORM admin_set_order_map_place(v_key, '');
    v_map2 := admin_order_map();
    RESET ROLE;
    PERFORM pg_temp.ck('4 An empty district takes it away again', NOT EXISTS (SELECT 1 FROM order_map_places WHERE place_key = v_key)
      AND (SELECT count(*) FROM order_map_places) = v_places0 AND v_map2 = v_map, '');
  END IF;

  -- 5. No order row changed at all.
  SELECT md5(COALESCE(string_agg(o::text, '|' ORDER BY o.id), '')) INTO v_hash2 FROM orders o;
  PERFORM pg_temp.ck('5 No row of orders changed', v_hash = v_hash2, '');
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
