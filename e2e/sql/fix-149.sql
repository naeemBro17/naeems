-- Fix 149 (several saved delivery addresses, customer_addresses), tested on
-- the database (run by e2e/fix-149.spec.ts through the Supabase command
-- line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK, so the table itself and every test row are
-- gone afterwards. No orders, stock, prices or money are touched. The spec
-- puts migration-091 in front of this file (same transaction, without its
-- BEGIN / COMMIT).
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
GRANT ALL ON t_res TO authenticated, anon;
GRANT ALL ON SEQUENCE t_res_n_seq TO authenticated, anon;

DO $test$
DECLARE
  v_me    uuid;
  v_other uuid;
  v_row   uuid;
  v_mine  uuid;
  v_err   text;
  v_n     integer;
  v_m     integer;
  c_me    text;
BEGIN
  SELECT id INTO v_me FROM auth.users WHERE lower(email) = lower('{{CUSTOMER_EMAIL}}');
  SELECT id INTO v_other FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_me IS NULL OR v_other IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test customer or admin account was not found';
  END IF;
  c_me := json_build_object('sub', v_me, 'role', 'authenticated')::text;

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;

  -- A clean start for both test users (the one-time copy may have added
  -- their profile address), and one row that belongs to someone else.
  DELETE FROM customer_addresses WHERE user_id IN (v_me, v_other);
  INSERT INTO customer_addresses (user_id, label, full_name, phone, division, district, thana, address_line)
  VALUES (v_other, 'home', 'E2E F149 Other', '01799991490', 'Dhaka', 'Dhaka', 'Gulshan', 'Not yours')
  RETURNING id INTO v_row;

  -- 1. The owner adds their own address.
  PERFORM set_config('request.jwt.claims', c_me, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_err := NULL;
  BEGIN
    INSERT INTO customer_addresses (user_id, label, full_name, phone, division, district, thana, address_line)
    VALUES (v_me, 'home', 'E2E F149', '01799991491', 'Dhaka', 'Dhaka', 'Banani', 'Road 1, test only')
    RETURNING id INTO v_mine;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.ck('1 A customer can save their own address', v_err IS NULL AND v_mine IS NOT NULL, COALESCE(v_err, ''));

  -- 2. Reading shows only their own rows.
  PERFORM set_config('request.jwt.claims', c_me, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_n FROM customer_addresses;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.ck('2 A customer sees only their own address (1 row)', v_n = 1, v_n::text);

  -- 3. They cannot add an address for someone else.
  PERFORM set_config('request.jwt.claims', c_me, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_err := NULL;
  BEGIN
    INSERT INTO customer_addresses (user_id, label, full_name, phone, division, district, thana, address_line)
    VALUES (v_other, 'home', 'E2E F149 Sneaky', '01799991492', 'Dhaka', 'Dhaka', 'Gulshan', 'Sneaky');
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.ck('3 Saving an address for someone else is refused', v_err IS NOT NULL, COALESCE(v_err, 'it was saved'));

  -- 4. They cannot change or delete someone else's row.
  PERFORM set_config('request.jwt.claims', c_me, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  UPDATE customer_addresses SET full_name = 'Changed' WHERE id = v_row;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM customer_addresses WHERE id = v_row;
  GET DIAGNOSTICS v_m = ROW_COUNT;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.ck('4 Someone else''s address cannot be changed or deleted', v_n = 0 AND v_m = 0
    AND (SELECT full_name FROM customer_addresses WHERE id = v_row) = 'E2E F149 Other', v_n::text || ' / ' || v_m::text);

  -- 5. Moving one's own row to another person is refused.
  PERFORM set_config('request.jwt.claims', c_me, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_err := NULL;
  BEGIN
    UPDATE customer_addresses SET user_id = v_other WHERE id = v_mine;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.ck('5 An address cannot be handed to another person', v_err IS NOT NULL
    AND (SELECT user_id FROM customer_addresses WHERE id = v_mine) = v_me, COALESCE(v_err, 'it moved'));

  -- 6. Up to 5 addresses; the 6th is refused.
  PERFORM set_config('request.jwt.claims', c_me, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  FOR i IN 2..5 LOOP
    INSERT INTO customer_addresses (user_id, label, full_name, phone, division, district, thana, address_line)
    VALUES (v_me, 'other', 'E2E F149', '01799991491', 'Dhaka', 'Dhaka', 'Banani', 'Road ' || i || ', test only');
  END LOOP;
  v_err := NULL;
  BEGIN
    INSERT INTO customer_addresses (user_id, label, full_name, phone, division, district, thana, address_line)
    VALUES (v_me, 'other', 'E2E F149', '01799991491', 'Dhaka', 'Dhaka', 'Banani', 'Road 6, test only');
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  SELECT count(*) INTO v_n FROM customer_addresses;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.ck('6 Five addresses can be saved, the 6th is refused', v_n = 5 AND v_err LIKE '%up to 5 addresses%', v_n::text || ' / ' || COALESCE(v_err, 'saved'));

  -- 7. The owner can change and delete their own rows.
  PERFORM set_config('request.jwt.claims', c_me, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  UPDATE customer_addresses SET last_used_at = now() + interval '1 minute', label = 'office' WHERE id = v_mine;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM customer_addresses WHERE id <> v_mine;
  GET DIAGNOSTICS v_m = ROW_COUNT;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.ck('7 The owner can edit and delete their own addresses', v_n = 1 AND v_m = 4, v_n::text || ' / ' || v_m::text);

  -- 8. Visitors who are not signed in see nothing.
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  EXECUTE 'SET LOCAL ROLE anon';
  v_err := NULL;
  BEGIN
    SELECT count(*) INTO v_n FROM customer_addresses;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.ck('8 A visitor who is not signed in cannot read addresses', v_err IS NOT NULL OR v_n = 0, COALESCE(v_err, v_n::text));

  -- 9. The one-time copy: a customer with a full profile address and no
  -- rows gets it as "Home" when the copy runs again (it is safe to repeat).
  DELETE FROM customer_addresses WHERE user_id = v_me;
  UPDATE profiles SET division = 'Dhaka', district = 'Dhaka', thana = 'Gulshan', address_line = 'E2E F149 profile road'
  WHERE id = v_me AND role = 'customer';
  INSERT INTO customer_addresses (user_id, label, full_name, phone, division, district, thana, address_line)
  SELECT p.id, 'home', COALESCE(NULLIF(trim(p.full_name), ''), 'Customer'), COALESCE(NULLIF(trim(p.phone), ''), '-'),
         p.division, p.district, p.thana, p.address_line
  FROM profiles p
  WHERE p.role = 'customer' AND p.id = v_me
    AND NOT EXISTS (SELECT 1 FROM customer_addresses a WHERE a.user_id = p.id);
  SELECT count(*) INTO v_n FROM customer_addresses WHERE user_id = v_me AND label = 'home' AND address_line = 'E2E F149 profile road';
  PERFORM pg_temp.ck('9 The profile address is copied as the first Home address', v_n = 1, v_n::text);
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
