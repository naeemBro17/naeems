-- Fix 168 (meta_purchase_events: which chat and phone orders Facebook was
-- told about), tested on the database (run by e2e/fix-168.spec.ts through
-- the Supabase command line, right after migration-101 has run TWICE in the
-- same transaction).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. It borrows the newest early-stage order only
-- inside the transaction and deletes it with admin_delete_orders(), exactly
-- as the Orders screen does. Nothing stays and nothing is sent anywhere.
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
GRANT ALL ON t_res TO authenticated, anon, service_role;
GRANT ALL ON SEQUENCE t_res_n_seq TO authenticated, anon, service_role;

DO $test$
DECLARE
  v_admin   uuid;
  c_admin   text;
  v_orders  bigint;
  v_rows    bigint;
  v_order   uuid;
  v_role    text;
  v_err     text;
  v_deleted boolean;
  v_pre     bigint;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the admin test account was not found';
  END IF;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;

  -- 1. After two runs: the table is there and every order is marked
  --    'before' exactly once (the second run added nothing).
  SELECT count(*) INTO v_orders FROM orders;
  SELECT count(*) INTO v_rows FROM meta_purchase_events;
  -- On a new database the first run marks every order. Where the table was
  -- already there (the live shop), the two runs must add nothing (Fix 178).
  SELECT n INTO v_pre FROM t_pre;
  PERFORM pg_temp.ck('1 Two runs: one before row per existing order, nothing added to a filled table',
    CASE WHEN v_pre IS NULL THEN v_rows = v_orders ELSE v_rows = v_pre AND v_rows <= v_orders END,
    v_rows || ' rows / ' || v_orders || ' orders / ' || COALESCE(v_pre::text, 'new') || ' before the runs');
  SELECT count(*) INTO v_rows FROM meta_purchase_events WHERE state <> 'before' OR attempts <> 0;
  PERFORM pg_temp.ck('1 Every old order is before, never sent', v_rows = 0, v_rows || ' other rows');
  PERFORM pg_temp.ck('1 Row security is on', (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.meta_purchase_events'::regclass), '');

  -- 2. Shoppers and staff (anon, authenticated) can neither read nor write.
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    PERFORM pg_temp.ck('2 ' || v_role || ' has no right on the table',
      NOT (has_table_privilege(v_role, 'public.meta_purchase_events', 'SELECT')
        OR has_table_privilege(v_role, 'public.meta_purchase_events', 'INSERT')
        OR has_table_privilege(v_role, 'public.meta_purchase_events', 'UPDATE')
        OR has_table_privilege(v_role, 'public.meta_purchase_events', 'DELETE')), '');
    v_err := NULL;
    BEGIN
      PERFORM set_config('request.jwt.claims', c_admin, true);
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM count(*) FROM public.meta_purchase_events;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
    END;
    RESET ROLE;
    PERFORM pg_temp.ck('2 ' || v_role || ' (even with the admin signed in) cannot read', v_err LIKE 'permission denied%', COALESCE(v_err, 'it could read'));
    v_err := NULL;
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      UPDATE public.meta_purchase_events SET state = 'sent';
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
    END;
    RESET ROLE;
    PERFORM pg_temp.ck('2 ' || v_role || ' cannot write', v_err LIKE 'permission denied%', COALESCE(v_err, 'it could write'));
  END LOOP;

  -- 3. The server function's role can read, add and change rows.
  PERFORM pg_temp.ck('3 service_role can read, add and change',
    has_table_privilege('service_role', 'public.meta_purchase_events', 'SELECT')
    AND has_table_privilege('service_role', 'public.meta_purchase_events', 'INSERT')
    AND has_table_privilege('service_role', 'public.meta_purchase_events', 'UPDATE'), '');

  -- 4. Deleting an order still works, and takes its row with it.
  SELECT o.id INTO v_order FROM orders o
  WHERE o.steadfast_consignment_id IS NULL AND o.status IN ('pending', 'confirmed', 'cancelled')
  ORDER BY o.created_at DESC LIMIT 1;
  IF v_order IS NULL THEN
    PERFORM pg_temp.ck('4 An early-stage order to delete', false, 'none on the database');
  ELSE
    UPDATE meta_purchase_events SET state = 'sent', attempts = 1 WHERE order_id = v_order;
    PERFORM set_config('request.jwt.claims', c_admin, true);
    v_err := NULL;
    BEGIN
      SELECT d.deleted INTO v_deleted FROM admin_delete_orders(ARRAY[v_order]) d;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
    END;
    PERFORM pg_temp.ck('4 admin_delete_orders still deletes the order', v_deleted IS TRUE AND NOT EXISTS (SELECT 1 FROM orders WHERE id = v_order), COALESCE(v_err, v_deleted::text));
    PERFORM pg_temp.ck('4 Its Facebook row went with it', NOT EXISTS (SELECT 1 FROM meta_purchase_events WHERE order_id = v_order), '');
  END IF;
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
