-- Fix 147 (a deleted or lowered payment never leaves a "Back to the
-- customer's wallet" line behind), tested on the database (run by
-- e2e/fix-147.spec.ts through the Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up orders are added ("E2E F147 …",
-- made-up phone 0179999147x, no items, so no stock moves). Inventory mode
-- is never touched. money_position() is never called. The spec puts
-- migration-090 in front of this file (same transaction, without its
-- BEGIN / COMMIT).
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
GRANT ALL ON t_res TO authenticated, anon;
GRANT ALL ON SEQUENCE t_res_n_seq TO authenticated, anon;

DO $test$
DECLARE
  v_admin uuid;
  v_tag   text := to_char(clock_timestamp(), 'HH24MISSMS');
  v_o     uuid;
  v_c     uuid;
  v_r     uuid;
  v_key   text;
  v_pid   uuid;
  v_err   text;
  v_n     integer;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test admin account was not found';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;
  -- What the order page shows: Paid (all lines) and the wallet lines' net.
  EXECUTE $f$CREATE FUNCTION pg_temp.paid(p_order uuid) RETURNS numeric
    LANGUAGE sql AS 'SELECT COALESCE(sum(CASE WHEN kind = ''refund'' THEN -amount ELSE amount END), 0) FROM order_payments WHERE order_id = p_order'$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.wal(p_order uuid) RETURNS numeric
    LANGUAGE sql AS 'SELECT COALESCE(sum(CASE WHEN kind = ''refund'' THEN -amount ELSE amount END), 0) FROM order_payments WHERE order_id = p_order AND method = ''store_wallet'''$f$;

  INSERT INTO orders (order_number, customer_name, customer_phone, division, district, thana, address_line, delivery_zone, delivery_fee,
                      subtotal, total, payment_method, payment_status, status, source)
  VALUES ('E2E-F147-A-' || v_tag, 'E2E F147 A', '01799991471', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road', 'hand_delivered', 0,
          1490, 1490, 'cash', 'unpaid', 'delivered', 'shop')
  RETURNING id INTO v_o;
  v_key := store_wallet_order_key(v_o);
  PERFORM pg_temp.ck('0 The test order has a wallet key', v_key IS NOT NULL, COALESCE(v_key, 'null'));
  PERFORM pg_temp.ck('0 Start: wallet ৳0, Paid ৳0', store_wallet_balance(v_key) = 0 AND pg_temp.paid(v_o) = 0,
    format('wallet %s, paid %s', store_wallet_balance(v_key), pg_temp.paid(v_o)));

  -- 1. ৳5,000 on a ৳1,490 order: ৳3,510 goes to the wallet; delete: all back to the start.
  v_pid := admin_add_order_payment(v_o, 5000, 'cash', NULL, NULL, 'E2E F147', 'payment');
  PERFORM pg_temp.ck('1 Over-payment: ৳3,510 in the wallet, Paid ৳1,490, a wallet line −৳3,510',
    store_wallet_balance(v_key) = 3510 AND pg_temp.paid(v_o) = 1490 AND pg_temp.wal(v_o) = -3510,
    format('wallet %s, paid %s, wallet lines %s', store_wallet_balance(v_key), pg_temp.paid(v_o), pg_temp.wal(v_o)));
  PERFORM admin_delete_order_payment(v_pid);
  PERFORM pg_temp.ck('1 Delete: wallet ৳0, Paid ৳0, due ৳1,490, wallet lines net ৳0, unpaid',
    store_wallet_balance(v_key) = 0 AND pg_temp.paid(v_o) = 0 AND pg_temp.wal(v_o) = 0
      AND (SELECT payment_status FROM orders WHERE id = v_o) = 'unpaid',
    format('wallet %s, paid %s, wallet lines %s', store_wallet_balance(v_key), pg_temp.paid(v_o), pg_temp.wal(v_o)));

  -- 2. Edit the amount down: the wallet follows.
  v_pid := admin_add_order_payment(v_o, 5000, 'cash', NULL, NULL, 'E2E F147', 'payment');
  PERFORM admin_update_order_payment(v_pid, 2000, 'cash', NULL, NULL, 'E2E F147');
  PERFORM pg_temp.ck('2 Edit ৳5,000 → ৳2,000: wallet ৳510, Paid ৳1,490',
    store_wallet_balance(v_key) = 510 AND pg_temp.paid(v_o) = 1490,
    format('wallet %s, paid %s', store_wallet_balance(v_key), pg_temp.paid(v_o)));
  PERFORM admin_update_order_payment(v_pid, 1000, 'cash', NULL, NULL, 'E2E F147');
  PERFORM pg_temp.ck('2 Edit ৳2,000 → ৳1,000: wallet ৳0, Paid ৳1,000, wallet lines net ৳0',
    store_wallet_balance(v_key) = 0 AND pg_temp.paid(v_o) = 1000 AND pg_temp.wal(v_o) = 0,
    format('wallet %s, paid %s, wallet lines %s', store_wallet_balance(v_key), pg_temp.paid(v_o), pg_temp.wal(v_o)));
  PERFORM admin_delete_order_payment(v_pid);
  PERFORM pg_temp.ck('2 Delete: back to the start', store_wallet_balance(v_key) = 0 AND pg_temp.paid(v_o) = 0 AND pg_temp.wal(v_o) = 0,
    format('wallet %s, paid %s, wallet lines %s', store_wallet_balance(v_key), pg_temp.paid(v_o), pg_temp.wal(v_o)));

  -- 3. The Mursalin case: the wallet money was taken out with a correction,
  --    then the payment is deleted. Refused; nothing changes.
  v_pid := admin_add_order_payment(v_o, 5000, 'cash', NULL, NULL, 'E2E F147', 'payment');
  INSERT INTO store_wallet_entries (customer_key, amount, kind, entry_date, note, created_by, created_by_username)
  VALUES (v_key, -3510, 'correction', money_dhaka_date(now()), 'E2E F147', v_admin, 'e2e');
  v_err := NULL;
  BEGIN
    PERFORM admin_delete_order_payment(v_pid);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('3 Delete after a wallet correction is refused with a clear message',
    v_err LIKE '%went into the customer''s wallet and is no longer there%', COALESCE(v_err, 'not refused'));
  PERFORM pg_temp.ck('3 Nothing changed: payment kept, Paid ৳1,490, wallet ৳0, wallet lines −৳3,510',
    EXISTS (SELECT 1 FROM order_payments WHERE id = v_pid) AND pg_temp.paid(v_o) = 1490
      AND store_wallet_balance(v_key) = 0 AND pg_temp.wal(v_o) = -3510,
    format('wallet %s, paid %s, wallet lines %s', store_wallet_balance(v_key), pg_temp.paid(v_o), pg_temp.wal(v_o)));
  v_err := NULL;
  BEGIN
    PERFORM admin_update_order_payment(v_pid, 1490, 'cash', NULL, NULL, 'E2E F147');
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('3 Lowering it is refused too', v_err LIKE '%no longer there%', COALESCE(v_err, 'not refused'));
  PERFORM pg_temp.ck('3 Still ৳5,000', (SELECT amount FROM order_payments WHERE id = v_pid) = 5000,
    (SELECT amount::text FROM order_payments WHERE id = v_pid));
  -- Raising the payment (more over-payment) still works.
  PERFORM admin_update_order_payment(v_pid, 5100, 'cash', NULL, NULL, 'E2E F147');
  PERFORM pg_temp.ck('3 Raising it still works: wallet ৳100', store_wallet_balance(v_key) = 100,
    store_wallet_balance(v_key)::text);

  -- 4. Only part of it is still in the wallet: refused, the part stays.
  INSERT INTO store_wallet_entries (customer_key, amount, kind, entry_date, note, created_by, created_by_username)
  VALUES (v_key, 900, 'correction', money_dhaka_date(now()), 'E2E F147', v_admin, 'e2e');
  v_err := NULL;
  BEGIN
    PERFORM admin_delete_order_payment(v_pid);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('4 Only ৳1,000 of ৳3,610 left in the wallet: refused, names ৳2,610',
    v_err LIKE '%2610%no longer there%' OR v_err LIKE '%2,610%no longer there%', COALESCE(v_err, 'not refused'));
  PERFORM pg_temp.ck('4 Wallet still ৳1,000, payment kept', store_wallet_balance(v_key) = 1000 AND EXISTS (SELECT 1 FROM order_payments WHERE id = v_pid),
    store_wallet_balance(v_key)::text);
  -- With the money back in the wallet the delete works and all is back.
  INSERT INTO store_wallet_entries (customer_key, amount, kind, entry_date, note, created_by, created_by_username)
  VALUES (v_key, 2610, 'correction', money_dhaka_date(now()), 'E2E F147', v_admin, 'e2e');
  PERFORM admin_delete_order_payment(v_pid);
  PERFORM pg_temp.ck('4 Money put back: the delete works, wallet ৳0, Paid ৳0, wallet lines net ৳0',
    store_wallet_balance(v_key) = 0 AND pg_temp.paid(v_o) = 0 AND pg_temp.wal(v_o) = 0,
    format('wallet %s, paid %s, wallet lines %s', store_wallet_balance(v_key), pg_temp.paid(v_o), pg_temp.wal(v_o)));

  -- 5. Cancel and reopen: the paid money goes to the wallet and comes back.
  INSERT INTO orders (order_number, customer_name, customer_phone, division, district, thana, address_line, delivery_zone, delivery_fee,
                      subtotal, total, payment_method, payment_status, status, source)
  VALUES ('E2E-F147-C-' || v_tag, 'E2E F147 C', '01799991472', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road', 'hand_delivered', 0,
          1000, 1000, 'cash', 'unpaid', 'confirmed', 'shop')
  RETURNING id INTO v_c;
  PERFORM admin_add_order_payment(v_c, 1000, 'cash', NULL, NULL, 'E2E F147', 'payment');
  v_err := NULL;
  BEGIN
    PERFORM admin_set_order_status(v_c, 'cancelled', 'E2E F147');
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('5 Cancel works', v_err IS NULL, COALESCE(v_err, ''));
  PERFORM pg_temp.ck('5 Cancelled: ৳1,000 in the wallet, Paid ৳0',
    store_wallet_balance(store_wallet_order_key(v_c)) = 1000 AND pg_temp.paid(v_c) = 0,
    format('wallet %s, paid %s', store_wallet_balance(store_wallet_order_key(v_c)), pg_temp.paid(v_c)));
  v_err := NULL;
  BEGIN
    PERFORM admin_reopen_order(v_c);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('5 Reopen works', v_err IS NULL, COALESCE(v_err, ''));
  PERFORM pg_temp.ck('5 Reopened: wallet ৳0, Paid ৳1,000, wallet lines net ৳0',
    store_wallet_balance(store_wallet_order_key(v_c)) = 0 AND pg_temp.paid(v_c) = 1000 AND pg_temp.wal(v_c) = 0,
    format('wallet %s, paid %s, wallet lines %s', store_wallet_balance(store_wallet_order_key(v_c)), pg_temp.paid(v_c), pg_temp.wal(v_c)));

  -- 6. A leftover that already exists (made before this fix) does not block
  --    recording the real payment on that order.
  INSERT INTO orders (order_number, customer_name, customer_phone, division, district, thana, address_line, delivery_zone, delivery_fee,
                      subtotal, total, payment_method, payment_status, status, source)
  VALUES ('E2E-F147-R-' || v_tag, 'E2E F147 R', '01799991473', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road', 'hand_delivered', 0,
          1490, 1490, 'cash', 'unpaid', 'delivered', 'shop')
  RETURNING id INTO v_r;
  PERFORM set_config('app.store_wallet_sync', 'on', true);
  INSERT INTO order_payments (order_id, kind, amount, method, note, source)
  VALUES (v_r, 'refund', 300, 'store_wallet', 'E2E F147 old leftover', 'store_wallet');
  PERFORM set_config('app.store_wallet_sync', 'off', true);
  v_err := NULL;
  BEGIN
    v_pid := admin_add_order_payment(v_r, 1490, 'cash', NULL, NULL, 'E2E F147', 'payment');
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('6 An old leftover does not block a new payment', v_err IS NULL, COALESCE(v_err, ''));
  PERFORM pg_temp.ck('6 Paid ৳1,190 (the old −৳300 line is still there for a repair)', pg_temp.paid(v_r) = 1190, pg_temp.paid(v_r)::text);

  -- 7. Deleting a whole order with its payments still works.
  DELETE FROM orders WHERE id IN (v_o, v_c, v_r);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM pg_temp.ck('7 The test orders delete cleanly', v_n = 3, v_n::text);
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
