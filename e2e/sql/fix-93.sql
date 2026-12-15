-- Fix 93 (a merge left a "sold without stock" line open and dropped the
-- merged product's photos), tested on the database (run by
-- e2e/fix-93.spec.ts through the Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (products "F93 …",
-- their orders and lots). Inventory mode is turned On only inside this
-- transaction (inventory.test_mode). The spec puts migration-087 in front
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
  v_admin   uuid;
  c_admin   text;
  v_tag     text := to_char(clock_timestamp(), 'HH24MISSMS');
  v_a       uuid;  -- stays, no photo, gets the lot
  v_b       uuid;  -- merged, with a photo, sold without stock
  v_c       uuid;  -- stays, two photos
  v_d       uuid;  -- merged, one photo the same as C's + one new
  v_g       uuid;  -- normal case: sold first, lot later, same product
  v_o       uuid;
  v_og      uuid;
  v_item    uuid;
  v_lot     uuid;
  v_li      uuid;
  v_j       jsonb;
  v_log0    bigint;
  v_p       products%ROWTYPE;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test admin account was not found';
  END IF;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;

  PERFORM set_config('request.jwt.claims', c_admin, true);
  -- Inventory mode On for this transaction only.
  PERFORM set_config('inventory.test_mode', 'on', true);

  -- ------------------------------------------------------------ setup
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('F93-A-' || v_tag, 'f93-a-' || v_tag, 'F93 Cream (Canada) ' || v_tag, 1650, 'out_of_stock', 0, true)
  RETURNING id INTO v_a;
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active,
                        image_url, image_urls, image_urls_thumb)
  VALUES ('F93-B-' || v_tag, 'f93-b-' || v_tag, 'F93 Cream ' || v_tag, 1650, 'out_of_stock', 0, true,
          'https://example.test/f93/b1.webp', ARRAY['https://example.test/f93/b1.webp'],
          ARRAY['https://example.test/f93/card/b1.webp'])
  RETURNING id INTO v_b;

  -- 1. B sells 1 with no stock.
  SELECT order_id INTO v_o FROM admin_create_order_v2(
    p_source => 'phone', p_items => jsonb_build_array(jsonb_build_object('product_id', v_b, 'quantity', 1, 'sold_price', 1250)),
    p_full_name => 'F93 Buyer ' || v_tag, p_phone => '01799993001', p_division => 'Dhaka', p_district => 'Dhaka',
    p_thana => 'Gulshan', p_address_line => 'F93 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => 70,
    p_allow_negative_stock => true);
  SELECT id INTO v_item FROM order_items WHERE order_id = v_o;
  PERFORM pg_temp.ck('1 B sold 1 with no stock: one open "sold without stock" line, no unit from a lot',
    (SELECT count(*) FROM stock_shortfalls WHERE order_item_id = v_item AND status = 'open' AND units = 1) = 1
    AND NOT EXISTS (SELECT 1 FROM order_item_lots WHERE order_item_id = v_item));

  -- 2. A gets a lot of 1 (while A and B are still two products).
  v_lot := inventory_save_lot(jsonb_build_object('source_type', 'wholesale', 'lot_date', inventory_dhaka_today(),
    'costs_pending', false, 'notes', 'F93 ' || v_tag,
    'items', jsonb_build_array(jsonb_build_object('product_id', v_a, 'qty', 1, 'unit_price_foreign', '1067')),
    'costs', '[]'::jsonb));
  SELECT id INTO v_li FROM lot_items WHERE lot_id = v_lot AND product_id = v_a;
  PERFORM pg_temp.ck('2 A''s lot of 1 cannot fill B''s line: A shows 1 in stock, B''s line still open',
    (SELECT stock_quantity FROM products WHERE id = v_a) = 1
    AND (SELECT qty_remaining FROM lot_items WHERE id = v_li) = 1
    AND (SELECT status FROM stock_shortfalls WHERE order_item_id = v_item) = 'open',
    (SELECT stock_quantity FROM products WHERE id = v_a)::text);

  -- 3. Merge B into A.
  SELECT max(id) INTO v_log0 FROM activity_log;
  v_j := admin_merge_products(v_b, v_a, '{}'::jsonb);
  SELECT * INTO v_p FROM products WHERE id = v_a;

  PERFORM pg_temp.ck('3 B is gone, its order line is on A',
    NOT EXISTS (SELECT 1 FROM products WHERE id = v_b)
    AND (SELECT product_id FROM order_items WHERE id = v_item) = v_a);
  PERFORM pg_temp.ck('3 A has B''s photo as its main photo (and its small copy)',
    v_p.image_url = 'https://example.test/f93/b1.webp'
    AND v_p.image_urls = ARRAY['https://example.test/f93/b1.webp']
    AND v_p.image_urls_thumb = ARRAY['https://example.test/f93/card/b1.webp'],
    format('%s / %s / %s', v_p.image_url, v_p.image_urls, v_p.image_urls_thumb));
  PERFORM pg_temp.ck('3 A''s stock is 0 and shows Out of stock',
    v_p.stock_quantity = 0 AND v_p.stock_status = 'out_of_stock',
    format('%s %s', v_p.stock_quantity, v_p.stock_status));
  PERFORM pg_temp.ck('3 The sale took the 1 unit from A''s lot (lot left 0)',
    (SELECT qty_remaining FROM lot_items WHERE id = v_li) = 0
    AND (SELECT count(*) FROM order_item_lots WHERE order_item_id = v_item AND lot_item_id = v_li AND units = 1) = 1,
    (SELECT qty_remaining FROM lot_items WHERE id = v_li)::text);
  PERFORM pg_temp.ck('3 The "sold without stock" line is closed as filled (kept, not deleted)',
    (SELECT count(*) FROM stock_shortfalls WHERE order_item_id = v_item) = 1
    AND (SELECT status = 'filled' AND filled_lot_item_id = v_li FROM stock_shortfalls WHERE order_item_id = v_item)
    AND NOT EXISTS (SELECT 1 FROM stock_shortfalls WHERE product_id = v_a AND status = 'open'));
  PERFORM pg_temp.ck('3 The sale''s cost is the lot''s cost (৳1,067, from lots)',
    (SELECT source = 'lots' AND unit_cost_bdt = 1067 FROM order_item_costs WHERE order_item_id = v_item),
    (SELECT source || ' ' || unit_cost_bdt FROM order_item_costs WHERE order_item_id = v_item));
  PERFORM pg_temp.ck('3 The merge answers what moved: 1 order line, 1 photo, 1 unit filled (with its order number)',
    (v_j -> 'moved' ->> 'order_items')::int = 1 AND (v_j -> 'moved' ->> 'photos')::int = 1
    AND (v_j -> 'moved' ->> 'shortfall_units_filled')::int = 1
    AND v_j -> 'filled' -> 0 ->> 'order_number' = (SELECT order_number FROM orders WHERE id = v_o)
    AND (v_j -> 'filled' -> 0 ->> 'units')::int = 1,
    v_j::text);
  PERFORM pg_temp.ck('3 One merge line in the Activity Log, with the photo and the filled line',
    (SELECT count(*) FROM activity_log WHERE id > v_log0 AND action = 'product.merged') = 1
    AND (SELECT jsonb_array_length(details -> 'photos_added') = 1 AND jsonb_array_length(details -> 'shortfalls_filled') = 1
         FROM activity_log WHERE id > v_log0 AND action = 'product.merged'),
    (SELECT summary FROM activity_log WHERE id > v_log0 AND action = 'product.merged'));

  -- 4. Both have photos: the kept product's stay first, the other's new
  --    ones follow, a photo both have is not doubled.
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active,
                        image_url, image_urls, image_urls_thumb)
  VALUES ('F93-C-' || v_tag, 'f93-c-' || v_tag, 'F93 Toner ' || v_tag, 900, 'out_of_stock', 0, true,
          'https://example.test/f93/c1.webp', ARRAY['https://example.test/f93/c1.webp', 'https://example.test/f93/c2.webp'],
          ARRAY['https://example.test/f93/card/c1.webp'])
  RETURNING id INTO v_c;
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active,
                        image_url, image_urls, image_urls_thumb)
  VALUES ('F93-D-' || v_tag, 'f93-d-' || v_tag, 'F93 Toner copy ' || v_tag, 900, 'out_of_stock', 0, true,
          'https://example.test/f93/c2.webp', ARRAY['https://example.test/f93/c2.webp', 'https://example.test/f93/d1.webp'],
          ARRAY['https://example.test/f93/card/c2.webp', 'https://example.test/f93/card/d1.webp'])
  RETURNING id INTO v_d;
  v_j := admin_merge_products(v_d, v_c, '{}'::jsonb);
  SELECT * INTO v_p FROM products WHERE id = v_c;
  PERFORM pg_temp.ck('4 Both with photos: kept product''s photos first, then the new one; small copies line up',
    v_p.image_url = 'https://example.test/f93/c1.webp'
    AND v_p.image_urls = ARRAY['https://example.test/f93/c1.webp', 'https://example.test/f93/c2.webp', 'https://example.test/f93/d1.webp']
    AND v_p.image_urls_thumb = ARRAY['https://example.test/f93/card/c1.webp', 'https://example.test/f93/c2.webp',
                                     'https://example.test/f93/card/d1.webp']
    AND (v_j -> 'moved' ->> 'photos')::int = 1
    AND (v_j -> 'moved' ->> 'shortfall_units_filled')::int = 0,
    format('%s / %s / %s', v_p.image_url, v_p.image_urls, v_p.image_urls_thumb));

  -- 5. The normal case still works: sold first, lot saved later on the SAME product.
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('F93-G-' || v_tag, 'f93-g-' || v_tag, 'F93 Gel ' || v_tag, 800, 'out_of_stock', 0, true)
  RETURNING id INTO v_g;
  SELECT order_id INTO v_og FROM admin_create_order_v2(
    p_source => 'phone', p_items => jsonb_build_array(jsonb_build_object('product_id', v_g, 'quantity', 2, 'sold_price', 800)),
    p_full_name => 'F93 Buyer ' || v_tag, p_phone => '01799993001', p_division => 'Dhaka', p_district => 'Dhaka',
    p_thana => 'Gulshan', p_address_line => 'F93 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => 70,
    p_allow_negative_stock => true);
  PERFORM inventory_save_lot(jsonb_build_object('source_type', 'wholesale', 'lot_date', inventory_dhaka_today(),
    'costs_pending', false, 'notes', 'F93 G ' || v_tag,
    'items', jsonb_build_array(jsonb_build_object('product_id', v_g, 'qty', 3, 'unit_price_foreign', '400')),
    'costs', '[]'::jsonb));
  PERFORM pg_temp.ck('5 Saving a lot still fills "sold without stock" first (2 of 3 taken, 1 in stock, cost ৳400)',
    (SELECT status FROM stock_shortfalls s JOIN order_items oi ON oi.id = s.order_item_id WHERE oi.order_id = v_og) = 'filled'
    AND (SELECT stock_quantity FROM products WHERE id = v_g) = 1
    AND (SELECT source = 'lots' AND unit_cost_bdt = 400 FROM order_item_costs c JOIN order_items oi ON oi.id = c.order_item_id
         WHERE oi.order_id = v_og),
    (SELECT stock_quantity FROM products WHERE id = v_g)::text);

  PERFORM set_config('inventory.test_mode', '', true);
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
