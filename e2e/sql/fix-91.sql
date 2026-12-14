-- Fix 91 (admin New order saved the regular price instead of the campaign
-- price), tested on the database (run by e2e/fix-91.spec.ts through the
-- Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (products "F91 …",
-- a campaign "F91 …"); Inventory mode is set Off inside the transaction only.
-- The spec puts migration-083 in front of this file (same transaction,
-- without its BEGIN / COMMIT), so it works before and after Naeem runs it.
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
  v_tag     text := to_char(clock_timestamp(), 'HH24MISSMS');
  v_fee     numeric := 70;
  v_p1      uuid;  -- retail 1000, offer 900, campaign 740
  v_p2      uuid;  -- retail 500, never in a campaign
  v_p3      uuid;  -- own size 1800 + size A 1500 (campaign 1200)
  v_p3a     uuid;
  v_camp    uuid;
  v_o       uuid;
  v_row     record;
  v_line    record;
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

  PERFORM set_config('request.jwt.claims', c_admin, true);

  -- ------------------------------------------------------------ setup (rolled back)
  PERFORM set_config('inventory.mode_change', 'on', true);
  UPDATE app_settings SET value = 'false' WHERE key = 'inventory_mode';
  PERFORM set_config('inventory.mode_change', '', true);
  PERFORM set_config('inventory.test_mode', '', true);

  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('F91-1-' || v_tag, 'f91-1-' || v_tag, 'F91 One ' || v_tag, 1000, 900, 'in_stock', 50, true) RETURNING id INTO v_p1;
  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('F91-2-' || v_tag, 'f91-2-' || v_tag, 'F91 Two ' || v_tag, 500, NULL, 'in_stock', 50, true) RETURNING id INTO v_p2;
  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('F91-3-' || v_tag, 'f91-3-' || v_tag, 'F91 Three ' || v_tag, 1800, NULL, 'in_stock', 50, true) RETURNING id INTO v_p3;
  INSERT INTO product_variants (product_id, region, size, retail_price, offer_price, in_stock, stock_quantity, sort_order)
    VALUES (v_p3, 'AU', '100ml', 1500, NULL, true, 50, 0) RETURNING id INTO v_p3a;

  v_camp := admin_save_campaign(jsonb_build_object(
    'name', 'F91 Live ' || v_tag, 'style', 'plain', 'discount_mode', 'own_price',
    'starts_at', now() - interval '1 hour', 'ends_at', now() + interval '2 days', 'is_enabled', true,
    'items', jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'campaign_price', 740, 'sort_order', 0),
      jsonb_build_object('product_id', v_p3, 'variant_id', v_p3a, 'campaign_price', 1200, 'sort_order', 1))));
  PERFORM pg_temp.ck('0 The made-up campaign is live (One ৳740)',
    (SELECT price FROM campaign_sale_price(v_p1, NULL, 1000, 900)) = 740);

  -- ------------------------------------------------------------ 1. the screen sends its price
  -- What the New order screen sends now: the campaign price as shown.
  SELECT order_id INTO v_o FROM admin_create_order_v2(
    p_source => 'facebook',
    p_items => jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'quantity', 1, 'sold_price', 740),
      jsonb_build_object('product_id', v_p2, 'quantity', 1, 'sold_price', 500)),
    p_full_name => 'F91 Admin ' || v_tag, p_phone => '01799991001', p_division => 'Dhaka', p_district => 'Dhaka',
    p_thana => 'Gulshan', p_address_line => 'F91 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => v_fee);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('1 Screen price sent: total = ৳740 + ৳500 + ৳70 = ৳1,310 (the screen total)',
    v_row.total = 1310 AND v_row.subtotal = 1240, format('total %s subtotal %s', v_row.total, v_row.subtotal));
  SELECT * INTO v_line FROM order_items WHERE order_id = v_o AND product_id = v_p1;
  PERFORM pg_temp.ck('1 Campaign line saved at ৳740 with no discount reason',
    v_line.unit_price = 740 AND v_line.reason IS NULL, format('%s %s list %s', v_line.unit_price, v_line.reason, v_line.list_price));

  -- ------------------------------------------------------------ 2. no price sent (the old bug)
  SELECT order_id INTO v_o FROM admin_create_order_v2(
    p_source => 'whatsapp',
    p_items => jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'quantity', 2),
      jsonb_build_object('product_id', v_p3, 'variant_id', v_p3a, 'quantity', 1),
      jsonb_build_object('product_id', v_p2, 'quantity', 1)),
    p_full_name => 'F91 Admin ' || v_tag, p_phone => '01799991001', p_division => 'Dhaka', p_district => 'Dhaka',
    p_thana => 'Gulshan', p_address_line => 'F91 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => v_fee);
  SELECT * INTO v_line FROM order_items WHERE order_id = v_o AND product_id = v_p1;
  PERFORM pg_temp.ck('2 No price sent: the database uses the campaign price ৳740 (was ৳900)',
    v_line.unit_price = 740 AND v_line.list_price = 740, format('%s list %s', v_line.unit_price, v_line.list_price));
  SELECT * INTO v_line FROM order_items WHERE order_id = v_o AND product_id = v_p3;
  PERFORM pg_temp.ck('2 A size in the campaign: ৳1,200 (was ৳1,500)', v_line.unit_price = 1200, v_line.unit_price::text);
  SELECT * INTO v_line FROM order_items WHERE order_id = v_o AND product_id = v_p2;
  PERFORM pg_temp.ck('2 A product not in the campaign keeps its own price ৳500', v_line.unit_price = 500, v_line.unit_price::text);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('2 Total = 2 × 740 + 1,200 + 500 + 70 = ৳3,250', v_row.total = 3250, v_row.total::text);

  -- ------------------------------------------------------------ 3. typed price and Free
  SELECT order_id INTO v_o FROM admin_create_order_v2(
    p_source => 'phone',
    p_items => jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'quantity', 1, 'sold_price', 555, 'reason', 'promotion'),
      jsonb_build_object('product_id', v_p2, 'quantity', 1, 'sold_price', 0, 'reason', 'gift')),
    p_full_name => 'F91 Admin ' || v_tag, p_phone => '01799991001', p_division => 'Dhaka', p_district => 'Dhaka',
    p_thana => 'Gulshan', p_address_line => 'F91 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => v_fee);
  SELECT * INTO v_line FROM order_items WHERE order_id = v_o AND product_id = v_p1;
  PERFORM pg_temp.ck('3 A typed price is saved as typed (৳555)', v_line.unit_price = 555 AND v_line.reason = 'promotion',
    format('%s %s', v_line.unit_price, v_line.reason));
  SELECT * INTO v_line FROM order_items WHERE order_id = v_o AND product_id = v_p2;
  PERFORM pg_temp.ck('3 Free is saved as ৳0', v_line.unit_price = 0, v_line.unit_price::text);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('3 Total = 555 + 0 + 70 = ৳625', v_row.total = 625, v_row.total::text);

  -- ------------------------------------------------------------ 4. website order
  -- A customer's browser sends made-up prices: every one is ignored.
  PERFORM set_config('request.jwt.claims', c_cust, true);
  SELECT order_id INTO v_o FROM place_order(
    jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'quantity', 1, 'sold_price', 1, 'unit_price', 1, 'price', 1,
                         'bundle_unit_price', 1, 'bundle_normal', 1),
      jsonb_build_object('product_id', v_p2, 'quantity', 1, 'sold_price', 1, 'unit_price', 1)),
    'F91 Customer', '01799991002', 'Dhaka', 'Dhaka', 'Gulshan', 'F91 road', 'inside_dhaka', 'cod', NULL, NULL, NULL);
  PERFORM set_config('request.jwt.claims', c_admin, true);
  SELECT * INTO v_line FROM order_items WHERE order_id = v_o AND product_id = v_p1;
  PERFORM pg_temp.ck('4 Website: the campaign price ৳740 is charged, the browser''s ৳1 is ignored',
    v_line.unit_price = 740 AND v_line.campaign_id = v_camp, format('%s %s', v_line.unit_price, v_line.campaign_id));
  SELECT * INTO v_line FROM order_items WHERE order_id = v_o AND product_id = v_p2;
  PERFORM pg_temp.ck('4 Website: a normal product at its own price ৳500', v_line.unit_price = 500, v_line.unit_price::text);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('4 Website subtotal ৳1,240', v_row.subtotal = 1240, v_row.subtotal::text);

  -- ------------------------------------------------------------ 5. who may set a price
  PERFORM set_config('request.jwt.claims', c_cust, true);
  BEGIN
    PERFORM admin_create_order_v2(
      p_source => 'facebook',
      p_items => jsonb_build_array(jsonb_build_object('product_id', v_p1, 'quantity', 1, 'sold_price', 1)),
      p_full_name => 'F91 Sneaky', p_phone => '01799991003', p_division => 'Dhaka', p_district => 'Dhaka',
      p_thana => 'Gulshan', p_address_line => 'F91 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => v_fee);
    PERFORM pg_temp.ck('5 A customer cannot create an admin order with a price', false, 'it was accepted');
  EXCEPTION WHEN others THEN
    PERFORM pg_temp.ck('5 A customer cannot create an admin order with a price', SQLERRM = 'Not authorized.', SQLERRM);
  END;
  PERFORM set_config('request.jwt.claims', c_admin, true);
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
