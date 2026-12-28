-- Fix 161 (the "COD via Steadfast" payment line keeps its method; amount
-- and date can still be changed), tested on the database (run by
-- e2e/fix-161.spec.ts through the Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (a product
-- "F161 …", one order, its lot and a made-up Steadfast payout). Inventory
-- mode is turned On only inside this transaction (inventory.test_mode).
-- Nothing is sent to Steadfast. money_position() is never called. The spec
-- puts migration-098 in front of this file (same transaction, without its
-- BEGIN / COMMIT).
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
GRANT ALL ON t_res TO authenticated, anon;
GRANT ALL ON SEQUENCE t_res_n_seq TO authenticated, anon;

DO $test$
DECLARE
  v_admin   uuid;
  c_admin   text;
  v_tag     text := to_char(clock_timestamp(), 'HH24MISSMS');
  v_p       uuid;
  v_o       uuid;
  v_status  text;
  v_cod     order_payments%ROWTYPE;
  v_adv     uuid;
  v_payout  uuid;
  v_line    uuid;
  v_err     text;
  v_n0      integer;
  v_at      timestamptz;
  v_profit0 text;
  v_sum0    text;
  v_cod_msg text := 'The method of the Steadfast COD line cannot be changed. Use Add payment for an advance.';
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test admin account was not found';
  END IF;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;
  -- What the profit card reads for the order, as text.
  EXECUTE $f$CREATE FUNCTION pg_temp.profit(p_order uuid) RETURNS text LANGUAGE sql AS $b$
    SELECT format('profit %s cost %s', j ->> 'profit', j ->> 'cost') FROM order_profit(p_order) j $b$$f$;
  -- The order's Total · Paid · Due, as the order screen reads it.
  EXECUTE $f$CREATE FUNCTION pg_temp.summ(p_order uuid) RETURNS text LANGUAGE sql AS $b$
    SELECT format('total %s paid %s due %s state %s', s.total, s.paid, s.due, s.payment_state)
    FROM order_payment_summary(p_order) s $b$$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.cod(p_order uuid) RETURNS order_payments LANGUAGE sql AS $b$
    SELECT * FROM order_payments WHERE order_id = p_order AND source = 'steadfast_cod' $b$$f$;
  -- One edit through the order screen's function; the error text, or NULL.
  EXECUTE $f$CREATE FUNCTION pg_temp.edit(p_id uuid, p_amount numeric, p_method text, p_at timestamptz, p_note text) RETURNS text
    LANGUAGE plpgsql AS $b$
    BEGIN
      PERFORM admin_update_order_payment(p_id, p_amount, p_method, NULL, p_at, p_note);
      RETURN NULL;
    EXCEPTION WHEN OTHERS THEN
      RETURN SQLERRM;
    END $b$$f$;

  PERFORM set_config('request.jwt.claims', c_admin, true);
  PERFORM set_config('inventory.test_mode', 'on', true);

  -- A made-up product with one unit in a lot, and one order for it:
  -- ৳1,000 + ৳70 delivery, ৳300 advance by bKash, Steadfast collects ৳770.
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('F161-' || v_tag, 'f161-' || v_tag, 'F161 COD line ' || v_tag, 1000, 'out_of_stock', 0, true)
  RETURNING id INTO v_p;
  PERFORM inventory_save_lot(jsonb_build_object('source_type', 'wholesale', 'lot_date', inventory_dhaka_today(),
    'costs_pending', false, 'notes', 'F161', 'costs', '[]'::jsonb,
    'items', jsonb_build_array(jsonb_build_object('product_id', v_p, 'qty', 1, 'unit_price_foreign', '400'))));
  SELECT order_id INTO v_o FROM admin_create_order_v2(
    p_source => 'phone', p_items => jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 1, 'sold_price', 1000)),
    p_full_name => 'F161 Test', p_phone => '01799993161', p_division => 'Dhaka', p_district => 'Dhaka',
    p_thana => 'Gulshan', p_address_line => 'F161 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => 70);
  v_adv := admin_add_order_payment(v_o, 300, 'bkash', 'F161TRX', now() - interval '2 hours', 'advance');
  -- Booked with Steadfast (made-up consignment, nothing sent to Steadfast).
  UPDATE orders SET steadfast_consignment_id = 'E2E-F161-' || v_tag, steadfast_cod_amount = 770 WHERE id = v_o;
  SELECT status INTO v_status FROM orders WHERE id = v_o;
  IF v_status = 'pending' THEN
    PERFORM admin_set_order_status(v_o, 'confirmed');
    v_status := 'confirmed';
  END IF;
  IF v_status = 'confirmed' THEN
    PERFORM admin_set_order_status(v_o, 'shipped');
  END IF;
  PERFORM pg_temp.ck('1 Setup: total ৳1,070 with a ৳300 bKash advance',
    (SELECT total FROM orders WHERE id = v_o) = 1070 AND order_payment_net(v_o) = 300, pg_temp.summ(v_o));

  -- ------------------------------------------------ The real delivery
  PERFORM admin_update_steadfast_status(v_o, 'delivered', true);
  v_cod := pg_temp.cod(v_o);
  PERFORM pg_temp.ck('2 Delivery still records the Steadfast COD line automatically (৳770, COD via Steadfast)',
    v_cod.id IS NOT NULL AND v_cod.amount = 770 AND v_cod.method = 'cod_steadfast' AND v_cod.kind = 'payment'
    AND v_cod.note = 'Collected by Steadfast on delivery',
    format('%s %s %s', v_cod.amount, v_cod.method, v_cod.note));

  -- ------------------------------------------------ The payout "COD differs" correction
  INSERT INTO steadfast_payouts (steadfast_payment_id, paid_at, total_amount, parcel_count, items_synced)
  VALUES ('E2E-F161-' || v_tag, now(), 682.40, 1, true)
  RETURNING id INTO v_payout;
  INSERT INTO steadfast_payout_items (payout_id, item_key, consignment_id, invoice, order_id, cod_collected, delivery_charge,
                                      cod_fee, net_paid, expected_cod, match_status, match_reason, note)
  VALUES (v_payout, 'c:E2E-F161-' || v_tag, 'E2E-F161-' || v_tag, (SELECT order_number FROM orders WHERE id = v_o), v_o,
          760, 70, 7.60, 682.40, 770, 'to_check', 'cod_differs', 'COD differs')
  RETURNING id INTO v_line;
  v_cod := pg_temp.cod(v_o);
  PERFORM pg_temp.ck('3 The payout "COD differs" correction still changes the amount to ৳760 (method kept)',
    v_cod.amount = 760 AND v_cod.method = 'cod_steadfast' AND v_cod.updated_by_username = 'steadfast',
    format('%s %s by %s', v_cod.amount, v_cod.method, v_cod.updated_by_username));
  PERFORM pg_temp.ck('3 … and the payout line is Matched',
    (SELECT match_status FROM steadfast_payout_items WHERE id = v_line) = 'matched',
    (SELECT match_status || ' ' || COALESCE(note, '') FROM steadfast_payout_items WHERE id = v_line));

  v_profit0 := pg_temp.profit(v_o);
  v_sum0 := pg_temp.summ(v_o);
  PERFORM pg_temp.ck('4 Before the edits: paid ৳1,060, ৳10 due', v_sum0 LIKE 'total 1070.00 paid 1060.00 due 10.00%', v_sum0);

  -- ------------------------------------------------ Method changes are refused
  SELECT count(*) INTO v_n0 FROM activity_log WHERE entity_id = v_o::text AND action = 'order.payment_changed';
  v_err := pg_temp.edit(v_cod.id, 1000, 'bkash', NULL, v_cod.note);
  PERFORM pg_temp.ck('5 Changing the COD line to bKash (and ৳1,000, the NM-10172 edit) is refused with the plain message',
    v_err = v_cod_msg, COALESCE(v_err, 'it ran'));
  v_err := pg_temp.edit(v_cod.id, 760, 'cash', NULL, v_cod.note);
  PERFORM pg_temp.ck('5 Changing only the method to Cash is refused', v_err = v_cod_msg, COALESCE(v_err, 'it ran'));
  v_err := pg_temp.edit(v_cod.id, 760, 'other', NULL, v_cod.note);
  PERFORM pg_temp.ck('5 Changing it to Other is refused', v_err = v_cod_msg, COALESCE(v_err, 'it ran'));
  PERFORM pg_temp.ck('5 … the line, the paid figure and the profit did not move',
    (pg_temp.cod(v_o)).amount = 760 AND (pg_temp.cod(v_o)).method = 'cod_steadfast'
    AND pg_temp.summ(v_o) = v_sum0 AND pg_temp.profit(v_o) = v_profit0,
    pg_temp.summ(v_o) || ' / ' || pg_temp.profit(v_o));
  PERFORM pg_temp.ck('5 … and nothing was written to the Activity Log',
    (SELECT count(*) FROM activity_log WHERE entity_id = v_o::text AND action = 'order.payment_changed') = v_n0);

  -- ------------------------------------------------ Amount and date still change
  v_err := pg_temp.edit(v_cod.id, 765, 'cod_steadfast', NULL, v_cod.note);
  PERFORM pg_temp.ck('6 Changing only the amount works (৳760 → ৳765)',
    v_err IS NULL AND (pg_temp.cod(v_o)).amount = 765 AND (pg_temp.cod(v_o)).method = 'cod_steadfast'
    AND pg_temp.summ(v_o) LIKE 'total 1070.00 paid 1065.00 due 5.00%', COALESCE(v_err, pg_temp.summ(v_o)));
  v_err := pg_temp.edit(v_cod.id, 760, 'cod_steadfast', NULL, v_cod.note);
  PERFORM pg_temp.ck('6 … and back to ৳760', v_err IS NULL AND (pg_temp.cod(v_o)).amount = 760, COALESCE(v_err, 'ok'));
  v_at := date_trunc('minute', now() - interval '1 hour');
  v_err := pg_temp.edit(v_cod.id, 760, 'cod_steadfast', v_at, v_cod.note);
  PERFORM pg_temp.ck('7 Changing only the date works',
    v_err IS NULL AND (pg_temp.cod(v_o)).paid_at = v_at AND (pg_temp.cod(v_o)).amount = 760
    AND (pg_temp.cod(v_o)).method = 'cod_steadfast', COALESCE(v_err, (pg_temp.cod(v_o)).paid_at::text));
  v_err := pg_temp.edit(v_cod.id, 760, 'cod_steadfast', NULL, 'Checked with the payout');
  PERFORM pg_temp.ck('7 Changing only the note works', v_err IS NULL AND (pg_temp.cod(v_o)).note = 'Checked with the payout',
    COALESCE(v_err, 'ok'));
  PERFORM pg_temp.ck('8 After the allowed edits the profit and the paid / due figures are exactly as before',
    pg_temp.summ(v_o) = v_sum0 AND pg_temp.profit(v_o) = v_profit0,
    format('%s vs %s / %s vs %s', pg_temp.summ(v_o), v_sum0, pg_temp.profit(v_o), v_profit0));

  -- ------------------------------------------------ Other lines as before
  v_err := pg_temp.edit(v_adv, 300, 'nagad', NULL, 'advance');
  PERFORM pg_temp.ck('9 A manual payment line can still change its method (bKash → Nagad)',
    v_err IS NULL AND (SELECT method FROM order_payments WHERE id = v_adv) = 'nagad', COALESCE(v_err, 'ok'));
  v_err := pg_temp.edit(v_adv, 300, 'cod_steadfast', NULL, 'advance');
  PERFORM pg_temp.ck('9 … even to COD via Steadfast, as before',
    v_err IS NULL AND (SELECT method FROM order_payments WHERE id = v_adv) = 'cod_steadfast', COALESCE(v_err, 'ok'));
  v_err := pg_temp.edit(v_adv, 300, 'bkash', NULL, 'advance');
  PERFORM pg_temp.ck('9 … and back to bKash', v_err IS NULL AND (SELECT method FROM order_payments WHERE id = v_adv) = 'bkash',
    COALESCE(v_err, 'ok'));
  PERFORM pg_temp.ck('9 … the paid / due figures and the profit are as before',
    pg_temp.summ(v_o) = v_sum0 AND pg_temp.profit(v_o) = v_profit0, pg_temp.summ(v_o));

  -- ------------------------------------------------ An old line already changed (made up here)
  UPDATE order_payments SET method = 'bkash' WHERE id = v_cod.id;
  v_err := pg_temp.edit(v_cod.id, 760, 'cash', NULL, v_cod.note);
  PERFORM pg_temp.ck('10 A COD line whose method was changed before cannot be changed again', v_err = v_cod_msg,
    COALESCE(v_err, 'it ran'));
  v_err := pg_temp.edit(v_cod.id, 760, 'bkash', NULL, 'Collected by Steadfast on delivery');
  PERFORM pg_temp.ck('10 … but its amount / note can still be saved with the method it has', v_err IS NULL, COALESCE(v_err, 'ok'));
  v_err := pg_temp.edit(v_cod.id, 760, 'cod_steadfast', NULL, 'Collected by Steadfast on delivery');
  PERFORM pg_temp.ck('10 … and it can be put back to COD via Steadfast',
    v_err IS NULL AND (pg_temp.cod(v_o)).method = 'cod_steadfast', COALESCE(v_err, 'ok'));

  -- ------------------------------------------------ Delete and Add payment as before
  v_adv := admin_add_order_payment(v_o, 10, 'cash', NULL, now() - interval '10 minutes', 'F161 rest');
  PERFORM pg_temp.ck('11 Add payment still works (৳10 cash, nothing due)',
    v_adv IS NOT NULL AND pg_temp.summ(v_o) LIKE 'total 1070.00 paid 1070.00 due 0.00%', pg_temp.summ(v_o));
  PERFORM admin_delete_order_payment(v_adv);
  PERFORM pg_temp.ck('11 Deleting a payment still works', pg_temp.summ(v_o) = v_sum0, pg_temp.summ(v_o));
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
