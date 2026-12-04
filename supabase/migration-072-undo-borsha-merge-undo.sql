-- =====================================================================
-- Fix 74.2 — EMERGENCY ONLY: redo the 4 Dec 2026 Borsha login merge
-- exactly as it was (the opposite of migration-072-undo-borsha-merge.sql).
--
-- Do NOT run this unless you really want asbarsha4@gmail.com joined into
-- sathiaktersathi123@gmail.com again (the wrong way round). It puts back
-- every row the merge log names to the value the merge gave it, the
-- join row (with the same merge id) and clears the "undone" mark.
--
-- One transaction: if any check fails, nothing is changed. Ends with
-- "Fix 74.2 merge redone".
-- =====================================================================

BEGIN;

SELECT set_config('request.jwt.claims',
                  json_build_object('sub', (SELECT id FROM profiles WHERE role = 'admin' AND status = 'approved'
                                            ORDER BY created_at LIMIT 1),
                                    'role', 'authenticated', 'aal', 'aal2')::text, true);

DO $redo$
DECLARE
  c_main      constant text := 'asbarsha4@gmail.com';
  c_other     constant text := 'sathiaktersathi123@gmail.com';
  -- asbarsha4's customers row exactly as the merge left it (read on the
  -- live database on 4 Dec 2026).
  c_cust_row  constant jsonb := jsonb_build_object(
    'customer_key', 'p:6ad0db08-4851-4e13-a904-27d9cf1c565b',
    'phone_key', NULL, 'full_name', 'Borsha', 'phone', '', 'alt_phone', NULL,
    'division', '', 'district', '', 'thana', '', 'address_line', '',
    'note', 'Joined into Borsha (p:dc1375e0-95db-4519-aab4-f71d56425112) on 04 Dec 2026. Orders, money and notes are there.',
    'hidden', true, 'added_by_hand', false, 'kaarbar_import_id', NULL, 'name_locked', false,
    'created_at', '2026-12-04T11:01:22.456515+00:00', 'updated_at', '2026-12-04T11:01:22.456515+00:00',
    'created_by', '13393250-4483-481d-9d50-46786d1b6771',
    'created_by_username', 'naeem', 'updated_by_username', 'naeem');
  v_main_id   uuid;
  v_other_id  uuid;
  v_main_key  text;
  v_other_key text;
  v_merge     customer_merges%ROWTYPE;
  v_e         jsonb;
  v_t         text;
  v_id        text;
  v_rows      integer;
  v_cust      customers%ROWTYPE;
  v_money0    jsonb;
  v_dues0     numeric;
  v_orders0   bigint;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Stopped: the Super Admin login was not found. Nothing was changed.';
  END IF;
  SELECT u.id INTO v_main_id FROM auth.users u JOIN profiles p ON p.id = u.id
  WHERE lower(u.email) = c_main AND p.role = 'customer';
  SELECT u.id INTO v_other_id FROM auth.users u JOIN profiles p ON p.id = u.id
  WHERE lower(u.email) = c_other AND p.role = 'customer';
  IF v_main_id IS NULL OR v_other_id IS NULL THEN
    RAISE EXCEPTION 'Stopped: one of the two Borsha logins was not found. Nothing was changed.';
  END IF;
  v_main_key := 'p:' || v_main_id;
  v_other_key := 'p:' || v_other_id;
  IF v_main_key <> c_cust_row ->> 'customer_key' THEN
    RAISE EXCEPTION 'Stopped: asbarsha4 is not the login found on 4 Dec 2026. Nothing was changed.';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('customer_phones'));

  SELECT * INTO v_merge FROM customer_merges
  WHERE kind = 'merge' AND kept_key = v_other_key AND removed_key = v_main_key AND undone_at IS NOT NULL
  ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF v_merge.id IS NULL THEN
    RAISE EXCEPTION 'Stopped: there is no undone Borsha merge to redo. Nothing was changed.';
  END IF;
  IF EXISTS (SELECT 1 FROM customer_login_joins
             WHERE profile_id IN (v_main_id, v_other_id) OR kept_profile_id IN (v_main_id, v_other_id)) THEN
    RAISE EXCEPTION 'Stopped: one of these logins is already joined. Nothing was changed.';
  END IF;

  v_money0 := customer_money_totals();
  SELECT COALESCE(sum(d.order_due + d.previous_left), 0) INTO v_dues0 FROM money_customer_dues() d;
  SELECT count(*) INTO v_orders0 FROM orders;

  PERFORM set_config('app.activity_quiet', 'on', true);
  FOR v_e IN SELECT e FROM jsonb_array_elements(v_merge.moved) WITH ORDINALITY AS x(e, n) ORDER BY n LOOP
    v_t := v_e ->> 'table';
    v_id := v_e ->> 'id';
    IF v_t = 'customer_phones' AND v_e -> 'old' = 'null'::jsonb THEN
      INSERT INTO customer_phones (phone_key, customer_key, phone, source, created_by, created_by_username, created_at)
      VALUES (v_id, v_other_key, v_id, 'merge', v_merge.created_by, v_merge.created_by_username, v_merge.created_at);
      v_rows := 1;
    ELSIF v_t = 'orders.customer_id' THEN
      UPDATE orders SET customer_id = v_other_id WHERE id::text = v_id AND customer_id = (v_e ->> 'old')::uuid;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
    ELSIF v_t = 'orders.admin_customer_id' THEN
      UPDATE orders SET admin_customer_id = v_other_id WHERE id::text = v_id AND admin_customer_id = (v_e ->> 'old')::uuid;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
    ELSIF v_t = 'customers' AND v_e -> 'old' = 'null'::jsonb AND v_id = v_main_key THEN
      -- The plain visible row the undo gave her goes first.
      DELETE FROM customers WHERE customer_key = v_id AND phone_key IS NULL AND NOT hidden
        AND NOT added_by_hand AND NOT name_locked AND note IS NULL;
      IF EXISTS (SELECT 1 FROM customers WHERE customer_key = v_id) THEN
        RAISE EXCEPTION 'Stopped: asbarsha4 has a customer row again. Nothing was changed.';
      END IF;
      v_cust := jsonb_populate_record(NULL::customers, c_cust_row);
      INSERT INTO customers SELECT (v_cust).*;
      v_rows := 1;
    ELSE
      RAISE EXCEPTION 'Stopped: the merge log has a row of "%", which this redo does not know. Nothing was changed.', v_t;
    END IF;
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'Stopped: % % was changed after the undo. Nothing was changed.', v_t, v_id;
    END IF;
  END LOOP;
  PERFORM set_config('app.activity_quiet', 'off', true);

  INSERT INTO customer_login_joins (profile_id, kept_profile_id, merge_id, created_at, created_by_username)
  VALUES (v_main_id, v_other_id, v_merge.id, v_merge.created_at, v_merge.created_by_username);
  UPDATE customer_merges SET undone_at = NULL, undone_by_username = NULL WHERE id = v_merge.id;

  IF customer_money_totals() IS DISTINCT FROM v_money0
     OR (SELECT COALESCE(sum(d.order_due + d.previous_left), 0) FROM money_customer_dues() d) IS DISTINCT FROM v_dues0
     OR (SELECT count(*) FROM orders) IS DISTINCT FROM v_orders0 THEN
    RAISE EXCEPTION 'Stopped: the money or orders numbers would change. Nothing was changed.';
  END IF;

  PERFORM write_activity('customer.merged', 'customer', v_other_key, 'Borsha',
    'Login merge redone (Borsha)', jsonb_build_object('merge_id', v_merge.id, 'redo', true));
END;
$redo$;

COMMIT;

SELECT 'Fix 74.2 merge redone' AS result;
