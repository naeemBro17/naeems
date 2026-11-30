-- Fix 72.8 (merge two products), tested on the database (run by
-- e2e/fix-72-8.spec.ts through the Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (products
-- "E2E F728 …", their orders, Kaarbar items / bills, lots, wishlist and
-- buying-price rows). No real product is touched. Inventory mode is set
-- Off inside the transaction, and On only for one part (test_mode, undone
-- with everything else).
--
-- Before Naeem has run migration-066 the spec puts the migration in front
-- of this file (same transaction, without its BEGIN / COMMIT).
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
  d0        numeric;
  v_err     text;
  v_j       jsonb;
  v_t       uuid;   -- the real product (photo, price)
  v_s       uuid;   -- the Kaarbar copy (৳0, hidden)
  v_p2      uuid;   -- pack size 2
  v_o1      uuid;
  v_o2      uuid;
  v_imp     uuid;
  v_ki      uuid;
  v_bill    uuid;
  v_lot     uuid;
  v_li      uuid;
  v_ov      uuid;   -- product with options (source)
  v_ova     uuid;
  v_ovb     uuid;
  v_tv      uuid;   -- product with options (target)
  v_tvx     uuid;
  v_tvy     uuid;
  v_tvz     uuid;
  v_o3      uuid;
  v_m1      uuid;   -- Inventory mode On pair
  v_m2      uuid;
  v_totals0 numeric;
  v_lines0  numeric;
  v_log0    bigint;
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
  EXECUTE $f$CREATE FUNCTION pg_temp.diff() RETURNS numeric LANGUAGE sql AS
    'SELECT (money_position() ->> ''difference'')::numeric'$f$;

  PERFORM set_config('inventory.mode_change', 'on', true);
  UPDATE app_settings SET value = 'false' WHERE key = 'inventory_mode';
  PERFORM set_config('inventory.mode_change', '', true);
  PERFORM set_config('inventory.test_mode', '', true);
  PERFORM set_config('request.jwt.claims', c_admin, true);

  -- ---------------------------------------------------------------- setup
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active, image_url, image_urls)
  VALUES ('E2E-F728-T-' || v_tag, 'e2e-f728-t-' || v_tag, 'E2E F728 Lotion ' || v_tag, 1000, 'in_stock', 4, false,
          'https://example.test/t.webp', ARRAY['https://example.test/t.webp'])
  RETURNING id INTO v_t;
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('E2E-F728-S-' || v_tag, 'e2e-f728-s-' || v_tag, 'e2e f728  lotion ' || v_tag, 0, 'in_stock', 3, false)
  RETURNING id INTO v_s;
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active, pack_size)
  VALUES ('E2E-F728-P2-' || v_tag, 'e2e-f728-p2-' || v_tag, 'E2E F728 Pack of two ' || v_tag, 500, 'in_stock', 1, false, 2)
  RETURNING id INTO v_p2;

  -- Two orders: two lines on the copy, one on the real product.
  v_o1 := gen_random_uuid();
  v_o2 := gen_random_uuid();
  INSERT INTO orders (id, order_number, customer_name, customer_phone, division, district, thana, address_line,
                      delivery_zone, delivery_fee, subtotal, total, payment_method, status, source)
  VALUES (v_o1, 'E2E-F728-A-' || v_tag, 'E2E F728', '01700000000', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road',
          'inside_dhaka', 0, 1500, 1500, 'cod', 'confirmed', 'other'),
         (v_o2, 'E2E-F728-B-' || v_tag, 'E2E F728', '01700000000', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road',
          'inside_dhaka', 0, 900, 900, 'cod', 'delivered', 'other');
  INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, line_total, list_price)
  VALUES (v_o1, v_s, 'Old copy name', 500, 1, 500, 500),
         (v_o1, v_t, 'Real name', 1000, 1, 1000, 1000),
         (v_o2, v_s, 'Old copy name', 450, 2, 900, 450);

  -- Old Kaarbar sales on the copy (made by the import, so "hidden").
  INSERT INTO kaarbar_imports (kind) VALUES ('sales') RETURNING id INTO v_imp;
  INSERT INTO kaarbar_items (name_key, kaarbar_name, kaarbar_price, product_id, made_product_id, match_how, cost_per_pack, import_id)
  VALUES ('e2e f728 ' || v_tag, 'E2E F728 Lotion (Kaarbar)', 450, v_s, v_s, 'hidden', 300, v_imp)
  RETURNING id INTO v_ki;
  INSERT INTO kaarbar_bills (kind, bill_no, bill_date, party_name, items_total, bill_total, import_id)
  VALUES ('sale', 'E2E-F728-' || v_tag, current_date - 400, 'E2E F728', 900, 900, v_imp) RETURNING id INTO v_bill;
  INSERT INTO kaarbar_bill_lines (bill_id, line_no, item_id, kaarbar_name, quantity, rate, line_total)
  VALUES (v_bill, 1, v_ki, 'E2E F728 Lotion (Kaarbar)', 1, 450, 450),
         (v_bill, 2, v_ki, 'E2E F728 Lotion (Kaarbar)', 1, 450, 450);

  -- A lot line of the copy.
  INSERT INTO lots (code, kind, source_type, lot_date, supplier, notes)
  VALUES ('E2E-F728-' || v_tag, 'purchase', 'local', current_date, 'E2E F728 supplier', 'e2e f728 merge test')
  RETURNING id INTO v_lot;
  INSERT INTO lot_items (lot_id, product_id, sort_order, qty, unit_price_foreign, unit_price_bdt, buy_value_bdt,
                         landed_unit_cost_bdt, qty_remaining)
  VALUES (v_lot, v_s, 1, 5, 300, 300, 1500, 300, 5) RETURNING id INTO v_li;

  -- Wishlist: the customer saved both (one row must stay), the admin only the copy.
  INSERT INTO wishlist_items (customer_id, product_id) VALUES (v_cust, v_s), (v_cust, v_t), (v_admin, v_s);
  -- Buying prices on both: the real product's stays.
  INSERT INTO product_buying_prices (product_id, unit_cost_bdt) VALUES (v_s, 111), (v_t, 222);

  -- What must not change: taken after the test rows exist.
  d0 := pg_temp.diff();
  v_totals0 := (SELECT sum(total) FROM orders);
  v_lines0 := (SELECT sum(line_total) FROM order_items);

  -- --------------------------------------------------------------- 1. refusals
  PERFORM set_config('request.jwt.claims', c_cust, true);
  BEGIN
    v_j := admin_merge_products(v_s, v_t, '{}'::jsonb);
    v_err := 'merged';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('1 A customer cannot merge', v_err = 'Only the Super Admin can merge products.', v_err);
  BEGIN
    v_j := admin_merge_products_preview(v_s, v_t);
    v_err := 'previewed';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('1 A customer cannot preview', v_err = 'Only the Super Admin can merge products.', v_err);
  PERFORM set_config('request.jwt.claims', c_admin, true);

  BEGIN
    v_j := admin_merge_products(v_t, v_t, '{}'::jsonb);
    v_err := 'merged';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('1 Source = target refused', v_err = 'A product cannot be merged into itself. Pick another product.', v_err);

  BEGIN
    v_j := admin_merge_products(v_p2, v_t, '{}'::jsonb);
    v_err := 'merged';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('1 Different pack size refused', v_err LIKE 'Pack size or stock unit differ:%', v_err);
  PERFORM pg_temp.ck('1 A refusal changes nothing', EXISTS (SELECT 1 FROM products WHERE id = v_p2)
    AND (SELECT stock_quantity FROM products WHERE id = v_t) = 4);

  -- Options: the source has A and B, the target X, Y and Z (Z sold by 2).
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('E2E-F728-OV-' || v_tag, 'e2e-f728-ov-' || v_tag, 'E2E F728 Serum copy ' || v_tag, 0, 'in_stock', NULL, false)
  RETURNING id INTO v_ov;
  INSERT INTO product_variants (product_id, region, size, retail_price, in_stock, stock_quantity, sort_order)
  VALUES (v_ov, 'AU', '30 ml', 0, true, 2, 1) RETURNING id INTO v_ova;
  INSERT INTO product_variants (product_id, region, size, retail_price, in_stock, stock_quantity, sort_order)
  VALUES (v_ov, 'AU', '50 ml', 0, true, 1, 2) RETURNING id INTO v_ovb;
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('E2E-F728-TV-' || v_tag, 'e2e-f728-tv-' || v_tag, 'E2E F728 Serum ' || v_tag, 900, 'in_stock', NULL, false)
  RETURNING id INTO v_tv;
  INSERT INTO product_variants (product_id, region, size, retail_price, in_stock, stock_quantity, sort_order)
  VALUES (v_tv, 'AU', '30 ml', 900, true, 10, 1) RETURNING id INTO v_tvx;
  INSERT INTO product_variants (product_id, region, size, retail_price, in_stock, stock_quantity, sort_order)
  VALUES (v_tv, 'AU', '50 ml', 1200, false, 0, 2) RETURNING id INTO v_tvy;
  INSERT INTO product_variants (product_id, region, size, retail_price, in_stock, stock_quantity, sort_order, pack_size)
  VALUES (v_tv, 'AU', 'Twin', 1700, true, 3, 3, 2) RETURNING id INTO v_tvz;

  BEGIN
    v_j := admin_merge_products(v_ov, v_tv, jsonb_build_object(v_ova::text, v_tvx::text));
    v_err := 'merged';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('1 An option not matched refused', v_err LIKE 'Pick which option of "E2E F728 Serum%" the option "AU 50 ml" becomes.', v_err);
  BEGIN
    v_j := admin_merge_products(v_ov, v_tv, jsonb_build_object(v_ova::text, v_tvx::text, v_ovb::text, v_tvz::text));
    v_err := 'merged';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('1 An option with another pack size refused', v_err LIKE 'Pack size or stock unit differ:%', v_err);
  UPDATE product_variants SET stock_unit = 'ml' WHERE id = v_tvy;
  BEGIN
    v_j := admin_merge_products(v_ov, v_tv, jsonb_build_object(v_ova::text, v_tvx::text, v_ovb::text, v_tvy::text));
    v_err := 'merged';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('1 An option with another stock unit refused', v_err LIKE 'Pack size or stock unit differ:%', v_err);
  UPDATE product_variants SET stock_unit = 'pcs' WHERE id = v_tvy;
  BEGIN
    v_j := admin_merge_products(v_ov, v_tv, jsonb_build_object(v_ova::text, v_tvx::text, v_ovb::text, v_ova::text));
    v_err := 'merged';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('1 An option matched to an option of another product refused',
    v_err = 'An option was matched to an option of another product. Open Merge again.', v_err);
  BEGIN
    v_j := admin_merge_products(v_s, v_tv, '{}'::jsonb);
    v_err := 'merged';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('1 A product without options into one with options needs its option picked',
    v_err LIKE 'Pick which option of "E2E F728 Serum%" the product "%" becomes.', v_err);

  -- --------------------------------------------------------------- 2. preview
  v_j := admin_merge_products_preview(v_s, v_t);
  PERFORM pg_temp.ck('2 Preview counts what would move',
    (v_j ->> 'order_lines')::int = 2 AND (v_j ->> 'old_sales')::int = 2 AND (v_j ->> 'lots')::int = 1
    AND (v_j ->> 'stock')::int = 3 AND (v_j ->> 'wishlist')::int = 2, v_j::text);
  PERFORM pg_temp.ck('2 Preview of a missing product is empty (also how the page sees the SQL is run)',
    admin_merge_products_preview('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000') IS NULL);

  -- --------------------------------------------------------------- 3. merge
  v_log0 := (SELECT COALESCE(max(id), 0) FROM activity_log);
  v_j := admin_merge_products(v_s, v_t, '{}'::jsonb);
  PERFORM pg_temp.ck('3 The copy is gone', NOT EXISTS (SELECT 1 FROM products WHERE id = v_s), v_j::text);
  PERFORM pg_temp.ck('3 Order lines moved, names and prices kept',
    (SELECT count(*) FROM order_items WHERE product_id = v_t) = 3
    AND (SELECT count(*) FROM order_items WHERE product_name = 'Old copy name' AND product_id = v_t) = 2
    AND (SELECT sum(line_total) FROM order_items WHERE order_id IN (v_o1, v_o2)) = 2400,
    (v_j -> 'moved')::text);
  PERFORM pg_temp.ck('3 Old sales follow the product; the import mark is cleared',
    (SELECT count(*) FROM kaarbar_bill_lines l JOIN kaarbar_items i ON i.id = l.item_id WHERE i.product_id = v_t) = 2
    AND (SELECT made_product_id IS NULL AND match_how = 'hand' FROM kaarbar_items WHERE id = v_ki));
  PERFORM pg_temp.ck('3 The lot line moved', (SELECT product_id FROM lot_items WHERE id = v_li) = v_t);
  PERFORM pg_temp.ck('3 Stock added (4 + 3 = 7)', (SELECT stock_quantity FROM products WHERE id = v_t) = 7,
    (SELECT stock_quantity FROM products WHERE id = v_t)::text);
  PERFORM pg_temp.ck('3 Wishlist: one row for the customer who saved both, the other save moved',
    (SELECT count(*) FROM wishlist_items WHERE customer_id = v_cust AND product_id = v_t) = 1
    AND EXISTS (SELECT 1 FROM wishlist_items WHERE customer_id = v_admin AND product_id = v_t)
    AND NOT EXISTS (SELECT 1 FROM wishlist_items WHERE product_id = v_s));
  PERFORM pg_temp.ck('3 Buying price: the real product''s kept',
    (SELECT count(*) FROM product_buying_prices WHERE product_id = v_t) = 1
    AND (SELECT unit_cost_bdt FROM product_buying_prices WHERE product_id = v_t) = 222);
  PERFORM pg_temp.ck('3 Every order total unchanged', (SELECT sum(total) FROM orders) = v_totals0);
  PERFORM pg_temp.ck('3 No order line amount changed', (SELECT sum(line_total) FROM order_items) = v_lines0);
  PERFORM pg_temp.ck('3 One Activity Log line with the counts',
    (SELECT count(*) FROM activity_log WHERE id > v_log0 AND action = 'product.merged') = 1
    AND (SELECT (details -> 'moved' ->> 'order_items')::int = 2 AND (details -> 'moved' ->> 'old_sales')::int = 2
                AND (details -> 'moved' ->> 'lot_items')::int = 1 AND details ->> 'source_name' LIKE 'e2e f728%'
         FROM activity_log WHERE id > v_log0 AND action = 'product.merged'),
    (SELECT details::text FROM activity_log WHERE id > v_log0 AND action = 'product.merged' LIMIT 1));
  PERFORM pg_temp.ck('3 No other Activity Log line (no per-row noise)',
    (SELECT count(*) FROM activity_log WHERE id > v_log0 AND action <> 'product.merged') = 0,
    (SELECT string_agg(action, ', ') FROM activity_log WHERE id > v_log0));

  PERFORM pg_temp.ck('3 Balance check (money position) unchanged by the merge', abs(pg_temp.diff() - d0) < 0.01,
    d0::text || ' → ' || pg_temp.diff()::text);

  -- ----------------------------------------------------------- 4. with options
  v_o3 := gen_random_uuid();
  INSERT INTO orders (id, order_number, customer_name, customer_phone, division, district, thana, address_line,
                      delivery_zone, delivery_fee, subtotal, total, payment_method, status, source)
  VALUES (v_o3, 'E2E-F728-C-' || v_tag, 'E2E F728', '01700000000', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road',
          'inside_dhaka', 0, 800, 800, 'cod', 'confirmed', 'other');
  INSERT INTO order_items (order_id, product_id, variant_id, product_name, variant_label, unit_price, quantity, line_total, list_price)
  VALUES (v_o3, v_ov, v_ovb, 'Serum copy', '50 ml', 800, 1, 800, 800);
  v_j := admin_merge_products(v_ov, v_tv, jsonb_build_object(v_ova::text, v_tvx::text, v_ovb::text, v_tvy::text));
  PERFORM pg_temp.ck('4 Options: the order line points at the matched option, its label kept',
    (SELECT product_id = v_tv AND variant_id = v_tvy AND variant_label = '50 ml' FROM order_items WHERE order_id = v_o3), v_j::text);
  PERFORM pg_temp.ck('4 Options: each option''s stock added (10 + 2, 0 + 1 and back in stock)',
    (SELECT stock_quantity FROM product_variants WHERE id = v_tvx) = 12
    AND (SELECT stock_quantity = 1 AND in_stock FROM product_variants WHERE id = v_tvy));
  PERFORM pg_temp.ck('4 Options: the copy and its options are gone',
    NOT EXISTS (SELECT 1 FROM products WHERE id = v_ov) AND NOT EXISTS (SELECT 1 FROM product_variants WHERE id IN (v_ova, v_ovb)));

  -- -------------------------------------------------- 5. Inventory mode On
  PERFORM set_config('inventory.test_mode', 'on', true);
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('E2E-F728-M1-' || v_tag, 'e2e-f728-m1-' || v_tag, 'E2E F728 Toner ' || v_tag, 700, 'in_stock', 0, false)
  RETURNING id INTO v_m1;
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('E2E-F728-M2-' || v_tag, 'e2e-f728-m2-' || v_tag, 'E2E F728 Toner copy ' || v_tag, 0, 'in_stock', 0, false)
  RETURNING id INTO v_m2;
  INSERT INTO lot_items (lot_id, product_id, sort_order, qty, unit_price_foreign, unit_price_bdt, buy_value_bdt,
                         landed_unit_cost_bdt, qty_remaining)
  VALUES (v_lot, v_m1, 2, 2, 200, 200, 400, 200, 2), (v_lot, v_m2, 3, 4, 200, 200, 800, 200, 4);
  PERFORM pg_temp.ck('5 Mode On: stock comes from lots before the merge',
    (SELECT stock_quantity FROM products WHERE id = v_m1) = 2 AND (SELECT stock_quantity FROM products WHERE id = v_m2) = 4,
    (SELECT stock_quantity FROM products WHERE id = v_m1)::text || ' / ' || (SELECT stock_quantity FROM products WHERE id = v_m2)::text);
  v_j := admin_merge_products(v_m2, v_m1, '{}'::jsonb);
  PERFORM pg_temp.ck('5 Mode On: the lots moved and the stock equals them (2 + 4 = 6), not added twice',
    (SELECT stock_quantity FROM products WHERE id = v_m1) = 6
    AND (SELECT count(*) FROM lot_items WHERE product_id = v_m1) = 2,
    (SELECT stock_quantity FROM products WHERE id = v_m1)::text);
  PERFORM set_config('inventory.test_mode', '', true);

END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
