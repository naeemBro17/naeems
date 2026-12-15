-- Fix 95 (Rename supplier), tested on the database (run by
-- e2e/fix-95.spec.ts through the Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (suppliers
-- "E2E F95 …" and one lot of theirs). The spec puts migration-088 in front
-- of this file (same transaction, without its BEGIN / COMMIT), so it works
-- before and after it has been run.
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
GRANT ALL ON t_res TO authenticated, anon;
GRANT ALL ON SEQUENCE t_res_n_seq TO authenticated, anon;

DO $test$
DECLARE
  v_admin  uuid;
  v_cust   uuid;
  c_admin  text;
  c_cust   text;
  v_tag    text := to_char(clock_timestamp(), 'HH24MISSMS');
  v_a      uuid;
  v_b      uuid;
  v_lot    uuid;
  v_err    text;
  v_n      integer;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE email = '{{ADMIN_EMAIL}}';
  SELECT id INTO v_cust FROM auth.users WHERE email = '{{CUSTOMER_EMAIL}}';
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;
  c_cust := json_build_object('sub', v_cust, 'role', 'authenticated')::text;

  INSERT INTO suppliers (name, country) VALUES ('E2E F95 A ' || v_tag, 'Australia') RETURNING id INTO v_a;
  INSERT INTO suppliers (name, country) VALUES ('E2E F95 B ' || v_tag, 'Korea') RETURNING id INTO v_b;
  INSERT INTO lots (code, kind, lot_date, supplier, supplier_id, country)
  VALUES ('E2E-F95-' || v_tag, 'purchase', CURRENT_DATE, 'E2E F95 A ' || v_tag, v_a, 'Australia')
  RETURNING id INTO v_lot;

  PERFORM set_config('request.jwt.claims', c_admin, true);

  -- 1. Another supplier's name (any capitals, spaces around) is refused.
  v_err := NULL;
  BEGIN
    PERFORM supplier_rename(v_a, '  e2e f95 b ' || v_tag || ' ');
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  INSERT INTO t_res (name, ok, detail) VALUES ('1 A name another supplier has is refused', v_err = 'A supplier with this name already exists', COALESCE(v_err, 'it ran'));
  INSERT INTO t_res (name, ok, detail) VALUES ('1 Nothing changed', (SELECT name FROM suppliers WHERE id = v_a) = 'E2E F95 A ' || v_tag
    AND (SELECT supplier FROM lots WHERE id = v_lot) = 'E2E F95 A ' || v_tag, '');

  -- 2. An empty name is refused.
  v_err := NULL;
  BEGIN
    PERFORM supplier_rename(v_a, '   ');
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  INSERT INTO t_res (name, ok, detail) VALUES ('2 An empty name is refused', v_err IS NOT NULL, COALESCE(v_err, 'it ran'));

  -- 3. Rename: the supplier and its lot show the new name; id and money stay.
  v_n := supplier_rename(v_a, 'E2E F95 New ' || v_tag);
  INSERT INTO t_res (name, ok, detail) VALUES ('3 Renamed (1 lot)', v_n = 1
    AND (SELECT name FROM suppliers WHERE id = v_a) = 'E2E F95 New ' || v_tag
    AND (SELECT supplier FROM lots WHERE id = v_lot) = 'E2E F95 New ' || v_tag
    AND (SELECT supplier_id FROM lots WHERE id = v_lot) = v_a, v_n::text);
  INSERT INTO t_res (name, ok, detail) VALUES ('3 Written to the Activity Log', EXISTS (
    SELECT 1 FROM activity_log WHERE action = 'inventory.supplier_renamed' AND entity_id = v_a::text AND details->>'to' = 'E2E F95 New ' || v_tag), '');

  -- 4. Only the capitals change: allowed (it is the same supplier).
  v_n := supplier_rename(v_a, 'E2E F95 NEW ' || v_tag);
  INSERT INTO t_res (name, ok, detail) VALUES ('4 Same supplier, other capitals', (SELECT name FROM suppliers WHERE id = v_a) = 'E2E F95 NEW ' || v_tag, v_n::text);

  -- 5. A customer can't rename.
  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_err := NULL;
  BEGIN
    PERFORM supplier_rename(v_b, 'E2E F95 hacked');
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  INSERT INTO t_res (name, ok, detail) VALUES ('5 A customer can''t rename', v_err = 'Not authorized.', COALESCE(v_err, 'it ran'));
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
