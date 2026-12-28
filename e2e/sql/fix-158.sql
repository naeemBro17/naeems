-- Fix 158 (units that go back into a lot now fill "sold without stock"
-- lines of other orders; the filler skips a line it cannot fill instead of
-- stopping), tested on the database (run by e2e/fix-158.spec.ts through
-- the Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (products "F158 …",
-- their orders and lots). Inventory mode is turned On only inside this
-- transaction (inventory.test_mode); the last part turns it Off, also only
-- inside this transaction, by its check answering No (the live setting
-- is never written). The spec puts migration-097 in front of this
-- file (same transaction, without its BEGIN / COMMIT).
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
  v_ids     uuid[] := '{}';
  v_p       uuid;
  v_p2      uuid;
  v_v1      uuid;
  v_v2      uuid;
  v_ctrl    uuid;
  v_lot     uuid;
  v_li      uuid;
  v_oa      uuid;
  v_ob      uuid;
  v_oc      uuid;
  v_octrl   uuid;
  v_ib      uuid;
  v_ic      uuid;
  v_ia1     uuid;
  v_ia2     uuid;
  v_ia3     uuid;
  v_pb0     text;
  v_pb1     text;
  v_pc0     text;
  v_pc1     text;
  v_int     integer;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test admin account was not found';
  END IF;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;
  -- A made-up product.
  EXECUTE $f$CREATE FUNCTION pg_temp.prod(p_key text, p_tag text) RETURNS uuid LANGUAGE sql AS $b$
    INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
    VALUES ('F158-' || p_key || '-' || p_tag, 'f158-' || lower(p_key) || '-' || p_tag, 'F158 ' || p_key || ' ' || p_tag,
            1000, 'out_of_stock', 0, true)
    RETURNING id $b$$f$;
  -- A lot of p_qty units at ৳p_cost each.
  EXECUTE $f$CREATE FUNCTION pg_temp.lot(p_items jsonb, p_note text) RETURNS uuid LANGUAGE sql AS $b$
    SELECT inventory_save_lot(jsonb_build_object('source_type', 'wholesale', 'lot_date', inventory_dhaka_today(),
      'costs_pending', false, 'notes', p_note, 'items', p_items, 'costs', '[]'::jsonb)) $b$$f$;
  -- An admin order (sold anyway when short: the short part waits).
  EXECUTE $f$CREATE FUNCTION pg_temp.ord(p_items jsonb, p_who text) RETURNS uuid LANGUAGE sql AS $b$
    SELECT order_id FROM admin_create_order_v2(
      p_source => 'phone', p_items => p_items,
      p_full_name => 'F158 ' || p_who, p_phone => '01799993158', p_division => 'Dhaka', p_district => 'Dhaka',
      p_thana => 'Gulshan', p_address_line => 'F158 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => 70,
      p_allow_negative_stock => true) $b$$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.line(p_product uuid, p_qty integer) RETURNS jsonb LANGUAGE sql AS $b$
    SELECT jsonb_build_object('product_id', p_product, 'quantity', p_qty, 'sold_price', 1000) $b$$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.item(p_order uuid) RETURNS uuid LANGUAGE sql AS $b$
    SELECT id FROM order_items WHERE order_id = p_order ORDER BY id LIMIT 1 $b$$f$;
  -- What the profit card reads for one order (profit and cost), as text.
  EXECUTE $f$CREATE FUNCTION pg_temp.profit(p_order uuid) RETURNS text LANGUAGE sql AS $b$
    SELECT format('profit %s cost %s', j ->> 'profit', j ->> 'cost') FROM order_profit(p_order) j $b$$f$;
  -- Open "sold without stock" units of one order line.
  EXECUTE $f$CREATE FUNCTION pg_temp.open_units(p_item uuid) RETURNS integer LANGUAGE sql AS $b$
    SELECT COALESCE(sum(units), 0)::integer FROM stock_shortfalls WHERE order_item_id = p_item AND status = 'open' $b$$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.lot_units(p_item uuid) RETURNS integer LANGUAGE sql AS $b$
    SELECT COALESCE(sum(units - units_back), 0)::integer FROM order_item_lots WHERE order_item_id = p_item $b$$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.left_in(p_lot uuid) RETURNS integer LANGUAGE sql AS $b$
    SELECT COALESCE(sum(qty_remaining), 0)::integer FROM lot_items WHERE lot_id = p_lot $b$$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.cost_of(p_item uuid) RETURNS text LANGUAGE sql AS $b$
    SELECT source || ' ' || round(unit_cost_bdt, 2) FROM order_item_costs WHERE order_item_id = p_item $b$$f$;

  PERFORM set_config('request.jwt.claims', c_admin, true);
  -- Inventory mode On for this transaction only.
  PERFORM set_config('inventory.test_mode', 'on', true);

  -- A control order of another product, never touched: its profit must not move.
  v_ctrl := pg_temp.prod('CTRL', v_tag);
  v_ids := v_ids || v_ctrl;
  PERFORM pg_temp.lot(jsonb_build_array(jsonb_build_object('product_id', v_ctrl, 'qty', 3, 'unit_price_foreign', '350')), 'F158 ctrl');
  v_octrl := pg_temp.ord(jsonb_build_array(pg_temp.line(v_ctrl, 1)), 'Control');
  v_pc0 := pg_temp.profit(v_octrl);

  -- ------------------------------------------------ 1. Cancel
  v_p := pg_temp.prod('CANCEL', v_tag);
  v_ids := v_ids || v_p;
  v_lot := pg_temp.lot(jsonb_build_array(jsonb_build_object('product_id', v_p, 'qty', 1, 'unit_price_foreign', '400')), 'F158 1');
  v_oa := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1)), 'A');
  v_ob := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1)), 'B');
  v_ib := pg_temp.item(v_ob);
  PERFORM pg_temp.ck('1 Setup: A took the only unit, B waits for 1',
    pg_temp.lot_units(pg_temp.item(v_oa)) = 1 AND pg_temp.open_units(v_ib) = 1 AND pg_temp.left_in(v_lot) = 0);
  v_pb0 := pg_temp.profit(v_ob);
  PERFORM admin_set_order_status(v_oa, 'cancelled', 'e2e');
  v_pb1 := pg_temp.profit(v_ob);
  PERFORM pg_temp.ck('1 Cancel A: B''s waiting line is filled from the lot (1 unit, nothing open)',
    pg_temp.open_units(v_ib) = 0 AND pg_temp.lot_units(v_ib) = 1
    AND (SELECT status FROM stock_shortfalls WHERE order_item_id = v_ib) = 'filled',
    format('open %s, from lots %s', pg_temp.open_units(v_ib), pg_temp.lot_units(v_ib)));
  PERFORM pg_temp.ck('1 Cancel A: B''s cost is stored from the lot (lots ৳400)',
    pg_temp.cost_of(v_ib) = 'lots 400.00', pg_temp.cost_of(v_ib));
  PERFORM pg_temp.ck('1 Cancel A: lot has 0 left, shop shows 0, A holds nothing',
    pg_temp.left_in(v_lot) = 0 AND (SELECT stock_quantity FROM products WHERE id = v_p) = 0
    AND pg_temp.lot_units(pg_temp.item(v_oa)) = 0,
    format('lot %s shop %s', pg_temp.left_in(v_lot), (SELECT stock_quantity FROM products WHERE id = v_p)));
  PERFORM pg_temp.ck('1 Cancel A: B''s profit is exactly the same before and after',
    v_pb0 = v_pb1, v_pb0 || ' → ' || v_pb1);
  PERFORM pg_temp.ck('1 Cancel A: B''s order log says it was filled',
    EXISTS (SELECT 1 FROM stock_movements m JOIN lot_items li ON li.id = m.lot_item_id
            WHERE li.lot_id = v_lot AND m.movement_type = 'sale' AND m.reason = 'Sold without stock — filled'
              AND m.reference = (SELECT order_number FROM orders WHERE id = v_ob)));

  -- ------------------------------------------------ 2. Delete an order
  v_p := pg_temp.prod('DELETE', v_tag);
  v_ids := v_ids || v_p;
  v_lot := pg_temp.lot(jsonb_build_array(jsonb_build_object('product_id', v_p, 'qty', 1, 'unit_price_foreign', '410')), 'F158 2');
  v_oa := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1)), 'A');
  v_ob := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1)), 'B');
  v_ib := pg_temp.item(v_ob);
  v_pb0 := pg_temp.profit(v_ob);
  PERFORM admin_delete_orders(ARRAY[v_oa]);
  PERFORM pg_temp.ck('2 Delete A: A is gone, B''s waiting line is filled, cost lots ৳410, lot 0 left',
    NOT EXISTS (SELECT 1 FROM orders WHERE id = v_oa)
    AND pg_temp.open_units(v_ib) = 0 AND pg_temp.lot_units(v_ib) = 1
    AND pg_temp.cost_of(v_ib) = 'lots 410.00' AND pg_temp.left_in(v_lot) = 0
    AND (SELECT stock_quantity FROM products WHERE id = v_p) = 0,
    format('open %s cost %s lot %s', pg_temp.open_units(v_ib), pg_temp.cost_of(v_ib), pg_temp.left_in(v_lot)));
  PERFORM pg_temp.ck('2 Delete A: B''s profit is exactly the same', v_pb0 = pg_temp.profit(v_ob),
    v_pb0 || ' → ' || pg_temp.profit(v_ob));

  -- ------------------------------------------------ 3. Return an order
  v_p := pg_temp.prod('RETURN', v_tag);
  v_ids := v_ids || v_p;
  v_lot := pg_temp.lot(jsonb_build_array(jsonb_build_object('product_id', v_p, 'qty', 1, 'unit_price_foreign', '420')), 'F158 3');
  v_oa := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1)), 'A');
  v_ob := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1)), 'B');
  v_ib := pg_temp.item(v_ob);
  v_pb0 := pg_temp.profit(v_ob);
  PERFORM admin_set_order_status(v_oa, 'shipped', 'e2e');
  PERFORM admin_mark_order_returned(v_oa, 'e2e');
  PERFORM pg_temp.ck('3 Return A: A is returned, B''s waiting line is filled, cost lots ৳420, lot 0 left',
    (SELECT status FROM orders WHERE id = v_oa) = 'returned'
    AND pg_temp.open_units(v_ib) = 0 AND pg_temp.lot_units(v_ib) = 1
    AND pg_temp.cost_of(v_ib) = 'lots 420.00' AND pg_temp.left_in(v_lot) = 0,
    format('open %s cost %s lot %s', pg_temp.open_units(v_ib), pg_temp.cost_of(v_ib), pg_temp.left_in(v_lot)));
  PERFORM pg_temp.ck('3 Return A: B''s profit is exactly the same', v_pb0 = pg_temp.profit(v_ob),
    v_pb0 || ' → ' || pg_temp.profit(v_ob));

  -- ------------------------------------------------ 4. Edit order: a line removed
  v_p := pg_temp.prod('EDIT', v_tag);
  v_p2 := pg_temp.prod('EDITKEEP', v_tag);
  v_ids := v_ids || v_p || v_p2;
  v_lot := pg_temp.lot(jsonb_build_array(jsonb_build_object('product_id', v_p, 'qty', 1, 'unit_price_foreign', '430'),
                                         jsonb_build_object('product_id', v_p2, 'qty', 5, 'unit_price_foreign', '100')), 'F158 4');
  v_oa := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1), pg_temp.line(v_p2, 1)), 'A');
  v_ob := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1)), 'B');
  v_ib := pg_temp.item(v_ob);
  v_pb0 := pg_temp.profit(v_ob);
  PERFORM admin_edit_order(v_oa, jsonb_build_object('items', jsonb_build_array(jsonb_build_object(
    'id', (SELECT id FROM order_items WHERE order_id = v_oa AND product_id = v_p2), 'quantity', 1))));
  PERFORM pg_temp.ck('4 Edit A (line removed): B''s waiting line is filled, cost lots ৳430',
    NOT EXISTS (SELECT 1 FROM order_items WHERE order_id = v_oa AND product_id = v_p)
    AND pg_temp.open_units(v_ib) = 0 AND pg_temp.lot_units(v_ib) = 1 AND pg_temp.cost_of(v_ib) = 'lots 430.00'
    AND (SELECT qty_remaining FROM lot_items WHERE lot_id = v_lot AND product_id = v_p) = 0,
    format('open %s cost %s', pg_temp.open_units(v_ib), pg_temp.cost_of(v_ib)));
  PERFORM pg_temp.ck('4 Edit A: the line A kept still holds its unit, lot has 4 of it left',
    (SELECT qty_remaining FROM lot_items WHERE lot_id = v_lot AND product_id = v_p2) = 4);
  PERFORM pg_temp.ck('4 Edit A: B''s profit is exactly the same', v_pb0 = pg_temp.profit(v_ob),
    v_pb0 || ' → ' || pg_temp.profit(v_ob));

  -- ------------------------------------------------ 5. Two waiting, one comes back: the OLDEST gets it
  v_p := pg_temp.prod('OLDEST', v_tag);
  v_ids := v_ids || v_p;
  v_lot := pg_temp.lot(jsonb_build_array(jsonb_build_object('product_id', v_p, 'qty', 1, 'unit_price_foreign', '440')), 'F158 5');
  v_oa := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1)), 'A');
  v_ob := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1)), 'B');
  v_oc := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1)), 'C');
  v_ib := pg_temp.item(v_ob);
  v_ic := pg_temp.item(v_oc);
  -- C waited longer than B (C's line is the older one).
  UPDATE stock_shortfalls SET created_at = now() - interval '2 hours' WHERE order_item_id = v_ic;
  UPDATE stock_shortfalls SET created_at = now() - interval '1 hour' WHERE order_item_id = v_ib;
  PERFORM admin_set_order_status(v_oa, 'cancelled', 'e2e');
  PERFORM pg_temp.ck('5 One unit back, two waiting: the oldest (C) is filled, B still waits',
    pg_temp.open_units(v_ic) = 0 AND pg_temp.lot_units(v_ic) = 1
    AND pg_temp.open_units(v_ib) = 1 AND pg_temp.lot_units(v_ib) = 0 AND pg_temp.left_in(v_lot) = 0,
    format('C open %s, B open %s', pg_temp.open_units(v_ic), pg_temp.open_units(v_ib)));

  -- ------------------------------------------------ 6. Waiting line of another product / option: nothing
  v_p := pg_temp.prod('OPT', v_tag);
  v_p2 := pg_temp.prod('OTHER', v_tag);
  v_ids := v_ids || v_p || v_p2;
  INSERT INTO product_variants (product_id, region, size, retail_price, stock_quantity, in_stock)
  VALUES (v_p, 'AU', '30 ml', 1000, 0, true) RETURNING id INTO v_v1;
  INSERT INTO product_variants (product_id, region, size, retail_price, stock_quantity, in_stock)
  VALUES (v_p, 'AU', '90 ml', 1500, 0, true) RETURNING id INTO v_v2;
  v_lot := pg_temp.lot(jsonb_build_array(jsonb_build_object('product_id', v_p, 'variant_id', v_v1, 'qty', 1, 'unit_price_foreign', '450')), 'F158 6');
  v_oa := pg_temp.ord(jsonb_build_array(jsonb_build_object('product_id', v_p, 'variant_id', v_v1, 'quantity', 1, 'sold_price', 1000)), 'A');
  v_ob := pg_temp.ord(jsonb_build_array(jsonb_build_object('product_id', v_p, 'variant_id', v_v2, 'quantity', 1, 'sold_price', 1500)), 'B');
  v_oc := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p2, 1)), 'C');
  v_ib := pg_temp.item(v_ob);
  v_ic := pg_temp.item(v_oc);
  PERFORM admin_set_order_status(v_oa, 'cancelled', 'e2e');
  PERFORM pg_temp.ck('6 Unit of 30 ml back: the 90 ml line and the other product''s line still wait, unit stays in the lot',
    pg_temp.open_units(v_ib) = 1 AND pg_temp.lot_units(v_ib) = 0
    AND pg_temp.open_units(v_ic) = 1 AND pg_temp.lot_units(v_ic) = 0
    AND pg_temp.left_in(v_lot) = 1 AND (SELECT stock_quantity FROM product_variants WHERE id = v_v1) = 1,
    format('90ml open %s, other open %s, lot %s', pg_temp.open_units(v_ib), pg_temp.open_units(v_ic), pg_temp.left_in(v_lot)));

  -- ------------------------------------------------ 7. The order giving back never gets its own units
  -- 7a. Cancel: an order with two lines of the same product, one stocked, one waiting.
  v_p := pg_temp.prod('OWN', v_tag);
  v_ids := v_ids || v_p;
  v_lot := pg_temp.lot(jsonb_build_array(jsonb_build_object('product_id', v_p, 'qty', 1, 'unit_price_foreign', '460')), 'F158 7');
  v_oa := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1), pg_temp.line(v_p, 1)), 'A');
  SELECT id INTO v_ia1 FROM order_items WHERE order_id = v_oa AND id IN (SELECT order_item_id FROM order_item_lots);
  SELECT id INTO v_ia2 FROM order_items WHERE order_id = v_oa AND id <> v_ia1;
  PERFORM pg_temp.ck('7a Setup: one order, two lines of the same product: one has the unit, one waits',
    v_ia1 IS NOT NULL AND v_ia2 IS NOT NULL AND pg_temp.open_units(v_ia2) = 1 AND pg_temp.left_in(v_lot) = 0,
    format('%s / %s', v_ia1, v_ia2));
  PERFORM admin_set_order_status(v_oa, 'cancelled', 'e2e');
  PERFORM pg_temp.ck('7a Cancel: the waiting line of the same order is cancelled, never filled; unit back in the lot',
    pg_temp.lot_units(v_ia2) = 0 AND NOT EXISTS (SELECT 1 FROM order_item_lots WHERE order_item_id = v_ia2)
    AND (SELECT status FROM stock_shortfalls WHERE order_item_id = v_ia2) = 'cancelled'
    AND pg_temp.left_in(v_lot) = 1 AND (SELECT stock_quantity FROM products WHERE id = v_p) = 1,
    format('lot %s, status %s', pg_temp.left_in(v_lot), (SELECT status FROM stock_shortfalls WHERE order_item_id = v_ia2)));
  -- 7b. Edit: the stocked line removed, the same order's waiting line stays waiting.
  v_p := pg_temp.prod('OWNEDIT', v_tag);
  v_ids := v_ids || v_p;
  v_lot := pg_temp.lot(jsonb_build_array(jsonb_build_object('product_id', v_p, 'qty', 1, 'unit_price_foreign', '470')), 'F158 7b');
  v_oa := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1), pg_temp.line(v_p, 1)), 'A');
  SELECT id INTO v_ia1 FROM order_items WHERE order_id = v_oa AND id IN (SELECT order_item_id FROM order_item_lots);
  SELECT id INTO v_ia2 FROM order_items WHERE order_id = v_oa AND id <> v_ia1;
  PERFORM admin_edit_order(v_oa, jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', v_ia2, 'quantity', 1))));
  PERFORM pg_temp.ck('7b Edit (stocked line removed): the same order''s waiting line is not filled from it',
    NOT EXISTS (SELECT 1 FROM order_items WHERE id = v_ia1)
    AND pg_temp.open_units(v_ia2) = 1 AND pg_temp.lot_units(v_ia2) = 0 AND pg_temp.left_in(v_lot) = 1,
    format('open %s lot %s', pg_temp.open_units(v_ia2), pg_temp.left_in(v_lot)));

  -- ------------------------------------------------ 8. Waiting for more than came back: partly filled
  v_p := pg_temp.prod('PART', v_tag);
  v_ids := v_ids || v_p;
  v_lot := pg_temp.lot(jsonb_build_array(jsonb_build_object('product_id', v_p, 'qty', 1, 'unit_price_foreign', '480')), 'F158 8');
  v_oa := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1)), 'A');
  v_ob := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 3)), 'B');
  v_ib := pg_temp.item(v_ob);
  PERFORM admin_set_order_status(v_oa, 'cancelled', 'e2e');
  PERFORM pg_temp.ck('8 B waits for 3, 1 comes back: 1 filled, 2 still wait (like a new lot of 1)',
    pg_temp.lot_units(v_ib) = 1 AND pg_temp.open_units(v_ib) = 2
    AND (SELECT count(*) FROM stock_shortfalls WHERE order_item_id = v_ib AND status = 'filled' AND units = 1) = 1
    AND (SELECT count(*) FROM stock_shortfalls WHERE order_item_id = v_ib AND status = 'open' AND units = 2) = 1
    AND pg_temp.left_in(v_lot) = 0,
    format('from lots %s open %s', pg_temp.lot_units(v_ib), pg_temp.open_units(v_ib)));
  PERFORM pg_temp.ck('8 B''s cost: 1 unit from the lot, the rest at the latest cost (lots ৳480)',
    pg_temp.cost_of(v_ib) = 'lots 480.00', pg_temp.cost_of(v_ib));

  -- ------------------------------------------------ 9. Filler: a line it cannot fill no longer stops the run
  v_p := pg_temp.prod('SKIPA', v_tag);
  v_p2 := pg_temp.prod('SKIPB', v_tag);
  v_ids := v_ids || v_p || v_p2;
  -- Earlier lots so the waiting lines have a known cost.
  PERFORM pg_temp.lot(jsonb_build_array(jsonb_build_object('product_id', v_p, 'qty', 1, 'unit_price_foreign', '300'),
                                        jsonb_build_object('product_id', v_p2, 'qty', 1, 'unit_price_foreign', '200')), 'F158 9 old');
  PERFORM pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1), pg_temp.line(v_p2, 1)), 'Empties');
  v_oa := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1)), 'W1');
  v_ob := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1)), 'W2');
  v_oc := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p2, 1)), 'W3');
  v_ia1 := pg_temp.item(v_oa);
  v_ia2 := pg_temp.item(v_ob);
  v_ia3 := pg_temp.item(v_oc);
  UPDATE stock_shortfalls SET created_at = now() - interval '3 hours' WHERE order_item_id = v_ia1;
  UPDATE stock_shortfalls SET created_at = now() - interval '2 hours' WHERE order_item_id = v_ia2;
  UPDATE stock_shortfalls SET created_at = now() - interval '1 hour' WHERE order_item_id = v_ia3;
  -- New lot: 1 of A, 1 of B. W1 gets A's unit, W2 (A) cannot be filled, W3 (B) must still be filled.
  v_lot := pg_temp.lot(jsonb_build_array(jsonb_build_object('product_id', v_p, 'qty', 1, 'unit_price_foreign', '300'),
                                         jsonb_build_object('product_id', v_p2, 'qty', 1, 'unit_price_foreign', '200')), 'F158 9 new');
  PERFORM pg_temp.ck('9 New lot: W1 filled, W2 (nothing left for it) waits, W3 of the other product is still filled',
    pg_temp.open_units(v_ia1) = 0 AND pg_temp.open_units(v_ia2) = 1 AND pg_temp.open_units(v_ia3) = 0
    AND pg_temp.lot_units(v_ia3) = 1 AND pg_temp.left_in(v_lot) = 0,
    format('W1 %s W2 %s W3 %s', pg_temp.open_units(v_ia1), pg_temp.open_units(v_ia2), pg_temp.open_units(v_ia3)));

  -- ------------------------------------------------ shop stock = whole packs in lots, control order unchanged
  SELECT count(*) INTO v_int FROM inventory_stock_check()
  WHERE product_id = ANY (v_ids) AND reason_code IN ('shop_differs', 'negative_lot', 'ledger');
  PERFORM pg_temp.ck('Health check: shop stock equals the lots for every test product', v_int = 0,
    (SELECT string_agg(label || ': ' || reason, '; ') FROM inventory_stock_check()
     WHERE product_id = ANY (v_ids) AND reason_code IN ('shop_differs', 'negative_lot', 'ledger')));
  v_pc1 := pg_temp.profit(v_octrl);
  PERFORM pg_temp.ck('Control order of another product: profit exactly the same', v_pc0 = v_pc1, v_pc0 || ' → ' || v_pc1);

  -- ------------------------------------------------ 10. Inventory mode Off: nothing is filled
  v_p := pg_temp.prod('OFF', v_tag);
  v_ids := v_ids || v_p;
  v_lot := pg_temp.lot(jsonb_build_array(jsonb_build_object('product_id', v_p, 'qty', 1, 'unit_price_foreign', '490')), 'F158 10');
  v_oa := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1)), 'A');
  v_ob := pg_temp.ord(jsonb_build_array(pg_temp.line(v_p, 1)), 'B');
  v_ib := pg_temp.item(v_ob);
  -- Off for the rest of this (rolled-back) transaction only. The live
  -- setting row is never touched (its guard forbids that, rightly): the
  -- "is Inventory mode On?" check itself answers No until the ROLLBACK.
  PERFORM set_config('inventory.test_mode', '', true);
  EXECUTE $f$CREATE OR REPLACE FUNCTION public.inventory_mode_on() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS 'SELECT false'$f$;
  PERFORM pg_temp.ck('10 Setup: Inventory mode is Off now (inside this test only)', NOT inventory_mode_on());
  PERFORM admin_set_order_status(v_oa, 'cancelled', 'e2e');
  PERFORM pg_temp.ck('10 Off: cancelling A fills nothing, B still waits',
    pg_temp.open_units(v_ib) = 1 AND pg_temp.lot_units(v_ib) = 0
    AND NOT EXISTS (SELECT 1 FROM order_item_lots WHERE order_item_id = v_ib),
    format('open %s from lots %s', pg_temp.open_units(v_ib), pg_temp.lot_units(v_ib)));
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
