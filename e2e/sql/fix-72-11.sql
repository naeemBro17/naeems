-- Fix 72.11 (units sold without stock must never come back as stock),
-- tested on the database (run by e2e/fix-72-11.spec.ts through the Supabase
-- command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (products
-- "E2E F7211 …", their lots and orders). Inventory mode is set Off inside
-- the transaction, and On only through inventory.test_mode (undone with
-- everything else).
--
-- Before Naeem has run migration-068 the spec puts the migration in front
-- of this file (same transaction, without its BEGIN / COMMIT).
--
-- Each case starts from a fresh product (or product option) with exactly
-- 1 unit in stock, "Keep selling" on, and runs once with Inventory mode
-- Off and once On:
--   C1 sell the 1 unit, sell 1 more anyway, remove that line in Edit order
--   C2 sell 3 with 1 in stock (2 short), reduce the line to 1
--   C3 sell 3 with 1 in stock, cancel the order
--   C4 sell 3 with 1 in stock, mark it returned
--   C5 sell 3 with 1 in stock, delete the order
--   C6 sell 1 with 1 in stock, raise the line to 3 in Edit order
--   C7 normal sale with enough stock: remove / reduce give back exactly
--   C8 website checkout ("Keep selling") 3 with 1 in stock, reduced, returned
--   C9 (mode On) sold anyway by adding the line in Edit order, then removed
--   C10 a product sold in packs of 10 ml: 3 with 1 in stock, reduced, removed
-- and C11: sold short while Inventory mode was Off, then reduced / removed /
-- cancelled after it was switched On (units go back to the opening lot).
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
GRANT ALL ON t_res TO authenticated, anon;
GRANT ALL ON SEQUENCE t_res_n_seq TO authenticated, anon;
CREATE TEMP TABLE t_ctx (k text PRIMARY KEY, v text) ON COMMIT DROP;

DO $test$
DECLARE
  v_admin  uuid;
  c_admin  text;
  v_tag    text := to_char(clock_timestamp(), 'HH24MISSMS');
  v_lot    uuid;
  v_fill   uuid;
  v_li     uuid;
  v_on     boolean;
  v_opt    boolean;
  v_kind   text;
  v_p      uuid;
  v_v      uuid;
  v_o      uuid;
  v_fl     uuid;
  v_tl     uuid;
  v_err    text;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test admin account was not found';
  END IF;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;
  -- The shop's stock number of a product / option.
  EXECUTE $f$CREATE FUNCTION pg_temp.stk(p uuid, v uuid) RETURNS integer LANGUAGE sql AS $b$
    SELECT CASE WHEN v IS NULL THEN (SELECT stock_quantity FROM products WHERE id = p)
                ELSE (SELECT stock_quantity FROM product_variants WHERE id = v) END $b$$f$;
  -- Units in lots (Inventory mode On).
  EXECUTE $f$CREATE FUNCTION pg_temp.lots(p uuid, v uuid) RETURNS integer LANGUAGE sql AS $b$
    SELECT COALESCE(sum(qty_remaining), 0)::integer FROM lot_items
    WHERE product_id = p AND variant_id IS NOT DISTINCT FROM v $b$$f$;
  -- Units still recorded as sold without stock for a product / option
  -- (On: open shortfalls; Off: order_item_unstocked), on orders that hold stock.
  EXECUTE $f$CREATE FUNCTION pg_temp.short(p uuid, v uuid) RETURNS integer LANGUAGE sql AS $b$
    SELECT (COALESCE((SELECT sum(s.units) FROM stock_shortfalls s
                      WHERE s.product_id = p AND s.variant_id IS NOT DISTINCT FROM v AND s.status = 'open'), 0)
          + COALESCE((SELECT sum(u.qty) FROM order_item_unstocked u JOIN order_items oi ON oi.id = u.order_item_id
                      JOIN orders o ON o.id = oi.order_id
                      WHERE oi.product_id = p AND oi.variant_id IS NOT DISTINCT FROM v
                        AND NOT o.stock_released AND o.status <> 'cancelled'), 0))::integer $b$$f$;
  -- Packs the Shopping list asks to buy for a product / option.
  EXECUTE $f$CREATE FUNCTION pg_temp.listed(p uuid, v uuid) RETURNS integer LANGUAGE sql AS $b$
    SELECT COALESCE(sum(qty), 0)::integer FROM admin_shopping_list() l
    WHERE l.product_id = p AND l.variant_id IS NOT DISTINCT FROM v $b$$f$;
  -- One order (today, not delivered). p_short = "sell anyway".
  EXECUTE $f$CREATE FUNCTION pg_temp.mk(p_items jsonb, p_short boolean) RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_id uuid;
    BEGIN
      SELECT c.order_id INTO v_id
      FROM admin_create_order_v3('phone', p_items, 'E2E F7211', '01700000000', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road',
                                 'inside_dhaka', 70, 0, NULL, NULL, NULL, false, NULL, p_short, 0, NULL, NULL, 'cod', NULL, NULL) c;
      RETURN v_id;
    END $b$$f$;
  -- One website order (checkout, Cash on Delivery).
  EXECUTE $f$CREATE FUNCTION pg_temp.shop(p_items jsonb) RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_r record;
    BEGIN
      SELECT * INTO v_r FROM place_order_core(p_items, 'E2E F7211 Shop', '01700000000', 'Dhaka', 'Dhaka', 'Gulshan',
                                              'Test road', 'inside_dhaka', 'cod');
      RETURN v_r.order_id;
    END $b$$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.line(p uuid, v uuid, q integer) RETURNS jsonb LANGUAGE sql AS $b$
    SELECT jsonb_build_object('product_id', p, 'variant_id', v, 'quantity', q, 'sold_price', NULL,
                              'sold_unit', NULL, 'reason', NULL, 'reason_note', NULL) $b$$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.item(o uuid, p uuid) RETURNS uuid LANGUAGE sql AS $b$
    SELECT id FROM order_items WHERE order_id = o AND product_id = p LIMIT 1 $b$$f$;
  -- A fresh product (or product + one option) with exactly 1 pack in stock
  -- (p_pack units in one pack; 1 = sold by the piece).
  EXECUTE $f$CREATE FUNCTION pg_temp.target(p_opt boolean, p_on boolean, p_name text, p_pack integer DEFAULT 1) RETURNS uuid[] LANGUAGE plpgsql AS $b$
    DECLARE v_p uuid; v_v uuid; v_li uuid;
    BEGIN
      INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active, keep_selling, pack_size, stock_unit)
      VALUES ('E2E-F7211-' || p_name, 'e2e-f7211-' || lower(p_name), 'E2E F7211 ' || p_name, 1000, 'in_stock',
              CASE WHEN p_opt THEN 0 ELSE 1 END, true, true, CASE WHEN p_opt THEN 1 ELSE p_pack END,
              CASE WHEN p_pack > 1 AND NOT p_opt THEN 'ml' ELSE 'pcs' END)
      RETURNING id INTO v_p;
      INSERT INTO product_buying_prices (product_id, unit_cost_bdt) VALUES (v_p, 400) ON CONFLICT DO NOTHING;
      IF p_opt THEN
        INSERT INTO product_variants (product_id, region, size, retail_price, stock_quantity, in_stock, pack_size, stock_unit)
        VALUES (v_p, 'AU', '50 ml', 1000, 1, true, p_pack, CASE WHEN p_pack > 1 THEN 'ml' ELSE 'pcs' END) RETURNING id INTO v_v;
      END IF;
      IF p_on THEN
        INSERT INTO lot_items (lot_id, product_id, variant_id, sort_order, qty, unit_price_foreign, unit_price_bdt,
                               buy_value_bdt, landed_unit_cost_bdt, qty_remaining, expiry_date)
        VALUES ((SELECT v::uuid FROM t_ctx WHERE k = 'lot'), v_p, v_v, 1, p_pack, 400, 400, 400 * p_pack, 400, p_pack, current_date + 300)
        RETURNING id INTO v_li;
        INSERT INTO stock_movements (lot_item_id, movement_type, qty, reference, reason, created_by)
        VALUES (v_li, 'purchase', p_pack, 'E2E-F7211', NULL, NULL);
        PERFORM inventory_sync_unit(v_p, v_v);
      END IF;
      RETURN ARRAY[v_p, v_v];
    END $b$$f$;

  PERFORM set_config('inventory.mode_change', 'on', true);
  UPDATE app_settings SET value = 'false' WHERE key = 'inventory_mode';
  PERFORM set_config('inventory.mode_change', '', true);
  PERFORM set_config('inventory.test_mode', '', true);
  PERFORM set_config('request.jwt.claims', c_admin, true);

  -- ---------------------------------------------------------------- setup
  INSERT INTO lots (code, kind, source_type, lot_date, supplier, notes)
  VALUES ('E2E-F7211-' || v_tag, 'purchase', 'local', inventory_dhaka_today(), 'E2E F7211 supplier', 'e2e f7211 test')
  RETURNING id INTO v_lot;
  INSERT INTO t_ctx VALUES ('lot', v_lot::text);
  -- A filler product with plenty of stock, so an order keeps one line.
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('E2E-F7211-FILL-' || v_tag, 'e2e-f7211-fill-' || v_tag, 'E2E F7211 Filler ' || v_tag, 500, 'in_stock', 500, true)
  RETURNING id INTO v_fill;
  INSERT INTO lot_items (lot_id, product_id, sort_order, qty, unit_price_foreign, unit_price_bdt, buy_value_bdt,
                         landed_unit_cost_bdt, qty_remaining, expiry_date)
  VALUES (v_lot, v_fill, 1, 500, 100, 100, 50000, 100, 500, current_date + 300) RETURNING id INTO v_li;
  INSERT INTO stock_movements (lot_item_id, movement_type, qty, reference, reason, created_by)
  VALUES (v_li, 'purchase', 500, 'E2E-F7211', NULL, v_admin);

  FOREACH v_on IN ARRAY ARRAY[false, true] LOOP
    PERFORM set_config('inventory.test_mode', CASE WHEN v_on THEN 'on' ELSE '' END, true);
    IF v_on THEN
      PERFORM inventory_sync_unit(v_fill, NULL);
    END IF;
    FOREACH v_opt IN ARRAY ARRAY[false, true] LOOP
      v_kind := format('[mode %s, %s] ', CASE WHEN v_on THEN 'On' ELSE 'Off' END, CASE WHEN v_opt THEN 'option' ELSE 'product' END);

      -- ======== C1: stock 0, sell 1 anyway, remove it in Edit order
      SELECT t[1], t[2] INTO v_p, v_v FROM pg_temp.target(v_opt, v_on, 'C1' || v_tag || v_on::text || v_opt::text) t;
      PERFORM pg_temp.mk(jsonb_build_array(pg_temp.line(v_p, v_v, 1)), false);
      PERFORM pg_temp.ck(v_kind || 'C1 the last unit sold: stock 0', pg_temp.stk(v_p, v_v) = 0, pg_temp.stk(v_p, v_v)::text);
      BEGIN
        v_o := pg_temp.mk(jsonb_build_array(pg_temp.line(v_p, v_v, 1), pg_temp.line(v_fill, NULL, 1)), true);
        v_err := NULL;
      EXCEPTION WHEN others THEN v_err := SQLERRM; v_o := NULL;
      END;
      PERFORM pg_temp.ck(v_kind || 'C1 sell 1 more anyway: saved, stock stays 0, 1 short, on the Shopping list',
        v_o IS NOT NULL AND pg_temp.stk(v_p, v_v) = 0 AND pg_temp.short(v_p, v_v) = 1 AND pg_temp.listed(v_p, v_v) = 1,
        COALESCE(v_err, format('stock %s, short %s, list %s', pg_temp.stk(v_p, v_v), pg_temp.short(v_p, v_v), pg_temp.listed(v_p, v_v))));
      IF v_o IS NOT NULL THEN
        v_fl := pg_temp.item(v_o, v_fill);
        BEGIN
          PERFORM admin_edit_order(v_o, jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', v_fl, 'quantity', 1))));
          v_err := NULL;
        EXCEPTION WHEN others THEN v_err := SQLERRM;
        END;
        PERFORM pg_temp.ck(v_kind || 'C1 removed in Edit order: stock stays 0 (no phantom unit), shortfall and Shopping list entry gone',
          v_err IS NULL AND pg_temp.stk(v_p, v_v) = 0 AND pg_temp.short(v_p, v_v) = 0 AND pg_temp.listed(v_p, v_v) = 0
          AND (NOT v_on OR pg_temp.lots(v_p, v_v) = 0),
          COALESCE(v_err, format('stock %s, lots %s, short %s, list %s', pg_temp.stk(v_p, v_v), pg_temp.lots(v_p, v_v),
                                 pg_temp.short(v_p, v_v), pg_temp.listed(v_p, v_v))));
      END IF;

      -- ======== C2: 3 sold with 1 in stock (2 short), reduced to 1
      SELECT t[1], t[2] INTO v_p, v_v FROM pg_temp.target(v_opt, v_on, 'C2' || v_tag || v_on::text || v_opt::text) t;
      BEGIN
        v_o := pg_temp.mk(jsonb_build_array(pg_temp.line(v_p, v_v, 3)), true);
        v_err := NULL;
      EXCEPTION WHEN others THEN v_err := SQLERRM; v_o := NULL;
      END;
      PERFORM pg_temp.ck(v_kind || 'C2 sell 3 with 1 in stock: stock 0, 2 short',
        v_o IS NOT NULL AND pg_temp.stk(v_p, v_v) = 0 AND pg_temp.short(v_p, v_v) = 2,
        COALESCE(v_err, format('stock %s, short %s', pg_temp.stk(v_p, v_v), pg_temp.short(v_p, v_v))));
      IF v_o IS NOT NULL THEN
        v_tl := pg_temp.item(v_o, v_p);
        BEGIN
          PERFORM admin_edit_order(v_o, jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', v_tl, 'quantity', 1))));
          v_err := NULL;
        EXCEPTION WHEN others THEN v_err := SQLERRM;
        END;
        PERFORM pg_temp.ck(v_kind || 'C2 reduced 3 → 1: the 2 short units go first, stock stays 0, shortfall 0',
          v_err IS NULL AND pg_temp.stk(v_p, v_v) = 0 AND pg_temp.short(v_p, v_v) = 0 AND pg_temp.listed(v_p, v_v) = 0
          AND (NOT v_on OR (pg_temp.lots(v_p, v_v) = 0 AND inventory_item_held(v_tl) = 1)),
          COALESCE(v_err, format('stock %s, lots %s, short %s, list %s', pg_temp.stk(v_p, v_v), pg_temp.lots(v_p, v_v),
                                 pg_temp.short(v_p, v_v), pg_temp.listed(v_p, v_v))));
        -- and then removed: the 1 real unit comes back
        PERFORM admin_edit_order(v_o, jsonb_build_object('items', jsonb_build_array(pg_temp.line(v_fill, NULL, 1))));
        PERFORM pg_temp.ck(v_kind || 'C2 then removed: the 1 unit really taken comes back (stock 1)',
          pg_temp.stk(v_p, v_v) = 1 AND (NOT v_on OR pg_temp.lots(v_p, v_v) = 1),
          format('stock %s, lots %s', pg_temp.stk(v_p, v_v), pg_temp.lots(v_p, v_v)));
      END IF;

      -- ======== C3: partly short order cancelled
      SELECT t[1], t[2] INTO v_p, v_v FROM pg_temp.target(v_opt, v_on, 'C3' || v_tag || v_on::text || v_opt::text) t;
      BEGIN
        v_o := pg_temp.mk(jsonb_build_array(pg_temp.line(v_p, v_v, 3)), true);
        PERFORM admin_set_order_status(v_o, 'cancelled', NULL);
        v_err := NULL;
      EXCEPTION WHEN others THEN v_err := SQLERRM;
      END;
      PERFORM pg_temp.ck(v_kind || 'C3 cancel (3 sold, 1 in stock): stock back to 1, shortfall 0',
        v_err IS NULL AND pg_temp.stk(v_p, v_v) = 1 AND pg_temp.short(v_p, v_v) = 0 AND pg_temp.listed(v_p, v_v) = 0
        AND (NOT v_on OR pg_temp.lots(v_p, v_v) = 1),
        COALESCE(v_err, format('stock %s, lots %s, short %s', pg_temp.stk(v_p, v_v), pg_temp.lots(v_p, v_v), pg_temp.short(v_p, v_v))));

      -- ======== C4: partly short order returned
      SELECT t[1], t[2] INTO v_p, v_v FROM pg_temp.target(v_opt, v_on, 'C4' || v_tag || v_on::text || v_opt::text) t;
      BEGIN
        v_o := pg_temp.mk(jsonb_build_array(pg_temp.line(v_p, v_v, 3)), true);
        PERFORM admin_set_order_status(v_o, 'shipped', NULL);
        PERFORM admin_mark_order_returned(v_o, NULL, 0);
        v_err := NULL;
      EXCEPTION WHEN others THEN v_err := SQLERRM;
      END;
      PERFORM pg_temp.ck(v_kind || 'C4 return (3 sold, 1 in stock): stock back to 1, shortfall 0',
        v_err IS NULL AND pg_temp.stk(v_p, v_v) = 1 AND pg_temp.short(v_p, v_v) = 0 AND pg_temp.listed(v_p, v_v) = 0
        AND (NOT v_on OR pg_temp.lots(v_p, v_v) = 1),
        COALESCE(v_err, format('stock %s, lots %s, short %s', pg_temp.stk(v_p, v_v), pg_temp.lots(v_p, v_v), pg_temp.short(v_p, v_v))));

      -- ======== C5: partly short order deleted
      SELECT t[1], t[2] INTO v_p, v_v FROM pg_temp.target(v_opt, v_on, 'C5' || v_tag || v_on::text || v_opt::text) t;
      BEGIN
        v_o := pg_temp.mk(jsonb_build_array(pg_temp.line(v_p, v_v, 3)), true);
        PERFORM admin_delete_orders(ARRAY[v_o]);
        v_err := NULL;
      EXCEPTION WHEN others THEN v_err := SQLERRM;
      END;
      PERFORM pg_temp.ck(v_kind || 'C5 delete (3 sold, 1 in stock): stock back to 1, shortfall 0',
        v_err IS NULL AND pg_temp.stk(v_p, v_v) = 1 AND pg_temp.short(v_p, v_v) = 0 AND pg_temp.listed(v_p, v_v) = 0
        AND (NOT v_on OR pg_temp.lots(v_p, v_v) = 1),
        COALESCE(v_err, format('stock %s, lots %s, short %s', pg_temp.stk(v_p, v_v), pg_temp.lots(v_p, v_v), pg_temp.short(v_p, v_v))));

      -- ======== C6: quantity raised 1 → 3 with 1 in stock
      SELECT t[1], t[2] INTO v_p, v_v FROM pg_temp.target(v_opt, v_on, 'C6' || v_tag || v_on::text || v_opt::text) t;
      v_o := pg_temp.mk(jsonb_build_array(pg_temp.line(v_p, v_v, 1)), false);
      v_tl := pg_temp.item(v_o, v_p);
      BEGIN
        PERFORM admin_edit_order(v_o, jsonb_build_object('allow_short', true,
          'items', jsonb_build_array(jsonb_build_object('id', v_tl, 'quantity', 3))));
        v_err := NULL;
      EXCEPTION WHEN others THEN v_err := SQLERRM;
      END;
      PERFORM pg_temp.ck(v_kind || 'C6 raised 1 → 3: stock 0, the 2 missing become shortfall',
        v_err IS NULL AND pg_temp.stk(v_p, v_v) = 0 AND pg_temp.short(v_p, v_v) = 2 AND pg_temp.listed(v_p, v_v) = 2,
        COALESCE(v_err, format('stock %s, short %s, list %s', pg_temp.stk(v_p, v_v), pg_temp.short(v_p, v_v), pg_temp.listed(v_p, v_v))));
      PERFORM admin_edit_order(v_o, jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', v_tl, 'quantity', 1))));
      PERFORM pg_temp.ck(v_kind || 'C6 back down 3 → 1: stock 0, shortfall 0',
        pg_temp.stk(v_p, v_v) = 0 AND pg_temp.short(v_p, v_v) = 0,
        format('stock %s, short %s', pg_temp.stk(v_p, v_v), pg_temp.short(v_p, v_v)));

      -- ======== C7: a normal sale (enough stock) gives back exactly what it took
      SELECT t[1], t[2] INTO v_p, v_v FROM pg_temp.target(v_opt, v_on, 'C7' || v_tag || v_on::text || v_opt::text) t;
      v_o := pg_temp.mk(jsonb_build_array(pg_temp.line(v_p, v_v, 1), pg_temp.line(v_fill, NULL, 1)), false);
      PERFORM pg_temp.ck(v_kind || 'C7 normal sale: stock 1 → 0, nothing short',
        pg_temp.stk(v_p, v_v) = 0 AND pg_temp.short(v_p, v_v) = 0);
      v_fl := pg_temp.item(v_o, v_fill);
      PERFORM admin_edit_order(v_o, jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', v_fl, 'quantity', 1))));
      PERFORM pg_temp.ck(v_kind || 'C7 removed: the unit comes back (stock 1)',
        pg_temp.stk(v_p, v_v) = 1 AND (NOT v_on OR pg_temp.lots(v_p, v_v) = 1),
        format('stock %s, lots %s', pg_temp.stk(v_p, v_v), pg_temp.lots(v_p, v_v)));

      -- ======== C8: website checkout ("Keep selling") sells 3 with 1 in stock
      SELECT t[1], t[2] INTO v_p, v_v FROM pg_temp.target(v_opt, v_on, 'C8' || v_tag || v_on::text || v_opt::text) t;
      BEGIN
        v_o := pg_temp.shop(jsonb_build_array(jsonb_build_object('product_id', v_p, 'variant_id', v_v, 'quantity', 3),
                                              jsonb_build_object('product_id', v_fill, 'quantity', 1)));
        v_err := NULL;
      EXCEPTION WHEN others THEN v_err := SQLERRM; v_o := NULL;
      END;
      PERFORM pg_temp.ck(v_kind || 'C8 checkout 3 with 1 in stock: stock 0, 2 short',
        v_o IS NOT NULL AND pg_temp.stk(v_p, v_v) = 0 AND pg_temp.short(v_p, v_v) = 2,
        COALESCE(v_err, format('stock %s, short %s', pg_temp.stk(v_p, v_v), pg_temp.short(v_p, v_v))));
      IF v_o IS NOT NULL THEN
        v_tl := pg_temp.item(v_o, v_p);
        PERFORM admin_edit_order(v_o, jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', v_tl, 'quantity', 2),
          jsonb_build_object('id', pg_temp.item(v_o, v_fill), 'quantity', 1))));
        PERFORM pg_temp.ck(v_kind || 'C8 reduced 3 → 2: a short unit goes, stock stays 0, 1 short',
          pg_temp.stk(v_p, v_v) = 0 AND pg_temp.short(v_p, v_v) = 1,
          format('stock %s, short %s', pg_temp.stk(v_p, v_v), pg_temp.short(v_p, v_v)));
        PERFORM admin_set_order_status(v_o, 'shipped', NULL);
        PERFORM admin_mark_order_returned(v_o, NULL, 0);
        PERFORM pg_temp.ck(v_kind || 'C8 then returned: only the 1 unit really taken comes back (stock 1), shortfall 0',
          pg_temp.stk(v_p, v_v) = 1 AND pg_temp.short(v_p, v_v) = 0 AND (NOT v_on OR pg_temp.lots(v_p, v_v) = 1),
          format('stock %s, lots %s, short %s', pg_temp.stk(v_p, v_v), pg_temp.lots(v_p, v_v), pg_temp.short(v_p, v_v)));
      END IF;

      -- ======== C9: sold anyway by ADDING the line in Edit order, then removed
      -- (mode Off refuses a new line the stock does not cover, as before)
      IF v_on THEN
        SELECT t[1], t[2] INTO v_p, v_v FROM pg_temp.target(v_opt, v_on, 'C9' || v_tag || v_on::text || v_opt::text) t;
        PERFORM pg_temp.mk(jsonb_build_array(pg_temp.line(v_p, v_v, 1)), false);
        v_o := pg_temp.mk(jsonb_build_array(pg_temp.line(v_fill, NULL, 1)), false);
        v_fl := pg_temp.item(v_o, v_fill);
        PERFORM admin_edit_order(v_o, jsonb_build_object('allow_short', true, 'items',
          jsonb_build_array(jsonb_build_object('id', v_fl, 'quantity', 1), pg_temp.line(v_p, v_v, 1))));
        PERFORM pg_temp.ck(v_kind || 'C9 added in Edit order with 0 in stock: 1 short',
          pg_temp.stk(v_p, v_v) = 0 AND pg_temp.short(v_p, v_v) = 1);
        PERFORM admin_edit_order(v_o, jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', v_fl, 'quantity', 1))));
        PERFORM pg_temp.ck(v_kind || 'C9 then removed: stock stays 0, shortfall gone',
          pg_temp.stk(v_p, v_v) = 0 AND pg_temp.lots(v_p, v_v) = 0 AND pg_temp.short(v_p, v_v) = 0 AND pg_temp.listed(v_p, v_v) = 0,
          format('stock %s, lots %s, short %s', pg_temp.stk(v_p, v_v), pg_temp.lots(v_p, v_v), pg_temp.short(v_p, v_v)));
      END IF;

      -- ======== C10: a product sold in packs of 10 ml (1 pack in stock)
      SELECT t[1], t[2] INTO v_p, v_v FROM pg_temp.target(v_opt, v_on, 'C10' || v_tag || v_on::text || v_opt::text, 10) t;
      BEGIN
        v_o := pg_temp.mk(jsonb_build_array(pg_temp.line(v_p, v_v, 3), pg_temp.line(v_fill, NULL, 1)), true);
        v_err := NULL;
      EXCEPTION WHEN others THEN v_err := SQLERRM; v_o := NULL;
      END;
      PERFORM pg_temp.ck(v_kind || 'C10 packs: 3 sold with 1 in stock, stock 0',
        v_o IS NOT NULL AND pg_temp.stk(v_p, v_v) = 0, COALESCE(v_err, pg_temp.stk(v_p, v_v)::text));
      IF v_o IS NOT NULL THEN
        v_tl := pg_temp.item(v_o, v_p);
        PERFORM admin_edit_order(v_o, jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', v_tl, 'quantity', 1),
          jsonb_build_object('id', pg_temp.item(v_o, v_fill), 'quantity', 1))));
        PERFORM pg_temp.ck(v_kind || 'C10 packs: reduced 3 → 1, stock stays 0, shortfall 0',
          pg_temp.stk(v_p, v_v) = 0 AND pg_temp.short(v_p, v_v) = 0 AND (NOT v_on OR pg_temp.lots(v_p, v_v) = 0),
          format('stock %s, lots %s, short %s', pg_temp.stk(v_p, v_v), pg_temp.lots(v_p, v_v), pg_temp.short(v_p, v_v)));
        PERFORM admin_edit_order(v_o, jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', pg_temp.item(v_o, v_fill), 'quantity', 1))));
        PERFORM pg_temp.ck(v_kind || 'C10 packs: then removed, the 1 pack comes back',
          pg_temp.stk(v_p, v_v) = 1 AND (NOT v_on OR pg_temp.lots(v_p, v_v) = 10),
          format('stock %s, lots %s', pg_temp.stk(v_p, v_v), pg_temp.lots(v_p, v_v)));
      END IF;
    END LOOP;
  END LOOP;

  -- ======== C11: sold short while Inventory mode was Off, changed after it was switched On
  -- (the units "sold before Inventory mode" go back to the opening lot L-000)
  IF EXISTS (SELECT 1 FROM lots WHERE kind = 'opening') THEN
    FOREACH v_opt IN ARRAY ARRAY[false, true] LOOP
      v_kind := format('[Off → On, %s] ', CASE WHEN v_opt THEN 'option' ELSE 'product' END);
      PERFORM set_config('inventory.test_mode', '', true);
      -- a) raised 1 → 3 in Edit order while Off (2 short), reduced and removed while On
      SELECT t[1], t[2] INTO v_p, v_v FROM pg_temp.target(v_opt, false, 'C11A' || v_tag || v_opt::text) t;
      v_o := pg_temp.mk(jsonb_build_array(pg_temp.line(v_p, v_v, 1), pg_temp.line(v_fill, NULL, 1)), false);
      v_tl := pg_temp.item(v_o, v_p);
      v_fl := pg_temp.item(v_o, v_fill);
      PERFORM admin_edit_order(v_o, jsonb_build_object('allow_short', true, 'items',
        jsonb_build_array(jsonb_build_object('id', v_tl, 'quantity', 3), jsonb_build_object('id', v_fl, 'quantity', 1))));
      PERFORM pg_temp.ck(v_kind || 'C11a raised 1 → 3 while Off: stock 0, 2 short',
        pg_temp.stk(v_p, v_v) = 0 AND pg_temp.short(v_p, v_v) = 2,
        format('stock %s, short %s', pg_temp.stk(v_p, v_v), pg_temp.short(v_p, v_v)));
      PERFORM set_config('inventory.test_mode', 'on', true);
      PERFORM admin_edit_order(v_o, jsonb_build_object('items',
        jsonb_build_array(jsonb_build_object('id', v_tl, 'quantity', 1), jsonb_build_object('id', v_fl, 'quantity', 1))));
      PERFORM pg_temp.ck(v_kind || 'C11a reduced 3 → 1 after switching On: nothing goes to the lots, shortfall 0',
        pg_temp.lots(v_p, v_v) = 0 AND pg_temp.short(v_p, v_v) = 0,
        format('lots %s, short %s', pg_temp.lots(v_p, v_v), pg_temp.short(v_p, v_v)));
      PERFORM admin_edit_order(v_o, jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', v_fl, 'quantity', 1))));
      PERFORM pg_temp.ck(v_kind || 'C11a then removed: only the 1 unit really sold from stock goes back to the lots',
        pg_temp.lots(v_p, v_v) = 1, format('lots %s', pg_temp.lots(v_p, v_v)));

      -- b) checkout 3 with 1 in stock while Off, cancelled while On
      PERFORM set_config('inventory.test_mode', '', true);
      SELECT t[1], t[2] INTO v_p, v_v FROM pg_temp.target(v_opt, false, 'C11B' || v_tag || v_opt::text) t;
      v_o := pg_temp.shop(jsonb_build_array(jsonb_build_object('product_id', v_p, 'variant_id', v_v, 'quantity', 3)));
      PERFORM set_config('inventory.test_mode', 'on', true);
      PERFORM admin_set_order_status(v_o, 'cancelled', NULL);
      PERFORM pg_temp.ck(v_kind || 'C11b checkout while Off, cancelled while On: only 1 unit back to the lots',
        pg_temp.lots(v_p, v_v) = 1 AND pg_temp.short(v_p, v_v) = 0,
        format('lots %s, short %s', pg_temp.lots(v_p, v_v), pg_temp.short(v_p, v_v)));
    END LOOP;
  END IF;
  PERFORM set_config('inventory.test_mode', '', true);
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
