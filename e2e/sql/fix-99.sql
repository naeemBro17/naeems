-- Fix 99 (Balance check counts paisa rounding as its own line), tested on
-- the database (run by e2e/fix-99.spec.ts through the Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (products, lots,
-- supplier and orders "E2E F99 …", made-up phone 0179999xxxx). Inventory
-- mode is on only for this transaction (inventory.test_mode); the live
-- setting is never changed. Since Fix 156 it tests the live functions
-- (migration-089 and the later migration-094 are both live; replaying 089
-- would put back an older money_position).
--
-- Two made-up lots whose unit cost has a sub-paisa part:
--   A: 3 units, buying value ৳3,000, other costs ৳1,000 → ৳1,333.333333 a unit
--      (profit books ৳1,333.33 for one unit: a −৳0.003333 crumb);
--   B: 4 units, buying value ৳4,000, other costs ৳0.02 → ৳1,000.005 a unit
--      (profit books ৳1,000.01 for one unit: a +৳0.005 crumb).
-- One unit of A and four single units of B are sold on delivered orders.
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
GRANT ALL ON t_res TO authenticated, anon;
GRANT ALL ON SEQUENCE t_res_n_seq TO authenticated, anon;

DO $test$
DECLARE
  v_admin  uuid;
  c_admin  text;
  v_tag    text := to_char(clock_timestamp(), 'HH24MISSMS');
  v_today  date := inventory_dhaka_today();
  v_sup    uuid;
  v_pa     uuid;
  v_pb     uuid;
  v_o      uuid;
  v_items  jsonb;
  v_p0     jsonb;
  v_p1     jsonb;
  v_d      numeric;
  v_r      numeric;
  v_i      integer;
  v_old0   numeric;
  v_old1   numeric;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test admin account was not found';
  END IF;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;

  PERFORM set_config('inventory.test_mode', 'on', true);
  PERFORM set_config('request.jwt.claims', c_admin, true);

  -- 0. Before the test.
  v_p0 := money_position();
  PERFORM pg_temp.ck('0 The Balance check returns "rounding"', v_p0 ? 'rounding', v_p0::text);
  PERFORM pg_temp.ck('0 Difference before the test is within ±৳0.005 (shown as ৳0.00)',
    abs((v_p0 ->> 'difference')::numeric) <= 0.005, v_p0 ->> 'difference');
  PERFORM pg_temp.ck('0 Shown totals are whole paisa',
    (v_p0 ->> 'stock_value')::numeric = round((v_p0 ->> 'stock_value')::numeric, 2)
    AND (v_p0 ->> 'goods_on_open_orders')::numeric = round((v_p0 ->> 'goods_on_open_orders')::numeric, 2)
    AND (v_p0 ->> 'have')::numeric = round((v_p0 ->> 'have')::numeric, 2)
    AND (v_p0 ->> 'net_worth')::numeric = round((v_p0 ->> 'net_worth')::numeric, 2),
    format('stock %s, goods %s, have %s, net worth %s', v_p0 ->> 'stock_value', v_p0 ->> 'goods_on_open_orders', v_p0 ->> 'have', v_p0 ->> 'net_worth'));

  -- 1. Two lots with sub-paisa unit costs.
  INSERT INTO suppliers (name, country) VALUES ('E2E F99 Supplier ' || v_tag, 'Bangladesh') RETURNING id INTO v_sup;
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('E2E-F99-A-' || v_tag, 'e2e-f99-a-' || v_tag, 'E2E F99 Thirds Cream ' || v_tag, 2000, 'in_stock', 0, true)
  RETURNING id INTO v_pa;
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('E2E-F99-B-' || v_tag, 'e2e-f99-b-' || v_tag, 'E2E F99 Half Paisa Serum ' || v_tag, 1500, 'in_stock', 0, true)
  RETURNING id INTO v_pb;
  PERFORM inventory_save_lot(jsonb_build_object('source_type', 'local', 'country', 'Bangladesh', 'lot_date', v_today::text,
    'costs_pending', false, 'notes', 'E2E F99 lot A', 'supplier_id', v_sup,
    'items', jsonb_build_array(jsonb_build_object('product_id', v_pa, 'qty', 3, 'unit_price_foreign', '1000', 'expiry_date', '2028-06-01')),
    'costs', jsonb_build_array(jsonb_build_object('cost_type', 'other', 'amount_bdt', '1000', 'cost_date', v_today::text, 'note', 'E2E F99'))));
  PERFORM inventory_save_lot(jsonb_build_object('source_type', 'local', 'country', 'Bangladesh', 'lot_date', v_today::text,
    'costs_pending', false, 'notes', 'E2E F99 lot B', 'supplier_id', v_sup,
    'items', jsonb_build_array(jsonb_build_object('product_id', v_pb, 'qty', 4, 'unit_price_foreign', '1000', 'expiry_date', '2028-06-01')),
    'costs', jsonb_build_array(jsonb_build_object('cost_type', 'other', 'amount_bdt', '0.02', 'cost_date', v_today::text, 'note', 'E2E F99'))));
  PERFORM pg_temp.ck('1 Lot A unit cost is ৳1,333.333333', (SELECT landed_unit_cost_bdt FROM lot_items WHERE product_id = v_pa) = 1333.333333,
    (SELECT landed_unit_cost_bdt FROM lot_items WHERE product_id = v_pa)::text);
  PERFORM pg_temp.ck('1 Lot B unit cost is ৳1,000.005', (SELECT landed_unit_cost_bdt FROM lot_items WHERE product_id = v_pb) = 1000.005,
    (SELECT landed_unit_cost_bdt FROM lot_items WHERE product_id = v_pb)::text);
  v_d := (money_position() ->> 'difference')::numeric;
  PERFORM pg_temp.ck('1 Difference after the lots is within ±৳0.005', abs(v_d) <= 0.005, v_d::text);

  -- 2. Sell one unit of A and four single units of B, each on its own delivered order.
  FOR v_i IN 0..4 LOOP
    v_items := jsonb_build_array(jsonb_build_object('product_id', CASE WHEN v_i = 0 THEN v_pa ELSE v_pb END, 'variant_id', NULL,
      'quantity', 1, 'sold_price', 2000, 'sold_unit', NULL, 'reason', NULL, 'reason_note', NULL));
    SELECT c.order_id INTO v_o
    FROM admin_create_order_v3('shop', v_items, 'E2E F99 ' || v_i, '0179999' || lpad(v_i::text, 4, '0'), 'Dhaka', 'Dhaka', 'Gulshan', 'Test road',
                               'hand_delivered', 0, 0, NULL, NULL, NULL, false, NULL, false, 0, NULL, NULL, 'cod', NULL, NULL) c;
    PERFORM admin_set_order_status(v_o, 'delivered');
    v_d := (money_position() ->> 'difference')::numeric;
    PERFORM pg_temp.ck(format('2 Difference after sale %s is within ±৳0.005', v_i + 1), abs(v_d) <= 0.005, v_d::text);
  END LOOP;
  PERFORM pg_temp.ck('2 The five units left the lots (A: 2 left, B: 0 left)',
    (SELECT qty_remaining FROM lot_items WHERE product_id = v_pa) = 2 AND (SELECT qty_remaining FROM lot_items WHERE product_id = v_pb) = 0,
    format('A %s, B %s', (SELECT qty_remaining FROM lot_items WHERE product_id = v_pa), (SELECT qty_remaining FROM lot_items WHERE product_id = v_pb)));
  PERFORM pg_temp.ck('2 Profit books each line rounded to the paisa (৳1,333.33 and 4 × ৳1,000.01)',
    (SELECT sum(cost) FROM inventory_item_costs((SELECT array_agg(id) FROM orders WHERE customer_name LIKE 'E2E F99 %'))) = 1333.33 + 4 * 1000.01,
    (SELECT sum(cost) FROM inventory_item_costs((SELECT array_agg(id) FROM orders WHERE customer_name LIKE 'E2E F99 %')))::text);

  -- 3. After: the crumbs sit in "rounding", the difference stays ৳0.00.
  v_p1 := money_position();
  v_r := (v_p1 ->> 'rounding')::numeric - (v_p0 ->> 'rounding')::numeric;
  -- Sold: 4 × +0.005 − 0.003333 = +0.016667; lot A: 3 × 1,333.333333 − 4,000 = −0.000001.
  PERFORM pg_temp.ck('3 "rounding" grew by the test''s crumbs (about +৳0.0167)', abs(v_r - 0.016666) <= 0.0002, v_r::text);
  PERFORM pg_temp.ck('3 "rounding" is not zero while crumbs exist', (v_p1 ->> 'rounding')::numeric <> 0, v_p1 ->> 'rounding');
  PERFORM pg_temp.ck('3 Difference at the end is within ±৳0.005 (shown as ৳0.00)',
    abs((v_p1 ->> 'difference')::numeric) <= 0.005, v_p1 ->> 'difference');
  PERFORM pg_temp.ck('3 Still green', (v_p1 ->> 'balanced')::boolean, v_p1 ->> 'balanced');
  -- The old rule (no rounding line) = difference + rounding. Both are
  -- rounded (to 2 and 4 decimals), so a move of ±৳0.01 can be rounding; the
  -- test's ৳0.0167 is larger than that plus ৳0.005.
  v_old0 := (v_p0 ->> 'difference')::numeric + (v_p0 ->> 'rounding')::numeric;
  v_old1 := (v_p1 ->> 'difference')::numeric + (v_p1 ->> 'rounding')::numeric;
  PERFORM pg_temp.ck('3 With the old rule the difference would have moved past ±৳0.005',
    abs(v_old1 - v_old0) > 0.005, format('old rule %s → %s', v_old0, v_old1));
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
