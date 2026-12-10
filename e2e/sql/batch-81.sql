-- Batch 81 (campaign bundles, part 2: customers can buy a bundle), tested
-- on the database.
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (products "B81 ...",
-- a campaign "B81 ...", its bundle, a made-up promo code, a made-up lot).
-- Every other campaign is switched off, Inventory mode is set Off and the
-- advance-discount rule and order limit are set, all inside the transaction
-- only. Inventory mode is On only for part 6, through inventory.test_mode.
--
-- Before Naeem has run migration-081 the spec puts the migration in front of
-- this file (same transaction, without its BEGIN / COMMIT).
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
GRANT ALL ON t_res TO authenticated, anon;
GRANT ALL ON SEQUENCE t_res_n_seq TO authenticated, anon;

DO $test$
DECLARE
  v_admin    uuid;
  v_cust     uuid;
  c_admin    text;
  c_cust     text;
  v_tag      text := to_char(clock_timestamp(), 'HH24MISSMS');
  v_fee      numeric;
  v_p1       uuid;  -- 1800, campaign 1499 (in the bundle)
  v_p2       uuid;  -- 1800, campaign 1499 (in the bundle)
  v_p3       uuid;  -- 1800, campaign 1499 (in the bundle)
  v_p4       uuid;  -- 1000, never in a campaign
  v_p5       uuid;  -- 1000, campaign 900 (not in the bundle)
  v_camp     uuid;
  v_bundle   uuid;
  v_code     text;
  v_used0    integer;
  v_o        uuid;
  v_o2       uuid;
  v_row      record;
  v_err      text;
  v_j        jsonb;
  v_n        integer;
  v_s1       integer;
  v_s2       integer;
  v_s3       integer;
  v_lot      uuid;
  B          jsonb;  -- one bundle, quantity 1
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  SELECT id INTO v_cust FROM auth.users WHERE lower(email) = lower('{{CUSTOMER_EMAIL}}');
  IF v_admin IS NULL OR v_cust IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test accounts were not found';
  END IF;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;
  c_cust := json_build_object('sub', v_cust, 'role', 'authenticated')::text;

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;
  -- Places an order as whoever the claims say (the customer in this file).
  EXECUTE $f$CREATE FUNCTION pg_temp.place(p_items jsonb, p_code text DEFAULT NULL, p_method text DEFAULT 'cod') RETURNS uuid
    LANGUAGE sql AS
    'SELECT order_id FROM place_order(p_items, ''B81 Customer'', ''01799981001'', ''Dhaka'', ''Dhaka'', ''Gulshan'', ''B81 road'',
       ''inside_dhaka'', p_method,
       CASE WHEN p_method = ''cod'' THEN NULL ELSE ''B81T'' || substr(md5(random()::text), 1, 10) END,
       CASE WHEN p_method = ''cod'' THEN NULL ELSE ''01899981001'' END, p_code)'$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.bundle(p_id uuid, p_qty integer) RETURNS jsonb LANGUAGE sql AS
    'SELECT jsonb_build_object(''bundle_id'', p_id, ''quantity'', p_qty)'$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.line(p_id uuid, p_qty integer) RETURNS jsonb LANGUAGE sql AS
    'SELECT jsonb_build_object(''product_id'', p_id, ''quantity'', p_qty)'$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.stock(p_id uuid) RETURNS integer LANGUAGE sql AS
    'SELECT stock_quantity FROM products WHERE id = p_id'$f$;

  -- ------------------------------------------------------------ 0. who may call
  PERFORM pg_temp.ck('0 Nobody may call bundle_expand_items or place_order_core directly',
    NOT has_function_privilege('anon', 'bundle_expand_items(jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'bundle_expand_items(jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'place_order_core(jsonb,text,text,text,text,text,text,text,text,text,text,text,text,numeric)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'place_order_core(jsonb,text,text,text,text,text,text,text,text,text,text,text,text,numeric)', 'EXECUTE'));
  PERFORM pg_temp.ck('0 order_items has bundle_id and bundle_name',
    (SELECT count(*) FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'order_items' AND column_name IN ('bundle_id', 'bundle_name')) = 2);

  -- ------------------------------------------------------------ setup (rolled back)
  PERFORM set_config('request.jwt.claims', c_admin, true);
  PERFORM set_config('inventory.mode_change', 'on', true);
  UPDATE app_settings SET value = 'false' WHERE key = 'inventory_mode';
  PERFORM set_config('inventory.mode_change', '', true);
  PERFORM set_config('inventory.test_mode', '', true);
  INSERT INTO app_settings (key, value) VALUES ('advance_discount_enabled', 'true'), ('advance_discount_type', 'percent'),
    ('advance_discount_value', '10'), ('order_limit_per_item', '4')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
  SELECT COALESCE((SELECT value::numeric FROM app_settings WHERE key = 'delivery_fee_inside_dhaka'), 80) INTO v_fee;
  UPDATE campaigns SET is_enabled = false WHERE is_enabled;

  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('B81-1-' || v_tag, 'b81-1-' || v_tag, 'B81 Shampoo ' || v_tag, 1800, NULL, 'in_stock', 50, true) RETURNING id INTO v_p1;
  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('B81-2-' || v_tag, 'b81-2-' || v_tag, 'B81 Conditioner ' || v_tag, 1800, NULL, 'in_stock', 50, true) RETURNING id INTO v_p2;
  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('B81-3-' || v_tag, 'b81-3-' || v_tag, 'B81 Hair Mask ' || v_tag, 1800, NULL, 'in_stock', 50, true) RETURNING id INTO v_p3;
  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('B81-4-' || v_tag, 'b81-4-' || v_tag, 'B81 Normal ' || v_tag, 1000, NULL, 'in_stock', 50, true) RETURNING id INTO v_p4;
  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('B81-5-' || v_tag, 'b81-5-' || v_tag, 'B81 On sale ' || v_tag, 1000, NULL, 'in_stock', 50, true) RETURNING id INTO v_p5;

  v_code := 'B81' || v_tag;
  INSERT INTO promo_codes (code, discount_amount, discount_type, max_uses, times_used, active)
  VALUES (v_code, 10, 'percent', 10, 0, true);

  v_camp := admin_save_campaign(jsonb_build_object(
    'name', 'B81 Fest ' || v_tag, 'discount_mode', 'own_price',
    'starts_at', now() - interval '1 hour', 'ends_at', now() + interval '2 days', 'is_enabled', true,
    'free_delivery_from', '4100',
    'items', jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'campaign_price', 1499, 'sort_order', 0),
      jsonb_build_object('product_id', v_p2, 'campaign_price', 1499, 'sort_order', 100),
      jsonb_build_object('product_id', v_p3, 'campaign_price', 1499, 'sort_order', 200),
      jsonb_build_object('product_id', v_p5, 'campaign_price', 900, 'sort_order', 300))));
  PERFORM admin_save_campaign_bundles(v_camp, jsonb_build_array(
    jsonb_build_object('name', 'Hair Care Bundle', 'bundle_price', 4199, 'is_live', true, 'items', jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'quantity', 1),
      jsonb_build_object('product_id', v_p2, 'quantity', 1),
      jsonb_build_object('product_id', v_p3, 'quantity', 1)))));
  SELECT id INTO v_bundle FROM campaign_bundles WHERE campaign_id = v_camp;
  B := jsonb_build_array(pg_temp.bundle(v_bundle, 1));

  -- ------------------------------------------------------------ 1. the bundle price is split
  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_o := pg_temp.place(B);
  PERFORM set_config('request.jwt.claims', c_admin, true);
  SELECT count(*) INTO v_n FROM order_items WHERE order_id = v_o;
  PERFORM pg_temp.ck('1 One bundle: three lines adding up to exactly ৳4,199',
    v_n = 3 AND (SELECT sum(line_total) FROM order_items WHERE order_id = v_o) = 4199,
    (SELECT string_agg(line_total::text, ' + ') FROM order_items WHERE order_id = v_o));
  PERFORM pg_temp.ck('1 Split by campaign price, whole taka, the last product takes the leftover (1400, 1400, 1399)',
    (SELECT unit_price FROM order_items WHERE order_id = v_o AND product_id = v_p1) = 1400
    AND (SELECT unit_price FROM order_items WHERE order_id = v_o AND product_id = v_p2) = 1400
    AND (SELECT unit_price FROM order_items WHERE order_id = v_o AND product_id = v_p3) = 1399,
    (SELECT string_agg(unit_price::text, ', ') FROM order_items WHERE order_id = v_o));
  PERFORM pg_temp.ck('1 Each line has the bundle id, its name, the campaign and the normal price',
    (SELECT bool_and(bundle_id = v_bundle AND bundle_name = 'Hair Care Bundle' AND campaign_id = v_camp
                     AND campaign_normal_price = 1800 AND list_price = unit_price AND quantity = 1)
     FROM order_items WHERE order_id = v_o));
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('1 Order: subtotal ৳4,199, free delivery (from ৳4,100), total ৳4,199',
    v_row.subtotal = 4199 AND v_row.delivery_fee = 0 AND v_row.total = 4199 AND v_row.discount = 0,
    format('sub %s fee %s total %s', v_row.subtotal, v_row.delivery_fee, v_row.total));
  PERFORM pg_temp.ck('1 Stock down by one on each of the three products',
    pg_temp.stock(v_p1) = 49 AND pg_temp.stock(v_p2) = 49 AND pg_temp.stock(v_p3) = 49,
    format('%s %s %s', pg_temp.stock(v_p1), pg_temp.stock(v_p2), pg_temp.stock(v_p3)));

  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_o2 := pg_temp.place(jsonb_build_array(pg_temp.bundle(v_bundle, 2)));
  PERFORM set_config('request.jwt.claims', c_admin, true);
  PERFORM pg_temp.ck('1 Two bundles: quantity 2 on each line, adding up to ৳8,398',
    (SELECT sum(line_total) FROM order_items WHERE order_id = v_o2) = 8398
    AND (SELECT bool_and(quantity = 2) FROM order_items WHERE order_id = v_o2)
    AND (SELECT subtotal FROM orders WHERE id = v_o2) = 8398,
    (SELECT string_agg(line_total::text, ' + ') FROM order_items WHERE order_id = v_o2));
  PERFORM pg_temp.ck('1 ... and stock down by two more',
    pg_temp.stock(v_p1) = 47 AND pg_temp.stock(v_p2) = 47 AND pg_temp.stock(v_p3) = 47);

  PERFORM cancel_order(v_o2, 'B81 test');
  PERFORM pg_temp.ck('1 Cancelling gives all three products their stock back',
    pg_temp.stock(v_p1) = 49 AND pg_temp.stock(v_p2) = 49 AND pg_temp.stock(v_p3) = 49,
    format('%s %s %s', pg_temp.stock(v_p1), pg_temp.stock(v_p2), pg_temp.stock(v_p3)));

  -- ------------------------------------------------------------ 2. promo code, advance discount, free delivery
  SELECT times_used INTO v_used0 FROM promo_codes WHERE code = v_code;
  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_o := pg_temp.place(B, v_code);
  PERFORM set_config('request.jwt.claims', c_admin, true);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('2 Only a bundle in the cart: the code is ignored (no discount, no code saved)',
    v_row.discount = 0 AND v_row.promo_code IS NULL AND v_row.total = 4199,
    format('disc %s code %s total %s', v_row.discount, v_row.promo_code, v_row.total));
  PERFORM pg_temp.ck('2 ... and not counted', (SELECT times_used FROM promo_codes WHERE code = v_code) = v_used0);

  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_o := pg_temp.place(B || jsonb_build_array(pg_temp.line(v_p4, 1)), v_code);
  PERFORM set_config('request.jwt.claims', c_admin, true);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('2 Bundle + normal product: 10% only on the normal ৳1,000 = ৳100',
    v_row.subtotal = 5199 AND v_row.discount = 100 AND v_row.promo_code = v_code AND v_row.total = 5099,
    format('sub %s disc %s total %s', v_row.subtotal, v_row.discount, v_row.total));
  PERFORM pg_temp.ck('2 ... counted once', (SELECT times_used FROM promo_codes WHERE code = v_code) = v_used0 + 1);
  PERFORM pg_temp.ck('2 ... the normal line has no bundle',
    (SELECT bundle_id IS NULL AND bundle_name IS NULL AND unit_price = 1000 FROM order_items WHERE order_id = v_o AND product_id = v_p4));

  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_o := pg_temp.place(B || jsonb_build_array(pg_temp.line(v_p4, 2)), NULL, 'bkash');
  PERFORM set_config('request.jwt.claims', c_admin, true);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('2 Advance discount (10%) only on the normal ৳2,000 = ৳200, never on the bundle',
    v_row.subtotal = 6199 AND v_row.advance_discount = 200,
    format('sub %s adv %s', v_row.subtotal, v_row.advance_discount));

  UPDATE campaigns SET free_delivery_from = 4300 WHERE id = v_camp;
  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_o := pg_temp.place(B);
  PERFORM set_config('request.jwt.claims', c_admin, true);
  PERFORM pg_temp.ck('2 Free delivery from ৳4,300: the bundle counts at ৳4,199 (not ৳4,497 separately), so delivery is charged',
    (SELECT delivery_fee = v_fee AND subtotal = 4199 FROM orders WHERE id = v_o),
    (SELECT delivery_fee::text FROM orders WHERE id = v_o));
  UPDATE campaigns SET free_delivery_from = 4100 WHERE id = v_camp;

  -- ------------------------------------------------------------ 3. refused, with the one generic message
  PERFORM set_config('request.jwt.claims', c_cust, true);
  BEGIN
    UPDATE campaign_bundles SET is_live = false WHERE id = v_bundle;
    PERFORM pg_temp.place(B);
    v_err := 'placed';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('3 Bundle not shown to customers: refused', v_err = 'This bundle is no longer available.', v_err);
  BEGIN
    UPDATE campaigns SET is_enabled = false WHERE id = v_camp;
    PERFORM pg_temp.place(B);
    v_err := 'placed';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('3 Campaign switched off: refused', v_err = 'This bundle is no longer available.', v_err);
  BEGIN
    UPDATE campaigns SET starts_at = now() - interval '3 days', ends_at = now() - interval '1 minute' WHERE id = v_camp;
    PERFORM pg_temp.place(B);
    v_err := 'placed';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('3 Campaign ended: refused', v_err = 'This bundle is no longer available.', v_err);
  BEGIN
    DELETE FROM campaign_items WHERE campaign_id = v_camp AND product_id = v_p3;
    PERFORM pg_temp.place(B);
    v_err := 'placed';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('3 A product no longer in the campaign: refused', v_err = 'This bundle is no longer available.', v_err);
  BEGIN
    UPDATE campaign_bundles SET bundle_price = 4497 WHERE id = v_bundle;
    PERFORM pg_temp.place(B);
    v_err := 'placed';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('3 Bundle price not below the separate total (৳4,497): refused', v_err = 'This bundle is no longer available.', v_err);
  BEGIN
    PERFORM pg_temp.place(jsonb_build_array(pg_temp.bundle(gen_random_uuid(), 1)));
    v_err := 'placed';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('3 An unknown bundle: refused', v_err = 'This bundle is no longer available.', v_err);
  BEGIN
    PERFORM pg_temp.place(jsonb_build_array(pg_temp.bundle(v_bundle, 0)));
    v_err := 'placed';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('3 Bundle quantity 0: refused', v_err = 'Invalid item in your cart.', v_err);
  BEGIN
    UPDATE products SET stock_quantity = 0, keep_selling = false WHERE id = v_p2;
    PERFORM pg_temp.place(B);
    v_err := 'placed';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('3 One product out of stock (sells only from stock): the whole bundle is refused', v_err LIKE 'Only 0 of "B81 Conditioner%', v_err);
  BEGIN
    PERFORM pg_temp.place(jsonb_build_array(pg_temp.bundle(v_bundle, 5)));
    v_err := 'placed';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('3 Five bundles (limit 4 per product): refused', v_err LIKE 'Limit 4 per order for "B81 Shampoo%', v_err);
  BEGIN
    PERFORM pg_temp.place(jsonb_build_array(pg_temp.line(v_p1, 3), pg_temp.bundle(v_bundle, 2)));
    v_err := 'placed';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('3 Loose Shampoo x3 + 2 bundles = 5 Shampoo: refused (counted together)',
    v_err LIKE 'Limit 4 per order for "B81 Shampoo%', v_err);
  PERFORM set_config('request.jwt.claims', c_admin, true);
  PERFORM pg_temp.ck('3 Nothing changed after the refusals (bundle live, price, campaign, stock)',
    (SELECT is_live AND bundle_price = 4199 FROM campaign_bundles WHERE id = v_bundle)
    AND (SELECT is_enabled AND ends_at > now() FROM campaigns WHERE id = v_camp)
    AND EXISTS (SELECT 1 FROM campaign_items WHERE campaign_id = v_camp AND product_id = v_p3)
    AND pg_temp.stock(v_p2) > 0);

  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_s1 := pg_temp.stock(v_p1);
  v_o := pg_temp.place(jsonb_build_array(pg_temp.line(v_p1, 2), pg_temp.bundle(v_bundle, 2)));
  PERFORM set_config('request.jwt.claims', c_admin, true);
  PERFORM pg_temp.ck('3 Loose Shampoo x2 + 2 bundles = 4 Shampoo: allowed, two Shampoo lines (loose at ৳1,499, bundle at ৳1,400)',
    (SELECT count(*) FROM order_items WHERE order_id = v_o AND product_id = v_p1) = 2
    AND (SELECT unit_price FROM order_items WHERE order_id = v_o AND product_id = v_p1 AND bundle_id IS NULL) = 1499
    AND (SELECT unit_price FROM order_items WHERE order_id = v_o AND product_id = v_p1 AND bundle_id = v_bundle) = 1400
    AND pg_temp.stock(v_p1) = v_s1 - 4,
    (SELECT string_agg(unit_price::text || ' x' || quantity, ', ') FROM order_items WHERE order_id = v_o));

  -- ------------------------------------------------------------ 4. the browser can never send a price
  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_o := pg_temp.place(jsonb_build_array(jsonb_build_object('product_id', v_p4, 'quantity', 1,
    'bundle_unit_price', 1, 'bundle_campaign_id', v_camp, 'bundle_normal', 1, 'bundle_name', 'Fake')));
  PERFORM set_config('request.jwt.claims', c_admin, true);
  PERFORM pg_temp.ck('4 A normal line carrying bundle price fields is charged its real price (৳1,000), no bundle, no campaign',
    (SELECT unit_price = 1000 AND bundle_id IS NULL AND bundle_name IS NULL AND campaign_id IS NULL
     FROM order_items WHERE order_id = v_o),
    (SELECT unit_price::text FROM order_items WHERE order_id = v_o));

  -- ------------------------------------------------------------ 5. a cart with no bundle is unchanged
  v_j := jsonb_build_array(pg_temp.line(v_p4, 2), jsonb_build_object('product_id', v_p5, 'variant_id', NULL, 'quantity', 1));
  PERFORM pg_temp.ck('5 bundle_expand_items leaves a cart without bundles exactly as it was', bundle_expand_items(v_j) = v_j,
    bundle_expand_items(v_j)::text);
  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_o := pg_temp.place(v_j, v_code);
  PERFORM set_config('request.jwt.claims', c_admin, true);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('5 Normal cart: ৳2,000 + sale ৳900, 10% code on ৳2,000 only, delivery charged (below ৳4,100)',
    v_row.subtotal = 2900 AND v_row.discount = 200 AND v_row.delivery_fee = v_fee AND v_row.total = 2700 + v_fee
    AND v_row.promo_code = v_code,
    format('sub %s disc %s fee %s total %s', v_row.subtotal, v_row.discount, v_row.delivery_fee, v_row.total));
  PERFORM pg_temp.ck('5 ... its lines as before: no bundle on either, the sale line keeps its campaign',
    (SELECT count(*) FROM order_items WHERE order_id = v_o) = 2
    AND (SELECT bool_and(bundle_id IS NULL AND bundle_name IS NULL) FROM order_items WHERE order_id = v_o)
    AND (SELECT unit_price = 900 AND campaign_id = v_camp AND campaign_normal_price = 1000 FROM order_items WHERE order_id = v_o AND product_id = v_p5)
    AND (SELECT unit_price = 1000 AND campaign_id IS NULL AND line_total = 2000 FROM order_items WHERE order_id = v_o AND product_id = v_p4));

  -- ------------------------------------------------------------ 6. Inventory mode On (this transaction only)
  PERFORM set_config('inventory.test_mode', 'on', true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_lot := inventory_save_lot(jsonb_build_object(
    'source_type', 'wholesale', 'lot_date', to_char(current_date, 'YYYY-MM-DD'), 'costs_pending', false, 'notes', 'e2e b81',
    'items', jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'qty', 10, 'entry_unit', 'pack', 'unit_price_foreign', '500'),
      jsonb_build_object('product_id', v_p2, 'qty', 10, 'entry_unit', 'pack', 'unit_price_foreign', '500'),
      jsonb_build_object('product_id', v_p3, 'qty', 10, 'entry_unit', 'pack', 'unit_price_foreign', '500')),
    'costs', '[]'::jsonb));
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.ck('6 Mode On: the shop stock follows the lots (10 each)',
    pg_temp.stock(v_p1) = 10 AND pg_temp.stock(v_p2) = 10 AND pg_temp.stock(v_p3) = 10,
    format('%s %s %s', pg_temp.stock(v_p1), pg_temp.stock(v_p2), pg_temp.stock(v_p3)));
  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_o := pg_temp.place(jsonb_build_array(pg_temp.bundle(v_bundle, 2)));
  PERFORM set_config('request.jwt.claims', c_admin, true);
  PERFORM pg_temp.ck('6 Each of the three bundle lines took 2 units from the lot',
    (SELECT count(*) FROM order_item_lots ol JOIN order_items oi ON oi.id = ol.order_item_id WHERE oi.order_id = v_o) = 3
    AND (SELECT bool_and(qty_remaining = 8) FROM lot_items WHERE lot_id = v_lot)
    AND pg_temp.stock(v_p1) = 8 AND pg_temp.stock(v_p2) = 8 AND pg_temp.stock(v_p3) = 8,
    (SELECT string_agg(qty_remaining::text, ' ') FROM lot_items WHERE lot_id = v_lot));
  PERFORM cancel_order(v_o, 'B81 test');
  PERFORM pg_temp.ck('6 Cancelled: the units go back to the lot and the stock is 10 again',
    (SELECT bool_and(qty_remaining = 10) FROM lot_items WHERE lot_id = v_lot)
    AND pg_temp.stock(v_p1) = 10 AND pg_temp.stock(v_p2) = 10 AND pg_temp.stock(v_p3) = 10,
    (SELECT string_agg(qty_remaining::text, ' ') FROM lot_items WHERE lot_id = v_lot));
  PERFORM set_config('inventory.test_mode', '', true);

  -- ------------------------------------------------------------ 7. saving the campaign keeps the bundle's id
  v_j := admin_campaign_bundles(v_camp);
  PERFORM admin_save_campaign_bundles(v_camp, jsonb_build_array(
    (v_j -> 0) || jsonb_build_object('name', 'Hair Care Bundle 2', 'is_live', false)));
  PERFORM pg_temp.ck('7 Saving again with its id keeps the same bundle (renamed, switched off)',
    (SELECT count(*) FROM campaign_bundles WHERE campaign_id = v_camp) = 1
    AND (SELECT id = v_bundle AND name = 'Hair Care Bundle 2' AND NOT is_live FROM campaign_bundles WHERE campaign_id = v_camp)
    AND (SELECT count(*) FROM campaign_bundle_items WHERE bundle_id = v_bundle) = 3);
  PERFORM pg_temp.ck('7 Past orders keep their bundle id and the name it had when bought',
    EXISTS (SELECT 1 FROM order_items WHERE bundle_id = v_bundle AND bundle_name = 'Hair Care Bundle'));
  PERFORM admin_save_campaign_bundles(v_camp, '[]'::jsonb);
  PERFORM pg_temp.ck('7 Bundle deleted: past order lines keep their name, the id is emptied, prices untouched',
    NOT EXISTS (SELECT 1 FROM order_items WHERE bundle_id = v_bundle)
    AND EXISTS (SELECT 1 FROM order_items oi JOIN orders o ON o.id = oi.order_id
                WHERE o.address_line = 'B81 road' AND oi.bundle_id IS NULL AND oi.bundle_name = 'Hair Care Bundle' AND oi.unit_price = 1400));
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
