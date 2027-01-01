-- Fix 150 (one payment spread over a customer's oldest unpaid orders),
-- tested on the database (run by e2e/fix-150.spec.ts through the Supabase
-- command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up customers and orders are added
-- ("E2E F150 …", made-up phones 0179999150x, no items, so no stock moves).
-- Inventory mode is never touched. money_position() is called only inside
-- this rolled-back transaction (its check-log row is rolled back too). The
-- spec puts migration-092 in front of this file (same transaction, without
-- its BEGIN / COMMIT).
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
  v_claims text;
  v_tag    text := to_char(clock_timestamp(), 'HH24MISSMS');
  v_o1 uuid; v_o2 uuid; v_o3 uuid; v_o4 uuid;
  v_c1 uuid; v_c2 uuid; v_c3 uuid; v_d1 uuid; v_k1 uuid;
  v_key    text;
  v_key2   text;
  v_key3   text;
  v_key4   text;
  v_p      uuid;
  v_p2     uuid;
  v_share  uuid;
  v_err    text;
  v_n      integer;
  v_diff0  numeric;
  v_round0 numeric;
  v_prof0  jsonb;
  v_prof1  jsonb;
  v_pos    jsonb;
  v_today  date := money_dhaka_date(now());
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test admin account was not found';
  END IF;
  v_claims := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;
  PERFORM set_config('request.jwt.claims', v_claims, true);

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;
  -- What is still due on an order (Cancelled / Returned owe nothing).
  EXECUTE $f$CREATE FUNCTION pg_temp.due(p_order uuid) RETURNS numeric
    LANGUAGE sql AS 'SELECT round(CASE WHEN o.status IN (''cancelled'', ''returned'') THEN 0 ELSE o.total END - order_payment_net(o.id), 2) FROM orders o WHERE o.id = p_order'$f$;
  -- What one customer payment put on one order.
  EXECUTE $f$CREATE FUNCTION pg_temp.part(p_pay uuid, p_order uuid) RETURNS numeric
    LANGUAGE sql AS 'SELECT COALESCE(sum(amount), 0) FROM order_payments WHERE customer_payment_id = p_pay AND order_id = p_order'$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.st(p_order uuid) RETURNS text
    LANGUAGE sql AS 'SELECT payment_status FROM orders WHERE id = p_order'$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.parts() RETURNS bigint
    LANGUAGE sql AS 'SELECT count(*) FROM order_payments WHERE customer_payment_id IS NOT NULL AND note LIKE ''Part of Payment #%'' AND order_id IN (SELECT id FROM orders WHERE order_number LIKE ''E2E-F150-%'')'$f$;

  -- Customer 1: an old Kaarbar order (oldest), two website orders, and a
  -- fourth with ৳900 cash already paid.
  PERFORM set_config('app.kaarbar_convert', 'on', true);
  INSERT INTO orders (order_number, customer_name, customer_phone, division, district, thana, address_line, delivery_zone, delivery_fee,
                      subtotal, total, payment_method, payment_status, status, source, created_at)
  VALUES ('E2E-F150-SS1-' || v_tag, 'E2E F150 A', '01799991501', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road', 'hand_delivered', 0,
          650, 650, 'cash', 'unpaid', 'delivered', 'kaarbar', now() - interval '5 hours')
  RETURNING id INTO v_o1;
  PERFORM set_config('app.kaarbar_convert', '', true);
  INSERT INTO orders (order_number, customer_name, customer_phone, division, district, thana, address_line, delivery_zone, delivery_fee,
                      subtotal, total, payment_method, payment_status, status, source, created_at)
  VALUES ('E2E-F150-A2-' || v_tag, 'E2E F150 A', '01799991501', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road', 'hand_delivered', 0,
          750, 750, 'cash', 'unpaid', 'delivered', 'shop', now() - interval '4 hours')
  RETURNING id INTO v_o2;
  INSERT INTO orders (order_number, customer_name, customer_phone, division, district, thana, address_line, delivery_zone, delivery_fee,
                      subtotal, total, payment_method, payment_status, status, source, created_at)
  VALUES ('E2E-F150-A3-' || v_tag, 'E2E F150 A', '01799991501', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road', 'hand_delivered', 0,
          1490, 1490, 'cash', 'unpaid', 'delivered', 'shop', now() - interval '3 hours')
  RETURNING id INTO v_o3;
  INSERT INTO orders (order_number, customer_name, customer_phone, division, district, thana, address_line, delivery_zone, delivery_fee,
                      subtotal, total, payment_method, payment_status, status, source, created_at)
  VALUES ('E2E-F150-A4-' || v_tag, 'E2E F150 A', '01799991501', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road', 'hand_delivered', 0,
          1750, 1750, 'cash', 'unpaid', 'delivered', 'shop', now() - interval '2 hours')
  RETURNING id INTO v_o4;
  PERFORM admin_add_order_payment(v_o4, 900, 'cash', NULL, NULL, 'E2E F150', 'payment');
  v_key := store_wallet_order_key(v_o1);
  PERFORM pg_temp.ck('0 All four test orders belong to one customer',
    v_key IS NOT NULL AND store_wallet_order_key(v_o2) = v_key AND store_wallet_order_key(v_o3) = v_key AND store_wallet_order_key(v_o4) = v_key,
    COALESCE(v_key, 'null'));
  PERFORM pg_temp.ck('0 Start: dues 650 / 750 / 1490 / 850, wallet ৳0',
    pg_temp.due(v_o1) = 650 AND pg_temp.due(v_o2) = 750 AND pg_temp.due(v_o3) = 1490 AND pg_temp.due(v_o4) = 850
      AND store_wallet_balance(v_key) = 0,
    format('%s / %s / %s / %s, wallet %s', pg_temp.due(v_o1), pg_temp.due(v_o2), pg_temp.due(v_o3), pg_temp.due(v_o4), store_wallet_balance(v_key)));

  v_pos := money_position();
  -- I: the baseline, with the test orders in place.
  v_diff0 := (v_pos ->> 'difference')::numeric;
  v_round0 := (v_pos ->> 'rounding')::numeric;
  v_prof0 := money_profit_parts(v_today, v_today);

  -- A. ৳5,000 oldest first.
  v_p := customer_receive_payment(v_key, 5000, 'bkash', NULL, 'E2E F150', NULL);
  PERFORM pg_temp.ck('A Oldest first: SS ৳650, then ৳750, ৳1,490, and ৳850 on the fourth',
    pg_temp.part(v_p, v_o1) = 650 AND pg_temp.part(v_p, v_o2) = 750 AND pg_temp.part(v_p, v_o3) = 1490
      AND (SELECT amount FROM order_payments WHERE customer_payment_id = v_p AND order_id = v_o4 AND note NOT LIKE '%extra to the wallet') = 850,
    format('%s / %s / %s / %s', pg_temp.part(v_p, v_o1), pg_temp.part(v_p, v_o2), pg_temp.part(v_p, v_o3), pg_temp.part(v_p, v_o4)));
  PERFORM pg_temp.ck('A The extra ৳1,260 is one part on the newest order, and is the wallet balance',
    (SELECT amount FROM order_payments WHERE customer_payment_id = v_p AND note LIKE '%extra to the wallet') = 1260
      AND (SELECT order_id FROM order_payments WHERE customer_payment_id = v_p AND note LIKE '%extra to the wallet') = v_o4
      AND store_wallet_balance(v_key) = 1260,
    format('wallet %s', store_wallet_balance(v_key)));
  PERFORM pg_temp.ck('A Nothing is due any more and every order is paid',
    pg_temp.due(v_o1) = 0 AND pg_temp.due(v_o2) = 0 AND pg_temp.due(v_o3) = 0 AND pg_temp.due(v_o4) = 0
      AND pg_temp.st(v_o1) = 'paid' AND pg_temp.st(v_o2) = 'paid' AND pg_temp.st(v_o3) = 'paid' AND pg_temp.st(v_o4) = 'paid',
    format('%s %s %s %s', pg_temp.st(v_o1), pg_temp.st(v_o2), pg_temp.st(v_o3), pg_temp.st(v_o4)));
  PERFORM pg_temp.ck('A Every part is an ordinary bKash order payment',
    NOT EXISTS (SELECT 1 FROM order_payments WHERE customer_payment_id = v_p
                AND (source <> 'manual' OR kind <> 'payment' OR method <> 'bkash' OR note NOT LIKE 'Part of Payment #%')),
    (SELECT string_agg(DISTINCT source || '/' || method, ',') FROM order_payments WHERE customer_payment_id = v_p));
  PERFORM pg_temp.ck('A The header: ৳5,000, oldest first, the note says ৳1,260 went to the wallet',
    (SELECT amount = 5000 AND mode = 'oldest' AND note LIKE '%৳1,260 went to the wallet%' FROM customer_payments WHERE id = v_p),
    (SELECT note FROM customer_payments WHERE id = v_p));
  PERFORM pg_temp.ck('A One activity line', EXISTS (SELECT 1 FROM activity_log WHERE action = 'customer.payment_received'
    AND details ->> 'payment_id' = v_p::text AND summary LIKE '%spread over 4 orders, ৳1,260 to the wallet'),
    (SELECT summary FROM activity_log WHERE action = 'customer.payment_received' AND details ->> 'payment_id' = v_p::text));
  v_pos := money_position();
  PERFORM pg_temp.ck('I After A: Money check difference and paisa rounding unchanged',
    (v_pos ->> 'difference')::numeric = v_diff0 AND (v_pos ->> 'rounding')::numeric = v_round0,
    format('difference %s → %s, rounding %s → %s', v_diff0, v_pos ->> 'difference', v_round0, v_pos ->> 'rounding'));
  PERFORM pg_temp.ck('I After A: profit unchanged',
    money_profit_parts(v_today, v_today) ->> 'net_profit' = v_prof0 ->> 'net_profit'
      AND money_profit_parts(v_today, v_today) ->> 'sales' = v_prof0 ->> 'sales',
    format('%s → %s', v_prof0 ->> 'net_profit', money_profit_parts(v_today, v_today) ->> 'net_profit'));

  -- D. Delete it: back to the exact start.
  PERFORM customer_delete_payment(v_p);
  PERFORM pg_temp.ck('D Delete: dues back to 650 / 750 / 1490 / 850, wallet ৳0',
    pg_temp.due(v_o1) = 650 AND pg_temp.due(v_o2) = 750 AND pg_temp.due(v_o3) = 1490 AND pg_temp.due(v_o4) = 850
      AND store_wallet_balance(v_key) = 0,
    format('%s / %s / %s / %s, wallet %s', pg_temp.due(v_o1), pg_temp.due(v_o2), pg_temp.due(v_o3), pg_temp.due(v_o4), store_wallet_balance(v_key)));
  PERFORM pg_temp.ck('D Every part and the header are gone, the ৳900 cash stays',
    pg_temp.parts() = 0 AND NOT EXISTS (SELECT 1 FROM customer_payments WHERE id = v_p) AND order_payment_net(v_o4) = 900,
    format('parts %s, o4 paid %s', pg_temp.parts(), order_payment_net(v_o4)));
  PERFORM pg_temp.ck('D Paid / unpaid back to unpaid',
    pg_temp.st(v_o1) = 'unpaid' AND pg_temp.st(v_o2) = 'unpaid' AND pg_temp.st(v_o3) = 'unpaid' AND pg_temp.st(v_o4) = 'unpaid',
    format('%s %s %s %s', pg_temp.st(v_o1), pg_temp.st(v_o2), pg_temp.st(v_o3), pg_temp.st(v_o4)));
  v_pos := money_position();
  PERFORM pg_temp.ck('I After D: Money check difference unchanged', (v_pos ->> 'difference')::numeric = v_diff0,
    format('%s → %s', v_diff0, v_pos ->> 'difference'));

  -- B. Less than what is due.
  v_n := (SELECT count(*) FROM store_wallet_entries WHERE order_id IN (v_o1, v_o2, v_o3, v_o4));
  v_p := customer_receive_payment(v_key, 2000, 'cash', NULL, NULL, NULL);
  PERFORM pg_temp.ck('B ৳2,000: SS and the next order fully paid, the third partly (৳600), the newest untouched',
    pg_temp.part(v_p, v_o1) = 650 AND pg_temp.part(v_p, v_o2) = 750 AND pg_temp.part(v_p, v_o3) = 600 AND pg_temp.part(v_p, v_o4) = 0
      AND pg_temp.due(v_o3) = 890 AND pg_temp.due(v_o4) = 850,
    format('%s / %s / %s / %s', pg_temp.part(v_p, v_o1), pg_temp.part(v_p, v_o2), pg_temp.part(v_p, v_o3), pg_temp.part(v_p, v_o4)));
  PERFORM pg_temp.ck('B No wallet entry', store_wallet_balance(v_key) = 0
      AND (SELECT count(*) FROM store_wallet_entries WHERE order_id IN (v_o1, v_o2, v_o3, v_o4)) = v_n,
    store_wallet_balance(v_key)::text);
  PERFORM pg_temp.ck('B Paid / unpaid right', pg_temp.st(v_o1) = 'paid' AND pg_temp.st(v_o2) = 'paid' AND pg_temp.st(v_o3) = 'unpaid',
    format('%s %s %s', pg_temp.st(v_o1), pg_temp.st(v_o2), pg_temp.st(v_o3)));
  v_pos := money_position();
  PERFORM pg_temp.ck('I After B: Money check difference unchanged', (v_pos ->> 'difference')::numeric = v_diff0,
    format('%s → %s', v_diff0, v_pos ->> 'difference'));
  PERFORM customer_delete_payment(v_p);

  -- C. Choose orders.
  v_n := (SELECT count(*) FROM customer_payments);
  v_err := NULL;
  BEGIN
    PERFORM customer_receive_payment(v_key, 2000, 'cash', NULL, NULL,
      jsonb_build_array(jsonb_build_object('order_id', v_o3, 'amount', 1000), jsonb_build_object('order_id', v_o4, 'amount', 850)));
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('C Chosen amounts that do not add up to the amount are refused', v_err LIKE '%must match%', COALESCE(v_err, 'not refused'));
  v_err := NULL;
  BEGIN
    PERFORM customer_receive_payment(v_key, 900, 'cash', NULL, NULL, jsonb_build_array(jsonb_build_object('order_id', v_o4, 'amount', 900)));
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('C More than an order''s due is refused', v_err LIKE '%has only ৳850 due%', COALESCE(v_err, 'not refused'));
  PERFORM pg_temp.ck('C Nothing was written by the refused ones',
    (SELECT count(*) FROM customer_payments) = v_n AND pg_temp.parts() = 0 AND pg_temp.due(v_o4) = 850, pg_temp.parts()::text);
  v_p := customer_receive_payment(v_key, 1850, 'nagad', NULL, NULL,
    jsonb_build_array(jsonb_build_object('order_id', v_o3, 'amount', 1000), jsonb_build_object('order_id', v_o4, 'amount', 850)));
  PERFORM pg_temp.ck('C Only the chosen orders change, by the amounts given',
    pg_temp.due(v_o1) = 650 AND pg_temp.due(v_o2) = 750 AND pg_temp.due(v_o3) = 490 AND pg_temp.due(v_o4) = 0
      AND pg_temp.part(v_p, v_o3) = 1000 AND pg_temp.part(v_p, v_o4) = 850 AND store_wallet_balance(v_key) = 0
      AND (SELECT mode FROM customer_payments WHERE id = v_p) = 'chosen',
    format('%s / %s / %s / %s', pg_temp.due(v_o1), pg_temp.due(v_o2), pg_temp.due(v_o3), pg_temp.due(v_o4)));
  v_pos := money_position();
  PERFORM pg_temp.ck('I After C: Money check difference unchanged', (v_pos ->> 'difference')::numeric = v_diff0,
    format('%s → %s', v_diff0, v_pos ->> 'difference'));
  PERFORM customer_delete_payment(v_p);

  -- E. The wallet part was taken out (the Mursalin case): delete refused, nothing changes.
  v_p := customer_receive_payment(v_key, 5000, 'cash', NULL, NULL, NULL);
  INSERT INTO store_wallet_entries (customer_key, amount, kind, entry_date, note, created_by, created_by_username)
  VALUES (v_key, -1260, 'correction', v_today, 'E2E F150', v_admin, 'e2e');
  v_n := pg_temp.parts();
  v_err := NULL;
  BEGIN
    PERFORM customer_delete_payment(v_p);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('E Delete after the wallet money was taken out is refused with the Fix 147 message',
    v_err LIKE '%went into the customer''s wallet and is no longer there%', COALESCE(v_err, 'not refused'));
  PERFORM pg_temp.ck('E Nothing changed: header, 5 parts, nothing due, wallet ৳0',
    EXISTS (SELECT 1 FROM customer_payments WHERE id = v_p) AND pg_temp.parts() = v_n AND v_n = 5
      AND pg_temp.due(v_o1) = 0 AND pg_temp.due(v_o4) = 0 AND store_wallet_balance(v_key) = 0,
    format('parts %s, wallet %s', pg_temp.parts(), store_wallet_balance(v_key)));
  INSERT INTO store_wallet_entries (customer_key, amount, kind, entry_date, note, created_by, created_by_username)
  VALUES (v_key, 1260, 'correction', v_today, 'E2E F150', v_admin, 'e2e');

  -- F. One part alone can't be deleted or changed; the whole payment can.
  SELECT id INTO v_share FROM order_payments WHERE customer_payment_id = v_p AND order_id = v_o2;
  v_err := NULL;
  BEGIN
    PERFORM admin_delete_order_payment(v_share);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('F Deleting one part from the order page is refused',
    v_err = format('This is part of Payment #%s. Delete the whole payment from the customer''s page.', (SELECT number FROM customer_payments WHERE id = v_p)),
    COALESCE(v_err, 'not refused'));
  v_err := NULL;
  BEGIN
    PERFORM admin_update_order_payment(v_share, 100, 'cash', NULL, NULL, NULL);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('F Changing one part is refused', v_err LIKE 'This is part of Payment #%', COALESCE(v_err, 'not refused'));
  PERFORM pg_temp.ck('F The part is unchanged', (SELECT amount FROM order_payments WHERE id = v_share) = 750,
    (SELECT amount::text FROM order_payments WHERE id = v_share));
  PERFORM customer_delete_payment(v_p);
  PERFORM pg_temp.ck('F The whole payment deletes (money back in the wallet): back to the start',
    pg_temp.parts() = 0 AND pg_temp.due(v_o1) = 650 AND pg_temp.due(v_o2) = 750 AND pg_temp.due(v_o3) = 1490 AND pg_temp.due(v_o4) = 850
      AND store_wallet_balance(v_key) = 0,
    format('parts %s, wallet %s', pg_temp.parts(), store_wallet_balance(v_key)));
  PERFORM pg_temp.ck('F A normal payment can still be deleted from the order page',
    admin_delete_order_payment((SELECT id FROM order_payments WHERE order_id = v_o4 AND customer_payment_id IS NULL AND method = 'cash'))
      AND pg_temp.due(v_o4) = 1750, pg_temp.due(v_o4)::text);
  PERFORM admin_add_order_payment(v_o4, 900, 'cash', NULL, NULL, 'E2E F150', 'payment');

  -- G. Two payments one after the other.
  v_p := customer_receive_payment(v_key, 1000, 'cash', NULL, NULL, NULL);
  v_p2 := customer_receive_payment(v_key, 1000.01, 'cash', NULL, NULL, NULL);
  PERFORM pg_temp.ck('G First: SS ৳650 + ৳350; second sees it: ৳400 + ৳600.01',
    pg_temp.part(v_p, v_o1) = 650 AND pg_temp.part(v_p, v_o2) = 350
      AND pg_temp.part(v_p2, v_o1) = 0 AND pg_temp.part(v_p2, v_o2) = 400 AND pg_temp.part(v_p2, v_o3) = 600.01,
    format('%s+%s, %s+%s', pg_temp.part(v_p, v_o1), pg_temp.part(v_p, v_o2), pg_temp.part(v_p2, v_o2), pg_temp.part(v_p2, v_o3)));
  PERFORM pg_temp.ck('G Dues 0 / 0 / 889.99 / 850, no paisa lost',
    pg_temp.due(v_o1) = 0 AND pg_temp.due(v_o2) = 0 AND pg_temp.due(v_o3) = 889.99 AND pg_temp.due(v_o4) = 850
      AND (SELECT sum(amount) FROM order_payments WHERE customer_payment_id IN (v_p, v_p2)) = 2000.01,
    format('%s / %s / %s / %s', pg_temp.due(v_o1), pg_temp.due(v_o2), pg_temp.due(v_o3), pg_temp.due(v_o4)));
  PERFORM customer_delete_payment(v_p2);
  PERFORM customer_delete_payment(v_p);

  -- H. Cancelled and returned orders are skipped.
  INSERT INTO orders (order_number, customer_name, customer_phone, division, district, thana, address_line, delivery_zone, delivery_fee,
                      subtotal, total, payment_method, payment_status, status, source, created_at)
  VALUES ('E2E-F150-H1-' || v_tag, 'E2E F150 H', '01799991502', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road', 'hand_delivered', 0,
          500, 500, 'cash', 'unpaid', 'cancelled', 'shop', now() - interval '5 hours')
  RETURNING id INTO v_c1;
  INSERT INTO orders (order_number, customer_name, customer_phone, division, district, thana, address_line, delivery_zone, delivery_fee,
                      subtotal, total, payment_method, payment_status, status, source, created_at)
  VALUES ('E2E-F150-H2-' || v_tag, 'E2E F150 H', '01799991502', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road', 'hand_delivered', 0,
          400, 400, 'cash', 'unpaid', 'returned', 'shop', now() - interval '4 hours')
  RETURNING id INTO v_c2;
  INSERT INTO orders (order_number, customer_name, customer_phone, division, district, thana, address_line, delivery_zone, delivery_fee,
                      subtotal, total, payment_method, payment_status, status, source, created_at)
  VALUES ('E2E-F150-H3-' || v_tag, 'E2E F150 H', '01799991502', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road', 'hand_delivered', 0,
          700, 700, 'cash', 'unpaid', 'delivered', 'shop', now() - interval '3 hours')
  RETURNING id INTO v_c3;
  v_key2 := store_wallet_order_key(v_c3);
  v_p := customer_receive_payment(v_key2, 700, 'cash', NULL, NULL, NULL);
  PERFORM pg_temp.ck('H Cancelled and returned orders get nothing; the due order gets ৳700',
    pg_temp.part(v_p, v_c1) = 0 AND pg_temp.part(v_p, v_c2) = 0 AND pg_temp.part(v_p, v_c3) = 700 AND store_wallet_balance(v_key2) = 0,
    format('%s / %s / %s', pg_temp.part(v_p, v_c1), pg_temp.part(v_p, v_c2), pg_temp.part(v_p, v_c3)));
  PERFORM customer_delete_payment(v_p);

  -- H. Nothing due: all of it goes to the wallet through the newest order.
  INSERT INTO orders (order_number, customer_name, customer_phone, division, district, thana, address_line, delivery_zone, delivery_fee,
                      subtotal, total, payment_method, payment_status, status, source, created_at)
  VALUES ('E2E-F150-W1-' || v_tag, 'E2E F150 W', '01799991503', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road', 'hand_delivered', 0,
          300, 300, 'cash', 'unpaid', 'delivered', 'shop', now() - interval '3 hours')
  RETURNING id INTO v_d1;
  PERFORM admin_add_order_payment(v_d1, 300, 'cash', NULL, NULL, 'E2E F150', 'payment');
  v_key3 := store_wallet_order_key(v_d1);
  v_p := customer_receive_payment(v_key3, 250, 'cash', NULL, NULL, NULL);
  PERFORM pg_temp.ck('H Nothing due: ৳250 goes wholly to the wallet through the newest order',
    store_wallet_balance(v_key3) = 250 AND pg_temp.part(v_p, v_d1) = 250 AND pg_temp.due(v_d1) = 0,
    format('wallet %s', store_wallet_balance(v_key3)));
  v_pos := money_position();
  PERFORM pg_temp.ck('I After a wallet-only payment: Money check difference unchanged', (v_pos ->> 'difference')::numeric = v_diff0,
    format('%s → %s', v_diff0, v_pos ->> 'difference'));
  PERFORM customer_delete_payment(v_p);
  PERFORM pg_temp.ck('H Deleted: wallet ৳0 again', store_wallet_balance(v_key3) = 0, store_wallet_balance(v_key3)::text);

  -- H. No orders at all: refused.
  v_err := NULL;
  BEGIN
    PERFORM customer_receive_payment('ph:8801799991599', 100, 'cash', NULL, NULL, NULL);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('H A customer with no orders is refused clearly', v_err LIKE '%has no orders yet%', COALESCE(v_err, 'not refused'));

  -- H. Only old Kaarbar orders and money above the due: refused (the extra
  --    never goes on a Kaarbar order).
  PERFORM set_config('app.kaarbar_convert', 'on', true);
  INSERT INTO orders (order_number, customer_name, customer_phone, division, district, thana, address_line, delivery_zone, delivery_fee,
                      subtotal, total, payment_method, payment_status, status, source, created_at)
  VALUES ('E2E-F150-SSK-' || v_tag, 'E2E F150 K', '01799991504', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road', 'hand_delivered', 0,
          100, 100, 'cash', 'unpaid', 'delivered', 'kaarbar', now() - interval '3 hours')
  RETURNING id INTO v_k1;
  PERFORM set_config('app.kaarbar_convert', '', true);
  -- The delivered test orders of H count in today's sales, so profit is
  -- measured again now that every test order is there (Fix 178).
  v_prof1 := money_profit_parts(v_today, v_today);
  v_key4 := store_wallet_order_key(v_k1);
  v_n := (SELECT count(*) FROM customer_payments);
  v_err := NULL;
  BEGIN
    PERFORM customer_receive_payment(v_key4, 150, 'cash', NULL, NULL, NULL);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('H Extra money with only Kaarbar orders is refused, nothing written',
    v_err LIKE '%Type ৳100 or less%' AND (SELECT count(*) FROM customer_payments) = v_n, COALESCE(v_err, 'not refused'));
  v_p := customer_receive_payment(v_key4, 100, 'cash', NULL, NULL, NULL);
  PERFORM pg_temp.ck('H The exact Kaarbar due is fine', pg_temp.due(v_k1) = 0 AND pg_temp.st(v_k1) = 'paid', pg_temp.due(v_k1)::text);
  v_pos := money_position();
  PERFORM pg_temp.ck('I After paying a Kaarbar-only customer: Money check difference unchanged', (v_pos ->> 'difference')::numeric = v_diff0,
    format('%s → %s', v_diff0, v_pos ->> 'difference'));

  -- Other checks: a future date, a method that is not offered.
  v_err := NULL;
  BEGIN
    PERFORM customer_receive_payment(v_key, 100, 'cash', now() + interval '2 days', NULL, NULL);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('Refused: a date in the future', v_err LIKE '%future%', COALESCE(v_err, 'not refused'));
  v_err := NULL;
  BEGIN
    PERFORM customer_receive_payment(v_key, 100, 'store_wallet', NULL, NULL, NULL);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('Refused: the wallet as a method', v_err LIKE '%Choose how it was paid%', COALESCE(v_err, 'not refused'));

  -- J. Anonymous visitors and plain customers (a payment row exists now: v_p).
  EXECUTE 'SET LOCAL ROLE anon';
  v_err := NULL;
  BEGIN
    PERFORM customer_receive_payment(v_key, 100, 'cash', NULL, NULL, NULL);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('J Anonymous: can''t call customer_receive_payment', v_err LIKE '%permission denied%', COALESCE(v_err, 'allowed'));
  v_err := NULL;
  BEGIN
    PERFORM customer_delete_payment(v_p);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('J Anonymous: can''t call customer_delete_payment', v_err LIKE '%permission denied%', COALESCE(v_err, 'allowed'));
  v_err := NULL;
  BEGIN
    PERFORM count(*) FROM customer_payments;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('J Anonymous: can''t read customer_payments', v_err LIKE '%permission denied%', COALESCE(v_err, 'allowed'));
  EXECUTE 'RESET ROLE';

  SELECT p.id INTO v_cust FROM profiles p WHERE p.role = 'customer' AND p.status = 'approved' LIMIT 1;
  IF v_cust IS NULL THEN
    SELECT p.id INTO v_cust FROM profiles p WHERE p.role = 'customer' LIMIT 1;
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cust, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_err := NULL;
  BEGIN
    PERFORM customer_receive_payment(v_key, 100, 'cash', NULL, NULL, NULL);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('J A customer login: customer_receive_payment says Not authorized', v_err = 'Not authorized.', COALESCE(v_err, 'allowed'));
  v_err := NULL;
  BEGIN
    PERFORM customer_delete_payment(v_p);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('J A customer login: customer_delete_payment is refused', v_err LIKE 'Only the Super Admin%', COALESCE(v_err, 'allowed'));
  PERFORM pg_temp.ck('J A customer login reads no customer payments', (SELECT count(*) FROM customer_payments) = 0,
    (SELECT count(*) FROM customer_payments)::text);
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', v_claims, true);
  PERFORM pg_temp.ck('J Staff read it', (SELECT count(*) FROM customer_payments WHERE id = v_p) = 1, '');

  PERFORM customer_delete_payment(v_p);
  v_pos := money_position();
  PERFORM pg_temp.ck('I At the end: Money check difference and rounding unchanged',
    (v_pos ->> 'difference')::numeric = v_diff0 AND (v_pos ->> 'rounding')::numeric = v_round0,
    format('difference %s → %s, rounding %s → %s', v_diff0, v_pos ->> 'difference', v_round0, v_pos ->> 'rounding'));
  PERFORM pg_temp.ck('I At the end: profit unchanged since the last test order',
    money_profit_parts(v_today, v_today) ->> 'net_profit' = v_prof1 ->> 'net_profit'
      AND money_profit_parts(v_today, v_today) ->> 'sales' = v_prof1 ->> 'sales',
    format('%s → %s', v_prof1 ->> 'net_profit', money_profit_parts(v_today, v_today) ->> 'net_profit'));
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
