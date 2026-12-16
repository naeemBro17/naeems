-- Fix 96 (Lot view "Order" chips, Order page "From Lot" chips), tested on
-- the database (run by e2e/fix-96.spec.ts through the Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added ("F96 ..." products,
-- their lots and orders). Inventory mode is On for this transaction only
-- (inventory.test_mode). Fix 96 adds no database change: this checks the
-- facts the two screens read.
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
  c_admin  text;
  c_cust   text;
  v_tag    text := to_char(clock_timestamp(), 'HH24MISSMS');
  v_x      uuid;
  v_y      uuid;
  v_lot    uuid;
  v_lot2   uuid;
  v_o1     uuid;
  v_o2     uuid;
  v_o3     uuid;
  v_item3  uuid;
  v_n      integer;
  v_m      integer;
  v_txt    text;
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
  PERFORM set_config('inventory.test_mode', 'on', true);
  INSERT INTO app_settings (key, value) VALUES ('order_limit_per_item', '99')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('F96-X-' || v_tag, 'f96-x-' || v_tag, 'F96 Cleanser ' || v_tag, 900, 'out_of_stock', 0, true) RETURNING id INTO v_x;
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('F96-Y-' || v_tag, 'f96-y-' || v_tag, 'F96 Toner ' || v_tag, 700, 'out_of_stock', 0, true) RETURNING id INTO v_y;

  -- A lot: 3 cleansers, 2 toners.
  v_lot := inventory_save_lot(jsonb_build_object('source_type', 'wholesale', 'lot_date', inventory_dhaka_today(),
    'costs_pending', false, 'notes', 'F96 ' || v_tag,
    'items', jsonb_build_array(
      jsonb_build_object('product_id', v_x, 'qty', 3, 'unit_price_foreign', '400'),
      jsonb_build_object('product_id', v_y, 'qty', 2, 'unit_price_foreign', '300')),
    'costs', '[]'::jsonb));

  -- Order 1: 1 cleanser. Order 2: 1 cleanser + 1 toner. Order 3: 2 toners
  -- (1 in the lot, 1 sold without stock).
  SELECT order_id INTO v_o1 FROM admin_create_order_v2(
    p_source => 'phone', p_items => jsonb_build_array(jsonb_build_object('product_id', v_x, 'quantity', 1)),
    p_full_name => 'F96 Buyer One', p_phone => '01799996001', p_division => 'Dhaka', p_district => 'Dhaka',
    p_thana => 'Gulshan', p_address_line => 'F96 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => 70);
  SELECT order_id INTO v_o2 FROM admin_create_order_v2(
    p_source => 'phone', p_items => jsonb_build_array(jsonb_build_object('product_id', v_x, 'quantity', 1), jsonb_build_object('product_id', v_y, 'quantity', 1)),
    p_full_name => 'F96 Buyer Two', p_phone => '01799996002', p_division => 'Dhaka', p_district => 'Dhaka',
    p_thana => 'Gulshan', p_address_line => 'F96 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => 70);
  SELECT order_id INTO v_o3 FROM admin_create_order_v2(
    p_source => 'phone', p_items => jsonb_build_array(jsonb_build_object('product_id', v_y, 'quantity', 2)),
    p_full_name => 'F96 Buyer Three', p_phone => '01799996003', p_division => 'Dhaka', p_district => 'Dhaka',
    p_thana => 'Gulshan', p_address_line => 'F96 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => 70,
    p_allow_negative_stock => true);
  SELECT id INTO v_item3 FROM order_items WHERE order_id = v_o3;

  -- 1. Lot view: every unit an order took from the lot has a "Sold"
  --    movement on the same lot row, with that order's number (the chip).
  SELECT count(*) INTO v_n
    FROM order_item_lots oil JOIN lot_items li ON li.id = oil.lot_item_id
   WHERE li.lot_id = v_lot;
  SELECT count(*) INTO v_m
    FROM order_item_lots oil
    JOIN lot_items li ON li.id = oil.lot_item_id
    JOIN orders o ON o.id = oil.order_id
   WHERE li.lot_id = v_lot
     AND EXISTS (SELECT 1 FROM stock_movements m
                  WHERE m.lot_item_id = oil.lot_item_id AND m.movement_type = 'sale'
                    AND m.reference = o.order_number AND m.qty = -oil.units);
  PERFORM pg_temp.ck('1 every order_item_lots row of the lot has its "Sold" movement with the order number (4 rows)',
    v_n = 4 AND v_m = v_n, format('%s rows, %s matched', v_n, v_m));

  -- 2. The orders behind the chips are exactly the orders that took units.
  SELECT count(DISTINCT o.id) INTO v_n
    FROM stock_movements m JOIN lot_items li ON li.id = m.lot_item_id JOIN orders o ON o.order_number = m.reference
   WHERE li.lot_id = v_lot AND m.movement_type = 'sale';
  PERFORM pg_temp.ck('2 the lot''s "Sold" movements name all 3 orders',
    v_n = 3 AND v_n = (SELECT count(DISTINCT oil.order_id) FROM order_item_lots oil JOIN lot_items li ON li.id = oil.lot_item_id WHERE li.lot_id = v_lot),
    v_n::text);

  -- 3. Order 3 has 1 toner waiting as "Sold without stock" (Order page: lot chip + nothing else for that unit).
  PERFORM pg_temp.ck('3 order 3: 1 unit from the lot, 1 open "sold without stock"',
    (SELECT sum(units) FROM order_item_lots WHERE order_item_id = v_item3) = 1
    AND (SELECT count(*) FROM stock_shortfalls WHERE order_item_id = v_item3 AND status = 'open') = 1);

  -- 4. A second lot fills it: its "Sold" movement says "filled" and names order 3.
  v_lot2 := inventory_save_lot(jsonb_build_object('source_type', 'wholesale', 'lot_date', inventory_dhaka_today(),
    'costs_pending', false, 'notes', 'F96b ' || v_tag,
    'items', jsonb_build_array(jsonb_build_object('product_id', v_y, 'qty', 1, 'unit_price_foreign', '320')),
    'costs', '[]'::jsonb));
  SELECT m.reason INTO v_txt
    FROM stock_movements m JOIN lot_items li ON li.id = m.lot_item_id
   WHERE li.lot_id = v_lot2 AND m.movement_type = 'sale'
     AND m.reference = (SELECT order_number FROM orders WHERE id = v_o3);
  PERFORM pg_temp.ck('4 the "filled" sale on the second lot names order 3',
    v_txt LIKE 'Sold without stock%filled', COALESCE(v_txt, 'none'));

  -- 5. Order page read (staff, table rules on): order 3's line shows both lots, 1 unit each.
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*), string_agg(l.code || ' x' || (oil.units - oil.units_back), ', ' ORDER BY l.code) INTO v_n, v_txt
    FROM order_item_lots oil JOIN lot_items li ON li.id = oil.lot_item_id JOIN lots l ON l.id = li.lot_id
   WHERE oil.order_id = v_o3;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.ck('5 staff read order 3''s lots: 2 lots, 1 unit each',
    v_n = 2 AND (SELECT count(*) FROM stock_shortfalls WHERE order_item_id = v_item3 AND status = 'open') = 0, COALESCE(v_txt, 'none'));

  -- 6. A customer reads none of it (the chips are staff only).
  PERFORM set_config('request.jwt.claims', c_cust, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_n FROM order_item_lots WHERE order_id IN (v_o1, v_o2, v_o3);
  SELECT v_n + count(*) INTO v_n FROM stock_movements m JOIN lot_items li ON li.id = m.lot_item_id WHERE li.lot_id = v_lot;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.ck('6 a customer reads no lot rows and no movements', v_n = 0, v_n::text);
  PERFORM set_config('request.jwt.claims', c_admin, true);

  -- 7. Cancel order 1: its unit goes back (Order page then shows no chip for it).
  PERFORM admin_set_order_status(v_o1, 'cancelled', 'e2e');
  PERFORM pg_temp.ck('7 cancel gives the unit back (units - units_back = 0)',
    (SELECT sum(units - units_back) FROM order_item_lots WHERE order_id = v_o1) = 0);

  PERFORM set_config('inventory.test_mode', '', true);
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
