-- Fix 82 (a new product or size never had its stock checked), tested on the
-- database (run by e2e/fix-82.spec.ts through the Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (products
-- "E2E F82 …", their sizes, lots and orders). Inventory mode is set Off
-- inside the transaction, and On only through inventory.test_mode (undone
-- with everything else).
--
-- The spec runs this file twice while the live database does not have
-- migration-082 yet: once alone (the bug must still show: "before") and once
-- with the migration in front of it, in the same transaction ("after").
-- Once Naeem has run migration-082 only the "after" run is possible.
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
  v_today   date := inventory_dhaka_today();
  v_fixed   boolean := EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'products_inventory_stock_new')
                       AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'product_variants_inventory_stock_new');
  v_phase   text;
  v_p0      uuid;   -- added while Inventory mode is Off
  v_p1      uuid;   -- added while On, no lot (the 7 live products)
  v_p2      uuid;   -- added while On with a typed stock number
  v_p3      uuid;   -- a lot, sold out through a real order
  v_p4      uuid;   -- product with sizes (Purito-like)
  v_v1      uuid;   -- size with a lot, sold out
  v_v2      uuid;   -- size added with "Add size", no lot
  v_lot     uuid;
  v_l3      uuid;
  v_lv      uuid;
  v_o       uuid;
  v_cnt     bigint;
  v_n       integer;
  v_items   jsonb;
BEGIN
  v_phase := CASE WHEN v_fixed THEN 'after' ELSE 'before' END;
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test admin account was not found';
  END IF;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;
  -- The two read-only checks from the Fix 82 chat, limited to this test's
  -- products: products / sizes whose shop stock does not match their lots.
  EXECUTE $f$CREATE FUNCTION pg_temp.wrong_products(p_tag text) RETURNS bigint LANGUAGE sql AS $q$
    SELECT count(*) FROM products p
    WHERE p.name LIKE 'E2E F82 %' || p_tag
      AND (p.stock_quantity IS DISTINCT FROM GREATEST(floor(COALESCE((SELECT sum(qty_remaining) FROM lot_items li
                 WHERE li.product_id = p.id AND li.variant_id IS NULL), 0)::numeric / GREATEST(p.pack_size, 1))::integer, 0)
           OR (floor(COALESCE((SELECT sum(qty_remaining) FROM lot_items li
                 WHERE li.product_id = p.id AND li.variant_id IS NULL), 0)::numeric / GREATEST(p.pack_size, 1)) <= 0)
              IS DISTINCT FROM (p.stock_status = 'out_of_stock'))$q$$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.wrong_sizes(p_tag text) RETURNS bigint LANGUAGE sql AS $q$
    SELECT count(*) FROM product_variants v JOIN products p ON p.id = v.product_id
    WHERE p.name LIKE 'E2E F82 %' || p_tag
      AND (v.stock_quantity IS DISTINCT FROM GREATEST(floor(COALESCE((SELECT sum(qty_remaining) FROM lot_items li
                 WHERE li.variant_id = v.id), 0)::numeric / GREATEST(v.pack_size, 1))::integer, 0)
           OR v.in_stock IS DISTINCT FROM (floor(COALESCE((SELECT sum(qty_remaining) FROM lot_items li
                 WHERE li.variant_id = v.id), 0)::numeric / GREATEST(v.pack_size, 1)) > 0))$q$$f$;

  PERFORM set_config('inventory.mode_change', 'on', true);
  UPDATE app_settings SET value = 'false' WHERE key = 'inventory_mode';
  PERFORM set_config('inventory.mode_change', '', true);
  PERFORM set_config('inventory.test_mode', '', true);
  PERFORM set_config('request.jwt.claims', c_admin, true);

  -- ===================================== A — Inventory mode Off: untouched
  INSERT INTO products (sku, slug, name, retail_price, is_active)
  VALUES ('E2E-F82-P0-' || v_tag, 'e2e-f82-p0-' || v_tag, 'E2E F82 Off ' || v_tag, 1000, true)
  RETURNING id INTO v_p0;
  PERFORM pg_temp.ck('A1 Mode Off: a new product starts In stock with an empty stock number (the default)',
    (SELECT stock_status = 'in_stock' AND stock_quantity IS NULL FROM products WHERE id = v_p0),
    (SELECT stock_status || ' / ' || COALESCE(stock_quantity::text, 'empty') FROM products WHERE id = v_p0));
  PERFORM pg_temp.ck('A2 Mode Off: one product is now wrong for the lots check (nothing syncs while Off)',
    pg_temp.wrong_products(v_tag) = 1, pg_temp.wrong_products(v_tag)::text);

  -- ===================================== B — Inventory mode On, no lot
  PERFORM set_config('inventory.test_mode', 'on', true);
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('E2E-F82-P1-' || v_tag, 'e2e-f82-p1-' || v_tag, 'E2E F82 New ' || v_tag, 1000, 'in_stock', NULL, true)
  RETURNING id INTO v_p1;
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('E2E-F82-P2-' || v_tag, 'e2e-f82-p2-' || v_tag, 'E2E F82 Typed ' || v_tag, 1000, 'in_stock', 10, true)
  RETURNING id INTO v_p2;
  IF v_fixed THEN
    PERFORM pg_temp.ck('B1 [after] Mode On: a new product with no lot is Out of stock, 0',
      (SELECT stock_status = 'out_of_stock' AND stock_quantity = 0 FROM products WHERE id = v_p1),
      (SELECT stock_status || ' / ' || COALESCE(stock_quantity::text, 'empty') FROM products WHERE id = v_p1));
    PERFORM pg_temp.ck('B2 [after] Mode On: a typed stock number (10) is replaced by what lots hold (0)',
      (SELECT stock_status = 'out_of_stock' AND stock_quantity = 0 FROM products WHERE id = v_p2),
      (SELECT stock_status || ' / ' || COALESCE(stock_quantity::text, 'empty') FROM products WHERE id = v_p2));
  ELSE
    PERFORM pg_temp.ck('B1 [before] Mode On: the bug — a new product with no lot stays In stock, empty',
      (SELECT stock_status = 'in_stock' AND stock_quantity IS NULL FROM products WHERE id = v_p1),
      (SELECT stock_status || ' / ' || COALESCE(stock_quantity::text, 'empty') FROM products WHERE id = v_p1));
    PERFORM pg_temp.ck('B2 [before] Mode On: the bug — a typed stock number (10) stays',
      (SELECT stock_quantity = 10 FROM products WHERE id = v_p2),
      (SELECT stock_status || ' / ' || COALESCE(stock_quantity::text, 'empty') FROM products WHERE id = v_p2));
  END IF;
  PERFORM pg_temp.ck('B3 Mode On: no Activity Log line from the stock check (only "created")',
    (SELECT count(*) FROM activity_log WHERE entity_id = v_p1::text) = 1,
    (SELECT string_agg(action, ', ') FROM activity_log WHERE entity_id = v_p1::text));

  -- ===================================== C — a lot, sold out by a real order
  INSERT INTO products (sku, slug, name, retail_price, is_active)
  VALUES ('E2E-F82-P3-' || v_tag, 'e2e-f82-p3-' || v_tag, 'E2E F82 Lot ' || v_tag, 1000, true)
  RETURNING id INTO v_p3;
  INSERT INTO products (sku, slug, name, retail_price, is_active)
  VALUES ('E2E-F82-P4-' || v_tag, 'e2e-f82-p4-' || v_tag, 'E2E F82 Sizes ' || v_tag, 1000, true)
  RETURNING id INTO v_p4;
  INSERT INTO product_variants (product_id, region, size, retail_price)
  VALUES (v_p4, 'AU', '15 ml', 800) RETURNING id INTO v_v1;
  INSERT INTO lots (code, kind, source_type, lot_date, supplier, notes)
  VALUES ('E2E-F82-' || v_tag, 'purchase', 'local', v_today, 'E2E F82 supplier', 'e2e f82 test')
  RETURNING id INTO v_lot;
  INSERT INTO lot_items (lot_id, product_id, sort_order, qty, unit_price_foreign, unit_price_bdt, buy_value_bdt,
                         landed_unit_cost_bdt, qty_remaining, expiry_date)
  VALUES (v_lot, v_p3, 1, 2, 400, 400, 800, 400, 2, v_today + 300) RETURNING id INTO v_l3;
  INSERT INTO lot_items (lot_id, product_id, variant_id, sort_order, qty, unit_price_foreign, unit_price_bdt, buy_value_bdt,
                         landed_unit_cost_bdt, qty_remaining, expiry_date)
  VALUES (v_lot, v_p4, v_v1, 2, 1, 300, 300, 300, 300, 1, v_today + 300) RETURNING id INTO v_lv;
  INSERT INTO stock_movements (lot_item_id, movement_type, qty, reference, reason, created_by)
  VALUES (v_l3, 'purchase', 2, 'E2E-F82', NULL, v_admin), (v_lv, 'purchase', 1, 'E2E-F82', NULL, v_admin);
  PERFORM pg_temp.ck('C1 Lot added: product In stock, 2',
    (SELECT stock_status = 'in_stock' AND stock_quantity = 2 FROM products WHERE id = v_p3),
    (SELECT stock_status || ' / ' || COALESCE(stock_quantity::text, 'empty') FROM products WHERE id = v_p3));
  PERFORM pg_temp.ck('C2 Lot added: size In stock, 1',
    (SELECT in_stock AND stock_quantity = 1 FROM product_variants WHERE id = v_v1),
    (SELECT in_stock::text || ' / ' || COALESCE(stock_quantity::text, 'empty') FROM product_variants WHERE id = v_v1));

  v_items := jsonb_build_array(
    jsonb_build_object('product_id', v_p3, 'variant_id', NULL, 'quantity', 2,
                       'sold_price', 1000, 'sold_unit', NULL, 'reason', NULL, 'reason_note', NULL),
    jsonb_build_object('product_id', v_p4, 'variant_id', v_v1, 'quantity', 1,
                       'sold_price', 800, 'sold_unit', NULL, 'reason', NULL, 'reason_note', NULL));
  SELECT c.order_id INTO v_o
  FROM admin_create_order_v3('phone', v_items, 'E2E F82', '01700000000', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road',
                             'inside_dhaka', 70, 0, NULL, NULL, NULL, false, NULL, false, 0, NULL, NULL, 'cod', NULL,
                             v_today) c;
  PERFORM pg_temp.ck('C3 Real order took every unit from the lots (sale stock movements written)',
    (SELECT qty_remaining FROM lot_items WHERE id = v_l3) = 0 AND (SELECT qty_remaining FROM lot_items WHERE id = v_lv) = 0
    AND (SELECT count(*) FROM stock_movements WHERE lot_item_id IN (v_l3, v_lv) AND movement_type = 'sale') = 2,
    (SELECT string_agg(movement_type || ' ' || qty, ', ') FROM stock_movements WHERE lot_item_id IN (v_l3, v_lv)));
  PERFORM pg_temp.ck('C4 Sold out: product Out of stock, 0',
    (SELECT stock_status = 'out_of_stock' AND stock_quantity = 0 FROM products WHERE id = v_p3),
    (SELECT stock_status || ' / ' || COALESCE(stock_quantity::text, 'empty') FROM products WHERE id = v_p3));
  PERFORM pg_temp.ck('C5 Sold out: size Out of stock, 0',
    (SELECT NOT in_stock AND stock_quantity = 0 FROM product_variants WHERE id = v_v1),
    (SELECT in_stock::text || ' / ' || COALESCE(stock_quantity::text, 'empty') FROM product_variants WHERE id = v_v1));

  -- ===================================== D — "Add size" with no lot (Purito 30 ml)
  INSERT INTO product_variants (product_id, region, size, retail_price)
  VALUES (v_p4, 'AU', '30 ml', 1200) RETURNING id INTO v_v2;
  IF v_fixed THEN
    PERFORM pg_temp.ck('D1 [after] A new size with no lot is Out of stock, 0',
      (SELECT NOT in_stock AND stock_quantity = 0 FROM product_variants WHERE id = v_v2),
      (SELECT in_stock::text || ' / ' || COALESCE(stock_quantity::text, 'empty') FROM product_variants WHERE id = v_v2));
    PERFORM pg_temp.ck('D2 [after] The product row of a product with sizes (base option, no lot) is Out of stock, 0',
      (SELECT stock_status = 'out_of_stock' AND stock_quantity = 0 FROM products WHERE id = v_p4),
      (SELECT stock_status || ' / ' || COALESCE(stock_quantity::text, 'empty') FROM products WHERE id = v_p4));
    PERFORM pg_temp.ck('D3 [after] Lots check: no wrong product (apart from the one added while Off) and no wrong size',
      pg_temp.wrong_products(v_tag) = 1 AND pg_temp.wrong_sizes(v_tag) = 0,
      format('%s products, %s sizes', pg_temp.wrong_products(v_tag), pg_temp.wrong_sizes(v_tag)));
  ELSE
    PERFORM pg_temp.ck('D1 [before] The bug — a new size with no lot stays In stock, empty',
      (SELECT in_stock AND stock_quantity IS NULL FROM product_variants WHERE id = v_v2),
      (SELECT in_stock::text || ' / ' || COALESCE(stock_quantity::text, 'empty') FROM product_variants WHERE id = v_v2));
    PERFORM pg_temp.ck('D2 [before] The bug — the product row of a product with sizes stays In stock, empty',
      (SELECT stock_status = 'in_stock' AND stock_quantity IS NULL FROM products WHERE id = v_p4),
      (SELECT stock_status || ' / ' || COALESCE(stock_quantity::text, 'empty') FROM products WHERE id = v_p4));
    PERFORM pg_temp.ck('D3 [before] Lots check finds them: 4 wrong products (Off, New, Typed, Sizes) and 1 wrong size',
      pg_temp.wrong_products(v_tag) = 4 AND pg_temp.wrong_sizes(v_tag) = 1,
      format('%s products, %s sizes', pg_temp.wrong_products(v_tag), pg_temp.wrong_sizes(v_tag)));
  END IF;

  -- ===================================== E — the one-time sync in the migration
  -- Covers rows the triggers can't reach: the product added while Off and
  -- (live) products with sizes the Batch 39 sync skipped.
  v_n := inventory_sync_all();
  PERFORM pg_temp.ck('E1 inventory_sync_all() checks every product and size',
    v_n = (SELECT count(*) FROM products) + (SELECT count(*) FROM product_variants), v_n::text);
  PERFORM pg_temp.ck('E2 After inventory_sync_all(): the lots check finds nothing wrong',
    pg_temp.wrong_products(v_tag) = 0 AND pg_temp.wrong_sizes(v_tag) = 0,
    format('%s products, %s sizes', pg_temp.wrong_products(v_tag), pg_temp.wrong_sizes(v_tag)));
  PERFORM pg_temp.ck('E3 The product added while Off is now Out of stock, 0',
    (SELECT stock_status = 'out_of_stock' AND stock_quantity = 0 FROM products WHERE id = v_p0));

  -- ===================================== F — Mode Off again: a new product is left alone
  PERFORM set_config('inventory.test_mode', '', true);
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('E2E-F82-P5-' || v_tag, 'e2e-f82-p5-' || v_tag, 'E2E F82 Off2 ' || v_tag, 1000, 'in_stock', 5, true);
  INSERT INTO product_variants (product_id, region, size, retail_price, stock_quantity, in_stock)
  VALUES (v_p4, 'AU', '50 ml', 1500, 3, true);
  PERFORM pg_temp.ck('F1 Mode Off: a new product keeps its typed stock (5, In stock)',
    (SELECT stock_status = 'in_stock' AND stock_quantity = 5 FROM products WHERE name = 'E2E F82 Off2 ' || v_tag));
  PERFORM pg_temp.ck('F2 Mode Off: a new size keeps its typed stock (3, In stock)',
    (SELECT in_stock AND stock_quantity = 3 FROM product_variants WHERE product_id = v_p4 AND size = '50 ml'));

  SELECT count(*) INTO v_cnt FROM t_res;
  INSERT INTO t_res (name, ok, detail) VALUES ('Phase', true, v_phase || ' (' || v_cnt || ' checks)');
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
