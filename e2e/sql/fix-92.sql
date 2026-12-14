-- Fix 92 (Edit order saved an ADDED product at the regular price instead of
-- the campaign price), tested on the database (run by e2e/fix-92.spec.ts
-- through the Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (products "F92 …",
-- a campaign "F92 …", one order for them); Inventory mode is set Off inside
-- the transaction only. The spec puts migration-085 in front of this file
-- (same transaction, without its BEGIN / COMMIT), so it works before and
-- after Naeem runs it.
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
  v_p1      uuid;  -- retail 1000, offer 900; joins the campaign (740) after the order
  v_p2      uuid;  -- retail 500, never in a campaign
  v_p3      uuid;  -- own size 1800 + size A 1500 (campaign 1200)
  v_p3a     uuid;
  v_p4      uuid;  -- retail 800, campaign 600; added with a typed price
  v_p5      uuid;  -- retail 650, campaign 620; added with no price
  v_l1      uuid;
  v_l2      uuid;
  v_o       uuid;
  v_row     record;
  v_line    record;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test admin account was not found';
  END IF;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;

  PERFORM set_config('request.jwt.claims', c_admin, true);

  -- ------------------------------------------------------------ setup (rolled back)
  PERFORM set_config('inventory.mode_change', 'on', true);
  UPDATE app_settings SET value = 'false' WHERE key = 'inventory_mode';
  PERFORM set_config('inventory.mode_change', '', true);
  PERFORM set_config('inventory.test_mode', '', true);

  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('F92-1-' || v_tag, 'f92-1-' || v_tag, 'F92 One ' || v_tag, 1000, 900, 'in_stock', 50, true) RETURNING id INTO v_p1;
  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('F92-2-' || v_tag, 'f92-2-' || v_tag, 'F92 Two ' || v_tag, 500, NULL, 'in_stock', 50, true) RETURNING id INTO v_p2;
  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('F92-3-' || v_tag, 'f92-3-' || v_tag, 'F92 Three ' || v_tag, 1800, NULL, 'in_stock', 50, true) RETURNING id INTO v_p3;
  INSERT INTO product_variants (product_id, region, size, retail_price, offer_price, in_stock, stock_quantity, sort_order)
    VALUES (v_p3, 'AU', '100ml', 1500, NULL, true, 50, 0) RETURNING id INTO v_p3a;
  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('F92-4-' || v_tag, 'f92-4-' || v_tag, 'F92 Four ' || v_tag, 800, NULL, 'in_stock', 50, true) RETURNING id INTO v_p4;
  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('F92-5-' || v_tag, 'f92-5-' || v_tag, 'F92 Five ' || v_tag, 650, NULL, 'in_stock', 50, true) RETURNING id INTO v_p5;

  -- The order is placed BEFORE the campaign: One at ৳900, Two at ৳500.
  SELECT order_id INTO v_o FROM admin_create_order_v2(
    p_source => 'facebook',
    p_items => jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'quantity', 1, 'sold_price', 900),
      jsonb_build_object('product_id', v_p2, 'quantity', 1, 'sold_price', 500)),
    p_full_name => 'F92 Admin ' || v_tag, p_phone => '01799992001', p_division => 'Dhaka', p_district => 'Dhaka',
    p_thana => 'Gulshan', p_address_line => 'F92 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => 70);
  SELECT id INTO v_l1 FROM order_items WHERE order_id = v_o AND product_id = v_p1;
  SELECT id INTO v_l2 FROM order_items WHERE order_id = v_o AND product_id = v_p2;
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('0 The order before the campaign: 900 + 500 + 70 = ৳1,470', v_row.total = 1470, v_row.total::text);

  -- Now a campaign starts (One ৳740, Three size A ৳1,200, Four ৳600, Five ৳620).
  PERFORM admin_save_campaign(jsonb_build_object(
    'name', 'F92 Live ' || v_tag, 'style', 'plain', 'discount_mode', 'own_price',
    'starts_at', now() - interval '1 hour', 'ends_at', now() + interval '2 days', 'is_enabled', true,
    'items', jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'campaign_price', 740, 'sort_order', 0),
      jsonb_build_object('product_id', v_p3, 'variant_id', v_p3a, 'campaign_price', 1200, 'sort_order', 1),
      jsonb_build_object('product_id', v_p4, 'campaign_price', 600, 'sort_order', 2),
      jsonb_build_object('product_id', v_p5, 'campaign_price', 620, 'sort_order', 3))));
  PERFORM pg_temp.ck('0 The made-up campaign is live (Five ৳620)',
    (SELECT price FROM campaign_sale_price(v_p5, NULL, 650, NULL)) = 620);

  -- ------------------------------------------------------------ the edit
  -- What the Edit order screen sends: the two saved lines (One's quantity
  -- 1 → 2, no price), Five added with NO price (a moderator, or the old
  -- screen), Three size A added at the shown ৳1,200 (the Super Admin's
  -- screen now), Four added with a typed ৳555.
  PERFORM admin_edit_order(v_o, jsonb_build_object('items', jsonb_build_array(
    jsonb_build_object('id', v_l1, 'quantity', 2),
    jsonb_build_object('id', v_l2, 'quantity', 1),
    jsonb_build_object('product_id', v_p5, 'variant_id', NULL, 'quantity', 1),
    jsonb_build_object('product_id', v_p3, 'variant_id', v_p3a, 'quantity', 1, 'unit_price', 1200),
    jsonb_build_object('product_id', v_p4, 'variant_id', NULL, 'quantity', 1, 'unit_price', 555))));

  SELECT * INTO v_line FROM order_items WHERE order_id = v_o AND product_id = v_p5;
  PERFORM pg_temp.ck('1 Added with no price: the campaign price ৳620 (was ৳650), no discount reason',
    v_line.unit_price = 620 AND v_line.list_price = 620 AND v_line.reason IS NULL,
    format('%s list %s %s', v_line.unit_price, v_line.list_price, v_line.reason));
  SELECT * INTO v_line FROM order_items WHERE order_id = v_o AND product_id = v_p3;
  PERFORM pg_temp.ck('1 Added size in the campaign at the shown ৳1,200, no discount reason',
    v_line.unit_price = 1200 AND v_line.list_price = 1200 AND v_line.reason IS NULL,
    format('%s list %s %s', v_line.unit_price, v_line.list_price, v_line.reason));
  SELECT * INTO v_line FROM order_items WHERE order_id = v_o AND product_id = v_p4;
  PERFORM pg_temp.ck('2 A typed price is saved as typed (৳555)', v_line.unit_price = 555, format('%s list %s', v_line.unit_price, v_line.list_price));
  SELECT * INTO v_line FROM order_items WHERE id = v_l1;
  PERFORM pg_temp.ck('3 A line already on the order keeps its saved ৳900 (not re-priced to the campaign ৳740)',
    v_line.unit_price = 900 AND v_line.quantity = 2 AND v_line.line_total = 1800,
    format('%s ×%s = %s', v_line.unit_price, v_line.quantity, v_line.line_total));
  SELECT * INTO v_line FROM order_items WHERE id = v_l2;
  PERFORM pg_temp.ck('3 A line not in the campaign keeps ৳500', v_line.unit_price = 500, v_line.unit_price::text);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('4 Total = 2 × 900 + 500 + 620 + 1,200 + 555 + 70 = ৳4,745',
    v_row.total = 4745 AND v_row.subtotal = 4675, format('total %s subtotal %s', v_row.total, v_row.subtotal));

  -- ------------------------------------------------------------ the campaign ends
  -- An edit after the campaign ended re-prices nothing that is saved.
  UPDATE campaigns SET ends_at = now() - interval '1 minute', starts_at = now() - interval '2 hours'
  WHERE name = 'F92 Live ' || v_tag;
  PERFORM admin_edit_order(v_o, jsonb_build_object('items', (
    SELECT jsonb_agg(jsonb_build_object('id', id, 'quantity', quantity)) FROM order_items WHERE order_id = v_o)
    || jsonb_build_array(jsonb_build_object('product_id', v_p2, 'variant_id', NULL, 'quantity', 1))));
  SELECT * INTO v_line FROM order_items WHERE order_id = v_o AND product_id = v_p5;
  PERFORM pg_temp.ck('5 After the campaign ends, a saved campaign line keeps ৳620', v_line.unit_price = 620, v_line.unit_price::text);
  SELECT * INTO v_line FROM order_items WHERE id = v_l1;
  PERFORM pg_temp.ck('5 After the campaign ends, the saved ৳900 line is unchanged', v_line.unit_price = 900, v_line.unit_price::text);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('5 Total = 4,745 + one more Two at ৳500 = ৳5,245', v_row.total = 5245, v_row.total::text);
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
