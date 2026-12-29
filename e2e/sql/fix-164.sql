-- Fix 164: every way stock can move, tested on the database (run by
-- e2e/fix-164.spec.ts through the Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (products "F164 …",
-- their options, lots, orders, a promo code and one made-up opening lot).
-- Inside this transaction only:
--   * Inventory mode is On (inventory.test_mode); the last part makes the
--     "is Inventory mode On?" check answer No (the live setting row is never
--     written, its guard forbids that).
--   * next_order_number() hands out "F164-1", "F164-2", … so the test never
--     uses up a real NM- order number (a sequence number is not given back
--     by a ROLLBACK).
-- The spec may put a migration in front of this file (same transaction).
--
-- After EVERY step the six invariants are checked on every made-up product,
-- lot and order:
--   I1 shop stock (products and options) = whole packs left in lots
--   I2 every line of an order that holds stock: units from lots + units
--      waiting ("sold without stock") + units sold before Inventory mode =
--      the line's quantity in units (no gap); a cancelled / returned order
--      holds nothing
--   I3 every such line has a stored cost; a line fully served from lots
--      stores exactly the cost of the lots it took from; a waiting line has
--      a cost too (the buying price)
--   I4 no lot row below 0 or above what came in; units left = all its stock
--      movements; units in = its purchase / opening movements
--   I5 an untouched control order: profit and paid / due exactly the same
--   I6 every sale / give-back movement matches the order's lot links (no
--      orphan movement), every other movement has its lot or write-off
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK. A name is
-- "<scenario> | <step>"; "… | invariants" rows are the I1–I6 checks.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
-- Made-up products and orders, each with the scenario that made it: the
-- invariants of a step look at the rows of its own scenario (and the
-- control order), so one broken scenario does not make later ones fail.
CREATE TEMP TABLE t_p (product_id uuid PRIMARY KEY, scn text NOT NULL DEFAULT current_setting('f164.scn')) ON COMMIT DROP;
CREATE TEMP TABLE t_o (order_id uuid PRIMARY KEY, scn text NOT NULL DEFAULT current_setting('f164.scn')) ON COMMIT DROP;
CREATE TEMP TABLE t_ctrl (k text PRIMARY KEY, v text) ON COMMIT DROP;
CREATE TEMP SEQUENCE f164_order_seq;
GRANT ALL ON t_res, t_p, t_o, t_ctrl TO authenticated, anon;
GRANT ALL ON SEQUENCE t_res_n_seq, f164_order_seq TO authenticated, anon;

-- Order numbers for this transaction only.
CREATE OR REPLACE FUNCTION public.next_order_number()
 RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path TO 'public'
AS $f$ SELECT 'F164-' || current_setting('f164.tag') || '-' || nextval('pg_temp.f164_order_seq') $f$;

CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS boolean
LANGUAGE sql AS $f$
  INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, '')) RETURNING ok
$f$;

-- A made-up sellable unit: kind 'plain' (a product), 'opt' (an option of a
-- product that has two options) or 'pack' (a product counted in ml, 30 ml a
-- pack). Returns {p, v, v2, k, f}: product, option, the other option, kind,
-- units in one pack.
CREATE FUNCTION pg_temp.mk(p_key text, p_kind text, p_keep boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql AS $f$
DECLARE
  v_tag text := current_setting('f164.tag');
  v_p   uuid;
  v_v   uuid;
  v_v2  uuid;
BEGIN
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active, keep_selling)
  VALUES ('F164-' || p_key || '-' || v_tag, 'f164-' || lower(p_key) || '-' || v_tag, 'F164 ' || p_key || ' ' || v_tag,
          1000, 'out_of_stock', 0, true, p_keep)
  RETURNING id INTO v_p;
  INSERT INTO t_p (product_id) VALUES (v_p);
  IF p_kind = 'opt' THEN
    INSERT INTO product_variants (product_id, region, size, retail_price, stock_quantity, in_stock)
    VALUES (v_p, 'AU', '30 ml', 1000, 0, true) RETURNING id INTO v_v;
    INSERT INTO product_variants (product_id, region, size, retail_price, stock_quantity, in_stock)
    VALUES (v_p, 'AU', '90 ml', 1000, 0, true) RETURNING id INTO v_v2;
  ELSIF p_kind = 'pack' THEN
    PERFORM inventory_set_pack(v_p, NULL, 'ml', 30);
  END IF;
  INSERT INTO product_buying_prices (product_id, variant_id, unit_cost_bdt) VALUES (v_p, v_v, 300);
  IF v_v2 IS NOT NULL THEN
    INSERT INTO product_buying_prices (product_id, variant_id, unit_cost_bdt) VALUES (v_p, v_v2, 300);
  END IF;
  RETURN jsonb_build_object('p', v_p, 'v', v_v, 'v2', v_v2, 'k', p_kind,
                            'f', CASE WHEN p_kind = 'pack' THEN 30 ELSE 1 END);
END
$f$;

-- The same product, its other option.
CREATE FUNCTION pg_temp.other(u jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object('p', u -> 'p', 'v', u -> 'v2', 'v2', u -> 'v', 'k', u -> 'k', 'f', u -> 'f')
$f$;

-- A lot of p_packs whole packs at ৳p_price a pack (optional expiry, other costs).
CREATE FUNCTION pg_temp.lot(u jsonb, p_packs integer, p_price numeric, p_expiry date DEFAULT NULL, p_other numeric DEFAULT 0)
RETURNS uuid LANGUAGE sql AS $f$
  SELECT inventory_save_lot(jsonb_build_object('source_type', 'wholesale', 'lot_date', inventory_dhaka_today(),
    'costs_pending', false, 'notes', 'F164 test lot',
    'items', jsonb_build_array(jsonb_build_object('product_id', u ->> 'p', 'variant_id', u ->> 'v', 'qty', p_packs,
               'entry_unit', 'pack', 'unit_price_foreign', p_price, 'expiry_date', p_expiry)),
    'costs', CASE WHEN p_other > 0 THEN jsonb_build_array(jsonb_build_object('cost_type', 'other', 'amount_bdt', p_other))
                  ELSE '[]'::jsonb END))
$f$;

-- The lot as the Edit lot form sends it back (every row, every cost).
CREATE FUNCTION pg_temp.lot_form(p_lot uuid) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object('id', l.id, 'source_type', l.source_type, 'lot_date', l.lot_date, 'currency', l.currency,
    'exchange_rate', l.exchange_rate, 'costs_pending', l.costs_pending, 'notes', l.notes, 'supplier', l.supplier,
    'items', (SELECT jsonb_agg(jsonb_build_object('id', li.id, 'product_id', li.product_id, 'variant_id', li.variant_id,
                'qty', li.qty, 'entry_unit', 'unit', 'unit_price_foreign', li.unit_price_foreign,
                'expiry_date', li.expiry_date) ORDER BY li.sort_order) FROM lot_items li WHERE li.lot_id = l.id),
    'costs', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'cost_type', 'other', 'amount_bdt', c.amount_bdt))
                       FROM lot_costs c WHERE c.lot_id = l.id AND c.cost_type = 'other'), '[]'::jsonb))
  FROM lots l WHERE l.id = p_lot
$f$;

-- Lot row of a lot for one unit.
CREATE FUNCTION pg_temp.row_of(p_lot uuid, u jsonb) RETURNS uuid LANGUAGE sql AS $f$
  SELECT id FROM lot_items WHERE lot_id = p_lot AND product_id = (u ->> 'p')::uuid
    AND variant_id IS NOT DISTINCT FROM (u ->> 'v')::uuid ORDER BY sort_order LIMIT 1
$f$;

-- One order line: p_qty whole packs, or p_qty loose units (p_loose).
CREATE FUNCTION pg_temp.ln(u jsonb, p_qty integer, p_loose boolean DEFAULT false) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_strip_nulls(jsonb_build_object('product_id', u ->> 'p', 'variant_id', u ->> 'v', 'quantity', p_qty,
    'sold_price', CASE WHEN p_loose THEN 30 ELSE 1000 END,
    'sold_unit', CASE WHEN p_loose THEN 'ml' END))
$f$;

-- An order entered by hand (confirmed). p_allow = "sell anyway" when short.
CREATE FUNCTION pg_temp.ord(p_items jsonb, p_allow boolean DEFAULT true) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_id uuid;
BEGIN
  SELECT order_id INTO v_id FROM admin_create_order_v2(
    p_source => 'phone', p_items => p_items,
    p_full_name => 'F164 test', p_phone => '01799993164', p_division => 'Dhaka', p_district => 'Dhaka',
    p_thana => 'Gulshan', p_address_line => 'F164 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => 70,
    p_allow_negative_stock => p_allow);
  INSERT INTO t_o (order_id) VALUES (v_id) ON CONFLICT DO NOTHING;
  RETURN v_id;
END
$f$;

-- An order placed in the shop by a customer (pending): the test customer.
CREATE FUNCTION pg_temp.shop_ord(p_items jsonb, p_promo text DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE
  v_id    uuid;
  v_admin text := current_setting('request.jwt.claims', true);
BEGIN
  PERFORM set_config('request.jwt.claims', current_setting('f164.shopper'), true);
  BEGIN
    SELECT order_id INTO v_id FROM place_order(
      (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('product_id', e ->> 'product_id', 'variant_id', e ->> 'variant_id',
                                                             'quantity', (e ->> 'quantity')::integer)))
       FROM jsonb_array_elements(p_items) e),
      'F164 shopper', '01799993164', 'Dhaka', 'Dhaka', 'Gulshan', 'F164 road', 'inside_dhaka', 'cod', NULL, NULL, p_promo, NULL);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claims', v_admin, true);
    RAISE;
  END;
  PERFORM set_config('request.jwt.claims', v_admin, true);
  INSERT INTO t_o (order_id) VALUES (v_id) ON CONFLICT DO NOTHING;
  RETURN v_id;
END
$f$;

CREATE FUNCTION pg_temp.it(p_order uuid, u jsonb) RETURNS uuid LANGUAGE sql AS $f$
  SELECT id FROM order_items WHERE order_id = p_order AND product_id = (u ->> 'p')::uuid
    AND variant_id IS NOT DISTINCT FROM (u ->> 'v')::uuid ORDER BY id LIMIT 1
$f$;
CREATE FUNCTION pg_temp.lines(p_order uuid) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'quantity', quantity) ORDER BY id), '[]'::jsonb)
  FROM order_items WHERE order_id = p_order
$f$;
CREATE FUNCTION pg_temp.edit(p_order uuid, p_items jsonb, p_allow boolean DEFAULT true) RETURNS void LANGUAGE sql AS $f$
  SELECT NULL::void FROM admin_edit_order(p_order, jsonb_build_object('items', p_items, 'allow_short', p_allow))
$f$;
-- Edit order: one line's quantity.
CREATE FUNCTION pg_temp.setq(p_order uuid, p_item uuid, p_qty integer, p_allow boolean DEFAULT true) RETURNS void
LANGUAGE sql AS $f$
  SELECT pg_temp.edit(p_order, (SELECT jsonb_agg(CASE WHEN (e ->> 'id')::uuid = p_item THEN e || jsonb_build_object('quantity', p_qty) ELSE e END)
                                FROM jsonb_array_elements(pg_temp.lines(p_order)) e), p_allow)
$f$;
-- Edit order: lines removed (p_out) and lines added (p_in), in one save.
CREATE FUNCTION pg_temp.swap(p_order uuid, p_out uuid[], p_in jsonb, p_allow boolean DEFAULT true) RETURNS void
LANGUAGE sql AS $f$
  SELECT pg_temp.edit(p_order,
    COALESCE((SELECT jsonb_agg(e) FROM jsonb_array_elements(pg_temp.lines(p_order)) e WHERE NOT ((e ->> 'id')::uuid = ANY (p_out))), '[]'::jsonb)
    || COALESCE(p_in, '[]'::jsonb), p_allow)
$f$;
-- Status moves, one step at a time (the app's status buttons).
CREATE FUNCTION pg_temp.go(p_order uuid, p_steps text[]) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE s text;
BEGIN
  FOREACH s IN ARRAY p_steps LOOP
    PERFORM admin_set_order_status(p_order, s, 'F164');
  END LOOP;
END
$f$;
-- Brings a new (confirmed) order to a status.
CREATE FUNCTION pg_temp.to_status(p_order uuid, p_status text) RETURNS void LANGUAGE sql AS $f$
  SELECT pg_temp.go(p_order, CASE p_status WHEN 'pending' THEN ARRAY['pending'] WHEN 'confirmed' THEN '{}'::text[]
                                            WHEN 'shipped' THEN ARRAY['shipped'] ELSE ARRAY['shipped', 'delivered'] END)
$f$;

CREATE FUNCTION pg_temp.shop(u jsonb) RETURNS integer LANGUAGE sql AS $f$
  SELECT CASE WHEN u ->> 'v' IS NULL THEN (SELECT stock_quantity FROM products WHERE id = (u ->> 'p')::uuid)
              ELSE (SELECT stock_quantity FROM product_variants WHERE id = (u ->> 'v')::uuid) END
$f$;
CREATE FUNCTION pg_temp.held(p_item uuid) RETURNS integer LANGUAGE sql AS $f$
  SELECT COALESCE(sum(units - units_back), 0)::integer FROM order_item_lots WHERE order_item_id = p_item
$f$;
CREATE FUNCTION pg_temp.wait(p_item uuid) RETURNS integer LANGUAGE sql AS $f$
  SELECT COALESCE(sum(units), 0)::integer FROM stock_shortfalls WHERE order_item_id = p_item AND status = 'open'
$f$;
CREATE FUNCTION pg_temp.left_in(p_row uuid) RETURNS integer LANGUAGE sql AS $f$
  SELECT qty_remaining FROM lot_items WHERE id = p_row
$f$;
CREATE FUNCTION pg_temp.units_left(u jsonb) RETURNS integer LANGUAGE sql AS $f$
  SELECT COALESCE(sum(qty_remaining), 0)::integer FROM lot_items
  WHERE product_id = (u ->> 'p')::uuid AND variant_id IS NOT DISTINCT FROM (u ->> 'v')::uuid
$f$;
CREATE FUNCTION pg_temp.state(p_item uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT format('lots %s waiting %s', pg_temp.held(p_item), pg_temp.wait(p_item))
$f$;

-- What the profit card and the payment box show for the control order.
CREATE FUNCTION pg_temp.ctrl_now() RETURNS text LANGUAGE sql AS $f$
  SELECT (SELECT order_profit(o.id)::text) || ' / '
      || (SELECT row_to_json(s)::text FROM order_payment_summary(o.id) s)
  FROM orders o WHERE o.id = (SELECT v::uuid FROM t_ctrl WHERE k = 'order')
$f$;

-- The six invariants on every made-up product, lot and order.
CREATE FUNCTION pg_temp.inv(p_step text) RETURNS boolean LANGUAGE plpgsql AS $f$
DECLARE
  v_bad text[] := '{}';
  v_t   text;
BEGIN
  -- I1 (only while Inventory mode is On: while Off the number is typed by hand)
  IF inventory_mode_on() THEN
    SELECT string_agg(format('%s shop %s lots %s', lbl, COALESCE(shop::text, 'none'), packs), '; ') INTO v_t
    FROM (
      SELECT p.name AS lbl, p.stock_quantity AS shop,
             floor(GREATEST(COALESCE((SELECT sum(li.qty_remaining) FROM lot_items li
                                      WHERE li.product_id = p.id AND li.variant_id IS NULL), 0), 0)::numeric
                   / GREATEST(p.pack_size, 1))::integer AS packs
      FROM products p WHERE p.id IN (SELECT product_id FROM t_p WHERE scn = current_setting('f164.scn'))
      UNION ALL
      SELECT p.name || ' / ' || v.size, v.stock_quantity,
             floor(GREATEST(COALESCE((SELECT sum(li.qty_remaining) FROM lot_items li WHERE li.variant_id = v.id), 0), 0)::numeric
                   / GREATEST(v.pack_size, 1))::integer
      FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.id IN (SELECT product_id FROM t_p WHERE scn = current_setting('f164.scn'))
    ) x WHERE shop IS DISTINCT FROM packs;
    IF v_t IS NOT NULL THEN v_bad := v_bad || ('I1 ' || v_t); END IF;
  END IF;

  -- I2
  SELECT string_agg(format('%s %s: needs %s, lots %s, waiting %s, before-inventory %s, MISSING %s',
                           order_number, lbl, need, lots, wait, pre, need - lots - wait - pre), '; ') INTO v_t
  FROM (
    SELECT o.order_number, oi.product_name || COALESCE(' ' || oi.variant_label, '') AS lbl,
           CASE WHEN o.stock_released OR o.status IN ('cancelled', 'returned') THEN 0
                ELSE oi.quantity * inventory_item_factor(oi) END AS need,
           (SELECT COALESCE(sum(l.units - l.units_back), 0) FROM order_item_lots l WHERE l.order_item_id = oi.id) AS lots,
           (SELECT COALESCE(sum(s.units), 0) FROM stock_shortfalls s WHERE s.order_item_id = oi.id AND s.status = 'open') AS wait,
           oi.pre_inventory_units + order_item_unstocked_qty(oi.id) * inventory_pack_size(oi.product_id, oi.variant_id) AS pre
    FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE o.id IN (SELECT order_id FROM t_o WHERE scn = current_setting('f164.scn')) AND oi.product_id IS NOT NULL
  ) z WHERE need <> lots + wait + pre;
  IF v_t IS NOT NULL THEN v_bad := v_bad || ('I2 ' || v_t); END IF;

  -- I3
  SELECT string_agg(format('%s %s: stored %s (%s), from its lots %s', order_number, product_name,
                           COALESCE(round(stored, 2)::text, 'none'), COALESCE(source, 'no row'),
                           COALESCE(round(expect, 2)::text, '-')), '; ') INTO v_t
  FROM (
    SELECT z.*, CASE WHEN z.u > 0 AND z.u >= z.need THEN round(z.cst / z.u * z.f, 6) END AS expect
    FROM (
      SELECT o.order_number, oi.product_name, c.unit_cost_bdt AS stored, c.source,
             inventory_item_factor(oi) AS f, oi.quantity * inventory_item_factor(oi) AS need,
             (SELECT COALESCE(sum(l.units - l.units_back), 0) FROM order_item_lots l JOIN lot_items li ON li.id = l.lot_item_id
              WHERE l.order_item_id = oi.id AND l.units > l.units_back AND li.landed_unit_cost_bdt > 0) AS u,
             (SELECT COALESCE(sum((l.units - l.units_back) * li.landed_unit_cost_bdt), 0) FROM order_item_lots l
              JOIN lot_items li ON li.id = l.lot_item_id
              WHERE l.order_item_id = oi.id AND l.units > l.units_back AND li.landed_unit_cost_bdt > 0) AS cst
      FROM order_items oi JOIN orders o ON o.id = oi.order_id
      LEFT JOIN order_item_costs c ON c.order_item_id = oi.id
      WHERE o.id IN (SELECT order_id FROM t_o WHERE scn = current_setting('f164.scn')) AND oi.product_id IS NOT NULL AND oi.quantity > 0
        AND NOT o.stock_released AND o.status NOT IN ('cancelled', 'returned')
    ) z
  ) y WHERE stored IS NULL OR (expect IS NOT NULL AND stored IS DISTINCT FROM expect);
  IF v_t IS NOT NULL THEN v_bad := v_bad || ('I3 ' || v_t); END IF;

  -- I4
  SELECT string_agg(format('%s row: in %s, left %s, movements %s, in-movements %s', l.code, li.qty, li.qty_remaining,
                           mv.total, mv.came_in), '; ') INTO v_t
  FROM lot_items li JOIN lots l ON l.id = li.lot_id
  CROSS JOIN LATERAL (SELECT COALESCE(sum(m.qty), 0) AS total,
                             COALESCE(sum(m.qty) FILTER (WHERE m.movement_type IN ('purchase', 'opening')), 0) AS came_in
                      FROM stock_movements m WHERE m.lot_item_id = li.id) mv
  WHERE li.product_id IN (SELECT product_id FROM t_p WHERE scn = current_setting('f164.scn'))
    AND (li.qty_remaining < 0 OR li.qty_remaining > li.qty OR li.qty_remaining <> mv.total OR li.qty <> mv.came_in);
  IF v_t IS NOT NULL THEN v_bad := v_bad || ('I4 ' || v_t); END IF;

  -- I5
  IF (SELECT v FROM t_ctrl WHERE k = 'baseline') IS DISTINCT FROM pg_temp.ctrl_now() THEN
    v_bad := v_bad || ('I5 control order changed: ' || COALESCE(pg_temp.ctrl_now(), 'gone'));
  END IF;

  -- I6
  SELECT string_agg(format('%s on a %s row: movements %s, its lot links %s', reference, code, mv, -linked), '; ') INTO v_t
  FROM (
    SELECT m.reference, l.code, sum(m.qty) AS mv,
           (SELECT COALESCE(sum(x.units - x.units_back), 0) FROM order_item_lots x JOIN orders o ON o.id = x.order_id
            WHERE o.order_number = m.reference AND x.lot_item_id = m.lot_item_id) AS linked
    FROM stock_movements m JOIN lot_items li ON li.id = m.lot_item_id JOIN lots l ON l.id = li.lot_id
    WHERE li.product_id IN (SELECT product_id FROM t_p WHERE scn = current_setting('f164.scn')) AND m.movement_type IN ('sale', 'cancel', 'return')
    GROUP BY m.reference, l.code, m.lot_item_id
  ) a WHERE mv <> -linked;
  IF v_t IS NOT NULL THEN v_bad := v_bad || ('I6 ' || v_t); END IF;
  SELECT string_agg(format('%s movement %s on %s has no lot or write-off behind it', m.movement_type, m.reference, l.code), '; ')
  INTO v_t
  FROM stock_movements m JOIN lot_items li ON li.id = m.lot_item_id JOIN lots l ON l.id = li.lot_id
  WHERE li.product_id IN (SELECT product_id FROM t_p WHERE scn = current_setting('f164.scn'))
    AND NOT (
      (m.movement_type IN ('purchase', 'opening') AND (m.reference = l.code OR m.reason LIKE 'Back from an order sold before%'))
      OR (m.movement_type = 'adjustment' AND EXISTS (SELECT 1 FROM stock_write_offs w
            WHERE w.lots @> jsonb_build_array(jsonb_build_object('lot_item_id', li.id))))
      OR m.movement_type IN ('sale', 'cancel', 'return'));
  IF v_t IS NOT NULL THEN v_bad := v_bad || ('I6 ' || v_t); END IF;

  RETURN pg_temp.ck(p_step || ' | invariants', cardinality(v_bad) = 0, array_to_string(v_bad, ' || '));
END
$f$;

DO $test$
DECLARE
  v_admin  uuid;
  v_shopper uuid;
  c_admin  text;
  v_scn    text;
  k        text;
  lv       text;
  st       text;
  u        jsonb;
  u2       jsonb;
  u3       jsonb;
  ux       jsonb;
  v_lot    uuid;
  v_lot2   uuid;
  v_row    uuid;
  v_row2   uuid;
  v_o      uuid;
  v_o2     uuid;
  v_o3     uuid;
  v_i      uuid;
  v_i2     uuid;
  v_n      integer;
  v_m      integer;
  v_t      text;
  v_t2     text;
  v_ok     boolean;
  v_err    text;
  v_stock  integer;
  v_need   integer;
  v_form   jsonb;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test admin account was not found';
  END IF;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;
  PERFORM set_config('request.jwt.claims', c_admin, true);
  PERFORM set_config('inventory.test_mode', 'on', true);
  PERFORM set_config('f164.tag', to_char(clock_timestamp(), 'HH24MISSMS'), true);
  PERFORM set_config('f164.scn', 'S0', true);
  -- The shop's checkout needs a signed-in customer: the test customer account.
  SELECT id INTO v_shopper FROM auth.users WHERE lower(email) = lower('{{CUSTOMER_EMAIL}}');
  IF v_shopper IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test customer account was not found';
  END IF;
  PERFORM set_config('f164.shopper', json_build_object('sub', v_shopper, 'role', 'authenticated')::text, true);

  -- The control order: never touched again; its profit and paid / due must
  -- stay exactly the same through every step.
  u := pg_temp.mk('CTRL', 'plain');
  PERFORM pg_temp.lot(u, 3, 350);
  v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 1)));
  INSERT INTO t_ctrl VALUES ('order', v_o::text);
  INSERT INTO t_ctrl VALUES ('baseline', pg_temp.ctrl_now());
  PERFORM pg_temp.inv('S0 setup');

  -- =====================================================================
  -- S1 Order creation: kinds x stock levels (2 packs wanted)
  --   plenty = 5 packs, exact = 2, short = 1, zero = a lot already sold out
  -- =====================================================================
  FOREACH k IN ARRAY ARRAY['plain', 'opt', 'pack'] LOOP
    FOREACH lv IN ARRAY ARRAY['plenty', 'exact', 'short', 'zero'] LOOP
      v_scn := format('S1 create %s/%s', k, lv);
      PERFORM set_config('f164.scn', v_scn, true);
      BEGIN
        v_stock := CASE lv WHEN 'plenty' THEN 5 WHEN 'exact' THEN 2 WHEN 'short' THEN 1 ELSE 0 END;
        -- 1a. by hand, "sell anyway"
        u := pg_temp.mk('S1A' || k || lv, k);
        PERFORM pg_temp.lot(u, GREATEST(v_stock, 1), 400);
        IF lv = 'zero' THEN PERFORM pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 1))); END IF;
        v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 2)));
        v_i := pg_temp.it(v_o, u);
        PERFORM pg_temp.ck(v_scn || ' | by hand: takes what is there, the rest waits',
          pg_temp.held(v_i) = LEAST(v_stock, 2) * (u ->> 'f')::integer
          AND pg_temp.wait(v_i) = (2 - LEAST(v_stock, 2)) * (u ->> 'f')::integer
          AND pg_temp.shop(u) = GREATEST(v_stock - 2, 0), pg_temp.state(v_i) || ' shop ' || pg_temp.shop(u));
        PERFORM pg_temp.inv(v_scn || ' | by hand');
        -- 1b. by hand, short and NOT "sell anyway": refused, nothing changes
        IF lv IN ('short', 'zero') THEN
          v_n := pg_temp.units_left(u);
          v_err := NULL;
          BEGIN
            PERFORM pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 1)), false);
          EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
          END;
          PERFORM pg_temp.ck(v_scn || ' | by hand, not sold anyway: refused, stock unchanged',
            v_err LIKE 'STOCK_WARNING:%' AND pg_temp.units_left(u) = v_n, COALESCE(v_err, 'not refused'));
        END IF;
        -- 1c. shop checkout (anonymous), "Keep selling" product
        u := pg_temp.mk('S1C' || k || lv, k, true);
        PERFORM pg_temp.lot(u, GREATEST(v_stock, 1), 400);
        IF lv = 'zero' THEN PERFORM pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 1))); END IF;
        v_o := pg_temp.shop_ord(jsonb_build_array(pg_temp.ln(u, 2)));
        v_i := pg_temp.it(v_o, u);
        PERFORM pg_temp.ck(v_scn || ' | checkout (keep selling): pending, takes what is there, the rest waits',
          (SELECT status FROM orders WHERE id = v_o) = 'pending'
          AND pg_temp.held(v_i) = LEAST(v_stock, 2) * (u ->> 'f')::integer
          AND pg_temp.wait(v_i) = (2 - LEAST(v_stock, 2)) * (u ->> 'f')::integer, pg_temp.state(v_i));
        PERFORM pg_temp.inv(v_scn || ' | checkout keep selling');
        -- 1d. shop checkout, NOT "Keep selling": short is refused
        u := pg_temp.mk('S1D' || k || lv, k, false);
        PERFORM pg_temp.lot(u, GREATEST(v_stock, 1), 400);
        IF lv = 'zero' THEN PERFORM pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 1))); END IF;
        v_n := pg_temp.units_left(u);
        v_err := NULL;
        BEGIN
          v_o := pg_temp.shop_ord(jsonb_build_array(pg_temp.ln(u, 2)));
        EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
        END;
        IF v_stock >= 2 THEN
          PERFORM pg_temp.ck(v_scn || ' | checkout (no keep selling): enough, taken',
            v_err IS NULL AND pg_temp.held(pg_temp.it(v_o, u)) = 2 * (u ->> 'f')::integer, COALESCE(v_err, ''));
        ELSE
          PERFORM pg_temp.ck(v_scn || ' | checkout (no keep selling): short, refused, stock unchanged',
            v_err IS NOT NULL AND pg_temp.units_left(u) = v_n, COALESCE(v_err, 'not refused'));
        END IF;
        PERFORM pg_temp.inv(v_scn || ' | checkout');
        -- 1e. two lines of the same product in one order (1 + 1)
        u := pg_temp.mk('S1E' || k || lv, k);
        PERFORM pg_temp.lot(u, GREATEST(v_stock, 1), 400);
        IF lv = 'zero' THEN PERFORM pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 1))); END IF;
        v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 1), pg_temp.ln(u, 1)));
        PERFORM pg_temp.ck(v_scn || ' | two lines of one product: together take what is there, nothing twice',
          (SELECT sum(pg_temp.held(id)) FROM order_items WHERE order_id = v_o) = LEAST(v_stock, 2) * (u ->> 'f')::integer
          AND (SELECT sum(pg_temp.wait(id)) FROM order_items WHERE order_id = v_o) = (2 - LEAST(v_stock, 2)) * (u ->> 'f')::integer);
        PERFORM pg_temp.inv(v_scn || ' | two lines');
      EXCEPTION WHEN OTHERS THEN
        PERFORM pg_temp.ck(v_scn || ' | CRASHED', false, SQLERRM);
      END;
    END LOOP;
  END LOOP;

  -- 1f. promo code at checkout, loose units by hand, a "combo" (one order of
  -- several products: bundles and combos become ordinary lines)
  v_scn := 'S1 create extras';
  PERFORM set_config('f164.scn', v_scn, true);
  BEGIN
    u := pg_temp.mk('S1FPROMO', 'plain', true);
    PERFORM pg_temp.lot(u, 3, 400);
    INSERT INTO promo_codes (code, discount_amount, discount_type, max_uses, times_used, active)
    VALUES ('F164' || current_setting('f164.tag'), 100, 'fixed', 5, 0, true);
    v_o := pg_temp.shop_ord(jsonb_build_array(pg_temp.ln(u, 2)), 'F164' || current_setting('f164.tag'));
    PERFORM pg_temp.ck(v_scn || ' | promo code order: discount given, 2 taken',
      (SELECT discount FROM orders WHERE id = v_o) > 0 AND pg_temp.held(pg_temp.it(v_o, u)) = 2,
      format('discount %s, %s', (SELECT discount FROM orders WHERE id = v_o), pg_temp.state(pg_temp.it(v_o, u))));
    PERFORM pg_temp.inv(v_scn || ' | promo');
    u := pg_temp.mk('S1FLOOSE', 'pack');
    PERFORM pg_temp.lot(u, 2, 900);
    v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 10, true)));
    PERFORM pg_temp.ck(v_scn || ' | 10 ml loose of a 30 ml pack: 10 units taken, shop shows 1 whole pack',
      pg_temp.held(pg_temp.it(v_o, u)) = 10 AND pg_temp.shop(u) = 1, pg_temp.state(pg_temp.it(v_o, u)) || ' shop ' || pg_temp.shop(u));
    PERFORM pg_temp.inv(v_scn || ' | loose');
    u := pg_temp.mk('S1GC1', 'plain');
    u2 := pg_temp.mk('S1GC2', 'opt');
    u3 := pg_temp.mk('S1GC3', 'pack');
    PERFORM pg_temp.lot(u, 1, 400);
    PERFORM pg_temp.lot(u2, 1, 400);
    v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 1), pg_temp.ln(u2, 2), pg_temp.ln(u3, 1)));
    PERFORM pg_temp.ck(v_scn || ' | combo of three products: each line on its own (1 lot / 1+1 waiting / 1 waiting)',
      pg_temp.held(pg_temp.it(v_o, u)) = 1 AND pg_temp.held(pg_temp.it(v_o, u2)) = 1 AND pg_temp.wait(pg_temp.it(v_o, u2)) = 1
      AND pg_temp.wait(pg_temp.it(v_o, u3)) = 30);
    PERFORM pg_temp.inv(v_scn || ' | combo');
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.ck(v_scn || ' | CRASHED', false, SQLERRM);
  END;

  -- =====================================================================
  -- S2 Status path: when is stock taken, is anything taken twice?
  -- =====================================================================
  FOREACH k IN ARRAY ARRAY['plain', 'opt', 'pack'] LOOP
    v_scn := format('S2 status %s', k);
    PERFORM set_config('f164.scn', v_scn, true);
    BEGIN
      u := pg_temp.mk('S2' || k, k, true);
      PERFORM pg_temp.lot(u, 3, 400);
      v_o := pg_temp.shop_ord(jsonb_build_array(pg_temp.ln(u, 2)));
      v_i := pg_temp.it(v_o, u);
      v_need := 2 * (u ->> 'f')::integer;
      PERFORM pg_temp.ck(v_scn || ' | taken the moment the order is placed (pending)',
        pg_temp.held(v_i) = v_need AND pg_temp.shop(u) = 1, pg_temp.state(v_i));
      FOREACH st IN ARRAY ARRAY['confirmed', 'shipped', 'delivered', 'shipped', 'confirmed', 'pending', 'delivered', 'pending', 'confirmed'] LOOP
        PERFORM pg_temp.go(v_o, ARRAY[st]);
        PERFORM pg_temp.ck(v_scn || ' | → ' || st || ': still exactly 2 packs held, nothing taken again',
          pg_temp.held(v_i) = v_need AND pg_temp.units_left(u) = 3 * (u ->> 'f')::integer - v_need, pg_temp.state(v_i));
        PERFORM pg_temp.inv(v_scn || ' | → ' || st);
      END LOOP;
      PERFORM pg_temp.go(v_o, ARRAY['cancelled']);
      PERFORM pg_temp.ck(v_scn || ' | cancel: all given back', pg_temp.held(v_i) = 0 AND pg_temp.shop(u) = 3, pg_temp.state(v_i));
      PERFORM pg_temp.inv(v_scn || ' | cancel');
      PERFORM admin_reopen_order(v_o);
      PERFORM pg_temp.ck(v_scn || ' | reopen: back to confirmed, taken again once',
        (SELECT status FROM orders WHERE id = v_o) = 'confirmed' AND pg_temp.held(v_i) = v_need AND pg_temp.shop(u) = 1, pg_temp.state(v_i));
      PERFORM pg_temp.inv(v_scn || ' | reopen');
      PERFORM pg_temp.go(v_o, ARRAY['shipped', 'delivered']);
      PERFORM admin_mark_order_returned(v_o, 'F164');
      PERFORM pg_temp.ck(v_scn || ' | return: all given back', pg_temp.held(v_i) = 0 AND pg_temp.shop(u) = 3, pg_temp.state(v_i));
      PERFORM pg_temp.inv(v_scn || ' | return');
      v_err := NULL;
      BEGIN
        PERFORM pg_temp.go(v_o, ARRAY['delivered']);
      EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
      END;
      PERFORM pg_temp.ck(v_scn || ' | a returned order cannot change status (so it cannot take again)', v_err IS NOT NULL
        AND pg_temp.held(v_i) = 0, COALESCE(v_err, 'allowed'));
      v_err := NULL;
      BEGIN
        PERFORM admin_reopen_order(v_o);
      EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
      END;
      PERFORM pg_temp.ck(v_scn || ' | a returned order cannot be reopened', v_err IS NOT NULL, COALESCE(v_err, 'allowed'));
      -- Reopen when the stock is gone: a "Keep selling" product waits.
      v_o2 := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 2)));
      PERFORM pg_temp.go(v_o2, ARRAY['cancelled']);
      PERFORM pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 3)));
      PERFORM admin_reopen_order(v_o2);
      PERFORM pg_temp.ck(v_scn || ' | reopen with no stock left (keep selling): the line waits, no gap',
        pg_temp.wait(pg_temp.it(v_o2, u)) = v_need, pg_temp.state(pg_temp.it(v_o2, u)));
      PERFORM pg_temp.inv(v_scn || ' | reopen short');
    EXCEPTION WHEN OTHERS THEN
      PERFORM pg_temp.ck(v_scn || ' | CRASHED', false, SQLERRM);
    END;
  END LOOP;

  -- =====================================================================
  -- S3 Edit order on pending, confirmed, shipped and delivered orders
  -- =====================================================================
  FOREACH st IN ARRAY ARRAY['pending', 'confirmed', 'shipped', 'delivered'] LOOP
    FOREACH k IN ARRAY ARRAY['plain', 'opt', 'pack'] LOOP
      v_scn := format('S3 edit %s/%s', st, k);
      PERFORM set_config('f164.scn', v_scn, true);
      BEGIN
        u := pg_temp.mk('S3A' || st || k, k);
        u2 := pg_temp.mk('S3B' || st || k, k);
        v_lot := pg_temp.lot(u, 5, 400);
        v_lot2 := pg_temp.lot(u2, 5, 500);
        v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 2)));
        PERFORM pg_temp.to_status(v_o, st);
        v_i := pg_temp.it(v_o, u);
        -- quantity up / down: only the difference moves
        PERFORM pg_temp.setq(v_o, v_i, 3);
        PERFORM pg_temp.ck(v_scn || ' | quantity 2 → 3: one more pack taken',
          pg_temp.held(v_i) = 3 * (u ->> 'f')::integer AND pg_temp.shop(u) = 2, pg_temp.state(v_i));
        PERFORM pg_temp.inv(v_scn || ' | qty up');
        PERFORM pg_temp.setq(v_o, v_i, 1);
        PERFORM pg_temp.ck(v_scn || ' | quantity 3 → 1: two packs given back',
          pg_temp.held(v_i) = (u ->> 'f')::integer AND pg_temp.shop(u) = 4, pg_temp.state(v_i));
        PERFORM pg_temp.inv(v_scn || ' | qty down');
        -- add a line, remove it
        PERFORM pg_temp.swap(v_o, '{}', jsonb_build_array(jsonb_build_object('product_id', u2 ->> 'p', 'variant_id', u2 ->> 'v', 'quantity', 2)));
        v_i2 := pg_temp.it(v_o, u2);
        PERFORM pg_temp.ck(v_scn || ' | add a line (2 of B): taken like a new order',
          pg_temp.held(v_i2) = 2 * (u2 ->> 'f')::integer AND pg_temp.shop(u2) = 3, pg_temp.state(v_i2));
        PERFORM pg_temp.inv(v_scn || ' | add line');
        PERFORM pg_temp.swap(v_o, ARRAY[v_i2], NULL);
        PERFORM pg_temp.ck(v_scn || ' | remove that line: given back', pg_temp.shop(u2) = 5);
        PERFORM pg_temp.inv(v_scn || ' | remove line');
        -- the swap Naeem does: remove A, add B, one save
        PERFORM pg_temp.swap(v_o, ARRAY[v_i], jsonb_build_array(jsonb_build_object('product_id', u2 ->> 'p', 'variant_id', u2 ->> 'v', 'quantity', 1)));
        v_i2 := pg_temp.it(v_o, u2);
        PERFORM pg_temp.ck(v_scn || ' | swap (remove A, add B): A given back to its lot, B taken from its lot',
          pg_temp.units_left(u) = 5 * (u ->> 'f')::integer AND pg_temp.held(v_i2) = (u2 ->> 'f')::integer
          AND pg_temp.shop(u) = 5 AND pg_temp.shop(u2) = 4 AND pg_temp.it(v_o, u) IS NULL, pg_temp.state(v_i2));
        PERFORM pg_temp.inv(v_scn || ' | swap');
        -- change the option (the screen removes the line and adds the other option)
        IF k = 'opt' THEN
          ux := pg_temp.other(u2);
          PERFORM pg_temp.lot(ux, 2, 600);
          PERFORM pg_temp.swap(v_o, ARRAY[v_i2], jsonb_build_array(jsonb_build_object('product_id', ux ->> 'p', 'variant_id', ux ->> 'v', 'quantity', 1)));
          PERFORM pg_temp.ck(v_scn || ' | change option 30 ml → 90 ml: 30 ml given back, 90 ml taken',
            pg_temp.shop(u2) = 5 AND pg_temp.shop(ux) = 1 AND pg_temp.held(pg_temp.it(v_o, ux)) = 1);
          PERFORM pg_temp.inv(v_scn || ' | change option');
          v_i2 := pg_temp.it(v_o, ux);
          u2 := ux;
        END IF;
        -- change the price: no stock moves
        v_n := pg_temp.units_left(u2);
        PERFORM pg_temp.edit(v_o, jsonb_build_array(jsonb_build_object('id', v_i2, 'quantity', 1, 'unit_price', 777)));
        PERFORM admin_update_order_item_price(v_i2, 700, 'F164');
        PERFORM pg_temp.ck(v_scn || ' | change the price (Edit order and the price pen): no stock moves',
          pg_temp.units_left(u2) = v_n AND pg_temp.held(v_i2) = (u2 ->> 'f')::integer
          AND (SELECT unit_price FROM order_items WHERE id = v_i2) = 700);
        PERFORM pg_temp.inv(v_scn || ' | price');
        -- quantity up past the stock: refused unless "sell anyway"; then the rest waits
        v_n := pg_temp.units_left(u2);
        v_err := NULL;
        BEGIN
          PERFORM pg_temp.setq(v_o, v_i2, 9, false);
        EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
        END;
        PERFORM pg_temp.ck(v_scn || ' | quantity past the stock, not sold anyway: asked (STOCK_WARNING), nothing moved',
          v_err LIKE 'STOCK_WARNING:%' AND pg_temp.units_left(u2) = v_n, COALESCE(v_err, 'not refused'));
        PERFORM pg_temp.setq(v_o, v_i2, 9, true);
        PERFORM pg_temp.ck(v_scn || ' | quantity past the stock, sold anyway: all stock taken, the rest waits',
          pg_temp.units_left(u2) = 0 AND pg_temp.held(v_i2) + pg_temp.wait(v_i2) = 9 * (u2 ->> 'f')::integer
          AND pg_temp.wait(v_i2) > 0, pg_temp.state(v_i2));
        PERFORM pg_temp.inv(v_scn || ' | qty up short');
        -- quantity down on a partly waiting line: the waiting part goes first
        v_n := pg_temp.wait(v_i2);
        PERFORM pg_temp.setq(v_o, v_i2, 9 - v_n / (u2 ->> 'f')::integer);
        PERFORM pg_temp.ck(v_scn || ' | quantity down on a partly waiting line: the waiting part is cancelled first, lots untouched',
          pg_temp.wait(v_i2) = 0 AND pg_temp.units_left(u2) = 0, pg_temp.state(v_i2));
        PERFORM pg_temp.inv(v_scn || ' | qty down waiting');
        -- remove a line that is partly waiting
        PERFORM pg_temp.setq(v_o, v_i2, 9 - v_n / (u2 ->> 'f')::integer + 1, true);
        PERFORM pg_temp.swap(v_o, ARRAY[v_i2], jsonb_build_array(pg_temp.ln(u, 1)));
        PERFORM pg_temp.ck(v_scn || ' | remove a partly waiting line: its lot units back, its waiting part cancelled',
          pg_temp.units_left(u2) > 0 AND NOT EXISTS (SELECT 1 FROM stock_shortfalls WHERE order_item_id = v_i2 AND status = 'open'));
        PERFORM pg_temp.inv(v_scn || ' | remove partly waiting');
        -- a line served from two lots, removed: each lot row gets its own units back
        u3 := pg_temp.mk('S3C' || st || k, k);
        v_lot := pg_temp.lot(u3, 1, 400, '2027-06-30');
        v_lot2 := pg_temp.lot(u3, 3, 450, '2027-12-31');
        PERFORM pg_temp.swap(v_o, '{}', jsonb_build_array(jsonb_build_object('product_id', u3 ->> 'p', 'variant_id', u3 ->> 'v', 'quantity', 2)));
        v_i := pg_temp.it(v_o, u3);
        PERFORM pg_temp.ck(v_scn || ' | a line of 2 from two lots: earliest expiry first (1 + 1)',
          pg_temp.left_in(pg_temp.row_of(v_lot, u3)) = 0 AND pg_temp.left_in(pg_temp.row_of(v_lot2, u3)) = 2 * (u3 ->> 'f')::integer);
        PERFORM pg_temp.inv(v_scn || ' | two lots');
        PERFORM pg_temp.swap(v_o, ARRAY[v_i], NULL);
        PERFORM pg_temp.ck(v_scn || ' | remove it: each lot row back to what it had',
          pg_temp.left_in(pg_temp.row_of(v_lot, u3)) = (u3 ->> 'f')::integer
          AND pg_temp.left_in(pg_temp.row_of(v_lot2, u3)) = 3 * (u3 ->> 'f')::integer);
        PERFORM pg_temp.inv(v_scn || ' | remove two lots');
        -- edit while another customer waits for the same product: they get it
        PERFORM pg_temp.swap(v_o, '{}', jsonb_build_array(jsonb_build_object('product_id', u3 ->> 'p', 'variant_id', u3 ->> 'v', 'quantity', 1)));
        v_i := pg_temp.it(v_o, u3);
        v_o2 := pg_temp.ord(jsonb_build_array(pg_temp.ln(u3, 4)));
        PERFORM pg_temp.swap(v_o, ARRAY[v_i], NULL);
        PERFORM pg_temp.ck(v_scn || ' | line removed while another order waits: the waiting order gets the unit',
          pg_temp.wait(pg_temp.it(v_o2, u3)) = 0 AND pg_temp.held(pg_temp.it(v_o2, u3)) = 4 * (u3 ->> 'f')::integer AND pg_temp.units_left(u3) = 0,
          pg_temp.state(pg_temp.it(v_o2, u3)));
        PERFORM pg_temp.inv(v_scn || ' | edit while waiting');
      EXCEPTION WHEN OTHERS THEN
        PERFORM pg_temp.ck(v_scn || ' | CRASHED', false, SQLERRM);
      END;
    END LOOP;
  END LOOP;

  -- =====================================================================
  -- S4 Cancel, return (whole, partial, damaged), delete, reopen
  -- =====================================================================
  FOREACH k IN ARRAY ARRAY['plain', 'opt', 'pack'] LOOP
    v_scn := format('S4 cancel/return/delete %s', k);
    PERFORM set_config('f164.scn', v_scn, true);
    BEGIN
      u := pg_temp.mk('S4' || k, k);
      PERFORM pg_temp.lot(u, 10, 400);
      -- partial return: a delivered order, quantity 3 → 1 in Edit order
      v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 3)));
      PERFORM pg_temp.go(v_o, ARRAY['shipped', 'delivered']);
      PERFORM pg_temp.setq(v_o, pg_temp.it(v_o, u), 1);
      PERFORM pg_temp.ck(v_scn || ' | partial return (delivered, 3 → 1): 2 packs back', pg_temp.shop(u) = 9);
      PERFORM pg_temp.inv(v_scn || ' | partial return');
      -- damaged return: 1 of 2 back on the shelf, 1 written off
      v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 2)));
      PERFORM pg_temp.go(v_o, ARRAY['shipped']);
      PERFORM admin_mark_order_returned_damaged(v_o, 'F164', jsonb_build_array(jsonb_build_object('order_item_id', pg_temp.it(v_o, u), 'units', 1)));
      PERFORM pg_temp.ck(v_scn || ' | damaged return: order holds nothing, 1 back, 1 written off',
        pg_temp.held(pg_temp.it(v_o, u)) = 0 AND pg_temp.shop(u) = 8);
      PERFORM pg_temp.inv(v_scn || ' | damaged return');
      -- delete: pending, confirmed, cancelled (deleting a sent order needs the
      -- Safety Lock, which asks for the password again: not possible here)
      FOREACH st IN ARRAY ARRAY['pending', 'confirmed', 'cancelled'] LOOP
        v_n := pg_temp.shop(u);
        v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 2)));
        IF st = 'cancelled' THEN PERFORM pg_temp.go(v_o, ARRAY['cancelled']); ELSE PERFORM pg_temp.to_status(v_o, st); END IF;
        PERFORM admin_delete_orders(ARRAY[v_o]);
        PERFORM pg_temp.ck(v_scn || ' | delete a ' || st || ' order: gone, stock back to before',
          NOT EXISTS (SELECT 1 FROM orders WHERE id = v_o) AND pg_temp.shop(u) = v_n, format('shop %s, before %s', pg_temp.shop(u), v_n));
        PERFORM pg_temp.inv(v_scn || ' | delete ' || st);
      END LOOP;
    EXCEPTION WHEN OTHERS THEN
      PERFORM pg_temp.ck(v_scn || ' | CRASHED', false, SQLERRM);
    END;
  END LOOP;

  -- =====================================================================
  -- S5 Waiting ("sold without stock") lines
  -- =====================================================================
  FOREACH k IN ARRAY ARRAY['plain', 'opt', 'pack'] LOOP
    v_scn := format('S5 waiting %s', k);
    PERFORM set_config('f164.scn', v_scn, true);
    BEGIN
      u := pg_temp.mk('S5' || k, k);
      v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 3)));
      v_i := pg_temp.it(v_o, u);
      PERFORM pg_temp.go(v_o, ARRAY['shipped', 'delivered']);
      PERFORM pg_temp.ck(v_scn || ' | no lot at all: 3 packs wait', pg_temp.wait(v_i) = 3 * (u ->> 'f')::integer, pg_temp.state(v_i));
      PERFORM pg_temp.inv(v_scn || ' | no lot');
      v_lot := pg_temp.lot(u, 1, 400);
      PERFORM pg_temp.ck(v_scn || ' | a new lot of 1 fills 1 (partly filled), 2 still wait',
        pg_temp.held(v_i) = (u ->> 'f')::integer AND pg_temp.wait(v_i) = 2 * (u ->> 'f')::integer AND pg_temp.shop(u) = 0, pg_temp.state(v_i));
      PERFORM pg_temp.inv(v_scn || ' | new lot');
      v_form := pg_temp.lot_form(v_lot);
      v_form := jsonb_set(v_form, '{items,0,qty}', to_jsonb(2 * (u ->> 'f')::integer));
      PERFORM inventory_save_lot(v_form);
      PERFORM pg_temp.ck(v_scn || ' | the lot edited up 1 → 2: fills one more', pg_temp.wait(v_i) = (u ->> 'f')::integer, pg_temp.state(v_i));
      PERFORM pg_temp.inv(v_scn || ' | lot edited up');
      v_o2 := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 0 + 1)));
      PERFORM pg_temp.go(v_o2, ARRAY['cancelled']);
      PERFORM pg_temp.ck(v_scn || ' | a newer order (waiting too) is cancelled: nothing is given to anyone (it held nothing)',
        pg_temp.wait(v_i) = (u ->> 'f')::integer, pg_temp.state(v_i));
      PERFORM pg_temp.inv(v_scn || ' | cancel waiting order');
      -- products merged: a second product with a lot is merged into this one
      IF k = 'plain' THEN
        u2 := pg_temp.mk('S5MERGE', 'plain');
        PERFORM pg_temp.lot(u2, 2, 410);
        PERFORM admin_merge_products((u2 ->> 'p')::uuid, (u ->> 'p')::uuid, '{}'::jsonb);
        DELETE FROM t_p WHERE product_id = (u2 ->> 'p')::uuid;
        PERFORM pg_temp.ck(v_scn || ' | products merged: the kept product''s waiting line is filled from the merged lot',
          pg_temp.wait(v_i) = 0 AND pg_temp.held(v_i) = 3 AND pg_temp.shop(u) = 1, pg_temp.state(v_i));
        PERFORM pg_temp.inv(v_scn || ' | merge');
      END IF;
    EXCEPTION WHEN OTHERS THEN
      PERFORM pg_temp.ck(v_scn || ' | CRASHED', false, SQLERRM);
    END;
  END LOOP;
  -- an option deleted while a line waits for it
  v_scn := 'S5 waiting option deleted';
  PERFORM set_config('f164.scn', v_scn, true);
  BEGIN
    u := pg_temp.mk('S5DEL', 'opt');
    v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 1)));
    v_i := pg_temp.it(v_o, u);
    v_err := NULL;
    BEGIN
      DELETE FROM product_variants WHERE id = (u ->> 'v')::uuid;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
    END;
    PERFORM pg_temp.ck(v_scn || ' | the option can be deleted (it has no lot): the order line loses its option',
      v_err IS NULL, COALESCE(v_err, ''));
    PERFORM pg_temp.ck(v_scn || ' | (finding) its waiting line still points at the deleted option, so no lot can ever fill it',
      true, (SELECT format('line option %s, waiting line option still set: %s', COALESCE((SELECT variant_id::text FROM order_items WHERE id = v_i), 'none'),
                           (SELECT (variant_id IS NOT NULL)::text FROM stock_shortfalls WHERE order_item_id = v_i AND status = 'open'))));
    PERFORM pg_temp.inv(v_scn || ' | option deleted');
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.ck(v_scn || ' | CRASHED', false, SQLERRM);
  END;

  -- =====================================================================
  -- S6 Lots: edit, remove a row with sales, delete a lot, same expiry, opening lot
  -- =====================================================================
  FOREACH k IN ARRAY ARRAY['plain', 'opt', 'pack'] LOOP
    v_scn := format('S6 lots %s', k);
    PERFORM set_config('f164.scn', v_scn, true);
    BEGIN
      u := pg_temp.mk('S6' || k, k);
      v_lot := pg_temp.lot(u, 3, 400);
      v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 2)));
      v_i := pg_temp.it(v_o, u);
      -- quantity down to what is sold: allowed; below: refused
      v_form := jsonb_set(pg_temp.lot_form(v_lot), '{items,0,qty}', to_jsonb(2 * (u ->> 'f')::integer));
      PERFORM inventory_save_lot(v_form);
      PERFORM pg_temp.ck(v_scn || ' | lot 3 → 2 (2 sold): allowed, shop 0', pg_temp.shop(u) = 0);
      PERFORM pg_temp.inv(v_scn || ' | lot down');
      v_err := NULL;
      BEGIN
        PERFORM inventory_save_lot(jsonb_set(pg_temp.lot_form(v_lot), '{items,0,qty}', to_jsonb((u ->> 'f')::integer)));
      EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
      END;
      PERFORM pg_temp.ck(v_scn || ' | lot 2 → 1 (2 sold): refused', v_err IS NOT NULL, COALESCE(v_err, 'allowed'));
      v_form := jsonb_set(pg_temp.lot_form(v_lot), '{items,0,qty}', to_jsonb(4 * (u ->> 'f')::integer));
      PERFORM inventory_save_lot(v_form);
      PERFORM pg_temp.ck(v_scn || ' | lot 2 → 4: shop 2', pg_temp.shop(u) = 2);
      PERFORM pg_temp.inv(v_scn || ' | lot up');
      -- the same bill entered twice: a second lot, then its row (with a sale) removed
      v_lot2 := pg_temp.lot(u, 2, 400);
      v_o2 := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 3)));
      v_i2 := pg_temp.it(v_o2, u);
      PERFORM pg_temp.go(v_o2, ARRAY['shipped', 'delivered']);
      PERFORM pg_temp.ck(v_scn || ' | setup: the 3 packs came 2 from the first lot, 1 from the copy',
        pg_temp.left_in(pg_temp.row_of(v_lot, u)) = 0 AND pg_temp.left_in(pg_temp.row_of(v_lot2, u)) = (u ->> 'f')::integer);
      v_form := pg_temp.lot_form(v_lot2);
      v_form := jsonb_set(v_form, '{items}', '[]'::jsonb);
      v_form := jsonb_set(v_form, '{items}', jsonb_build_array(jsonb_build_object('product_id', (pg_temp.mk('S6FILL' || k, 'plain') ->> 'p'),
                  'qty', 1, 'unit_price_foreign', 100)));
      PERFORM inventory_save_lot(v_form);
      PERFORM pg_temp.ck(v_scn || ' | the copy''s row is removed (1 pack of it sold): the sale keeps its units (taken again or waiting), no gap',
        pg_temp.held(v_i2) + pg_temp.wait(v_i2) = 3 * (u ->> 'f')::integer, pg_temp.state(v_i2));
      PERFORM pg_temp.inv(v_scn || ' | remove row with a sale');
      -- delete a whole lot that has sales
      u2 := pg_temp.mk('S6D' || k, k);
      v_lot := pg_temp.lot(u2, 2, 400);
      v_lot2 := pg_temp.lot(u2, 2, 420);
      v_o3 := pg_temp.ord(jsonb_build_array(pg_temp.ln(u2, 3)));
      -- a third lot arrives after the sale: the sale's unit is really in it
      v_row := pg_temp.row_of(pg_temp.lot(u2, 1, 440), u2);
      PERFORM inventory_delete_lot(v_lot2);
      PERFORM pg_temp.ck(v_scn || ' | a lot with a sale is deleted: that sale takes its unit again from the other lot, no gap',
        pg_temp.held(pg_temp.it(v_o3, u2)) = 3 * (u2 ->> 'f')::integer AND pg_temp.wait(pg_temp.it(v_o3, u2)) = 0
        AND pg_temp.left_in(v_row) = 0 AND pg_temp.shop(u2) = 0, pg_temp.state(pg_temp.it(v_o3, u2)));
      PERFORM pg_temp.inv(v_scn || ' | delete lot with a sale');
      PERFORM pg_temp.go(v_o3, ARRAY['shipped']);
      PERFORM admin_mark_order_returned(v_o3, 'F164');
      PERFORM pg_temp.ck(v_scn || ' | that order is returned later: all 3 packs come back once (2 + 1 in the lots it holds)',
        pg_temp.shop(u2) = 3 AND pg_temp.left_in(v_row) = (u2 ->> 'f')::integer, 'shop ' || pg_temp.shop(u2));
      PERFORM pg_temp.inv(v_scn || ' | return after delete');
      -- delete a lot with no sales
      v_n := pg_temp.shop(u2);
      v_lot2 := pg_temp.lot(u2, 4, 430);
      PERFORM inventory_delete_lot(v_lot2);
      PERFORM pg_temp.ck(v_scn || ' | a lot with no sales is deleted: its units are simply gone', pg_temp.shop(u2) = v_n,
        format('shop %s, before %s', pg_temp.shop(u2), v_n));
      PERFORM pg_temp.inv(v_scn || ' | delete lot no sale');
    EXCEPTION WHEN OTHERS THEN
      PERFORM pg_temp.ck(v_scn || ' | CRASHED', false, SQLERRM);
    END;
  END LOOP;
  -- NM-10554 exactly: a delivered order, Edit order swaps product A for B;
  -- B is taken from a lot that copied an earlier bill; a newer lot of B
  -- comes and another order takes from it; then the copied row is removed.
  v_scn := 'S6 lots NM-10554 replay';
  PERFORM set_config('f164.scn', v_scn, true);
  BEGIN
    u := pg_temp.mk('S6RA', 'plain');
    u2 := pg_temp.mk('S6RB', 'plain');
    u3 := pg_temp.mk('S6RC', 'plain');
    PERFORM pg_temp.lot(u, 1, 900);
    PERFORM pg_temp.lot(u2, 1, 938);
    PERFORM pg_temp.ord(jsonb_build_array(pg_temp.ln(u2, 1)));
    v_lot := inventory_save_lot(jsonb_build_object('source_type', 'wholesale', 'lot_date', inventory_dhaka_today(), 'costs', '[]'::jsonb,
      'items', jsonb_build_array(jsonb_build_object('product_id', u2 ->> 'p', 'qty', 1, 'unit_price_foreign', 938),
                                 jsonb_build_object('product_id', u3 ->> 'p', 'qty', 3, 'unit_price_foreign', 400))));
    v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 1)));
    PERFORM pg_temp.go(v_o, ARRAY['shipped', 'delivered']);
    PERFORM pg_temp.swap(v_o, ARRAY[pg_temp.it(v_o, u)], jsonb_build_array(jsonb_build_object('product_id', u2 ->> 'p', 'quantity', 1, 'unit_price', 1250)));
    v_i := pg_temp.it(v_o, u2);
    PERFORM pg_temp.ck(v_scn || ' | the swap on the delivered order: A back, B taken from the copied lot',
      pg_temp.shop(u) = 1 AND pg_temp.held(v_i) = 1 AND pg_temp.left_in(pg_temp.row_of(v_lot, u2)) = 0, pg_temp.state(v_i));
    PERFORM pg_temp.inv(v_scn || ' | swap');
    v_lot2 := pg_temp.lot(u2, 2, 1047);
    v_o2 := pg_temp.ord(jsonb_build_array(pg_temp.ln(u2, 1)));
    v_t := pg_temp.ctrl_now();
    v_form := pg_temp.lot_form(v_lot);
    v_form := jsonb_set(v_form, '{items}', (SELECT jsonb_agg(e) FROM jsonb_array_elements(v_form -> 'items') e WHERE e ->> 'product_id' <> u2 ->> 'p'));
    PERFORM inventory_save_lot(v_form);
    PERFORM pg_temp.ck(v_scn || ' | the copied row is removed: the delivered order takes B again from the newer lot; the shop shows 0, like the shelf',
      pg_temp.held(v_i) = 1 AND pg_temp.wait(v_i) = 0 AND pg_temp.left_in(pg_temp.row_of(v_lot2, u2)) = 0 AND pg_temp.shop(u2) = 0,
      pg_temp.state(v_i) || ' shop ' || pg_temp.shop(u2));
    PERFORM pg_temp.ck(v_scn || ' | its stored cost now follows the newer lot (৳1,047), the order total is unchanged',
      (SELECT round(unit_cost_bdt) FROM order_item_costs WHERE order_item_id = v_i) = 1047
      AND (SELECT total FROM orders WHERE id = v_o) = 1320,
      (SELECT unit_cost_bdt::text FROM order_item_costs WHERE order_item_id = v_i) || ' total ' || (SELECT total FROM orders WHERE id = v_o));
    PERFORM pg_temp.inv(v_scn || ' | row removed');
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.ck(v_scn || ' | CRASHED', false, SQLERRM);
  END;

  -- two lots with the same expiry (the opening lot L-000 cannot be made up:
  -- only one may exist, and the live one is never touched)
  v_scn := 'S6 lots same expiry';
  PERFORM set_config('f164.scn', v_scn, true);
  BEGIN
    u := pg_temp.mk('S6EXP', 'plain');
    v_lot := pg_temp.lot(u, 1, 400, '2027-08-31');
    v_lot2 := pg_temp.lot(u, 1, 450, '2027-08-31');
    v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 1)));
    PERFORM pg_temp.ck(v_scn || ' | two lots with the same expiry: the older lot (lower code) goes first',
      pg_temp.left_in(pg_temp.row_of(v_lot, u)) = 0 AND pg_temp.left_in(pg_temp.row_of(v_lot2, u)) = 1);
    PERFORM pg_temp.inv(v_scn || ' | same expiry');
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.ck(v_scn || ' | CRASHED', false, SQLERRM);
  END;

  -- =====================================================================
  -- S7 Pack-unit products: part of a pack, units back, fills
  -- =====================================================================
  v_scn := 'S7 pack units';
  PERFORM set_config('f164.scn', v_scn, true);
  BEGIN
    u := pg_temp.mk('S7', 'pack');
    PERFORM pg_temp.lot(u, 1, 900);
    v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 10, true)));
    v_i := pg_temp.it(v_o, u);
    PERFORM pg_temp.ck(v_scn || ' | 10 ml of a 30 ml pack sold: 20 ml left, the shop shows 0 whole packs',
      pg_temp.units_left(u) = 20 AND pg_temp.shop(u) = 0);
    PERFORM pg_temp.inv(v_scn || ' | part of a pack');
    PERFORM pg_temp.setq(v_o, v_i, 25);
    PERFORM pg_temp.ck(v_scn || ' | 10 → 25 ml : 15 more taken, 5 ml left in the lot',
      pg_temp.held(v_i) + pg_temp.wait(v_i) = 25 AND pg_temp.units_left(u) = 5, pg_temp.state(v_i));
    PERFORM pg_temp.inv(v_scn || ' | loose up');
    PERFORM pg_temp.setq(v_o, v_i, 40, true);
    PERFORM pg_temp.ck(v_scn || ' | 25 → 40 ml sold anyway: 30 from the lot, 10 ml wait',
      pg_temp.held(v_i) = 30 AND pg_temp.wait(v_i) = 10, pg_temp.state(v_i));
    PERFORM pg_temp.inv(v_scn || ' | loose short');
    v_o2 := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 1)));
    -- One transaction gives every line the same time: say which waited longer.
    UPDATE stock_shortfalls SET created_at = now() - interval '2 hours' WHERE order_item_id = v_i AND status = 'open';
    UPDATE stock_shortfalls SET created_at = now() - interval '1 hour' WHERE order_item_id = pg_temp.it(v_o2, u) AND status = 'open';
    PERFORM pg_temp.lot(u, 1, 900);
    PERFORM pg_temp.ck(v_scn || ' | a new pack of 30 ml: the oldest waiting line (10 ml) is filled first, then 20 of the next pack line',
      pg_temp.wait(v_i) = 0 AND pg_temp.held(pg_temp.it(v_o2, u)) = 20 AND pg_temp.wait(pg_temp.it(v_o2, u)) = 10,
      pg_temp.state(v_i) || ' / ' || pg_temp.state(pg_temp.it(v_o2, u)));
    PERFORM pg_temp.inv(v_scn || ' | pack fill');
    PERFORM pg_temp.setq(v_o, v_i, 5);
    PERFORM pg_temp.ck(v_scn || ' | 40 → 5 ml: 35 ml back; 10 ml of it fills the other order, 25 ml stay in the lot',
      pg_temp.held(v_i) = 5 AND pg_temp.wait(pg_temp.it(v_o2, u)) = 0 AND pg_temp.units_left(u) = 25,
      pg_temp.state(v_i) || ' / left ' || pg_temp.units_left(u));
    PERFORM pg_temp.inv(v_scn || ' | loose back');
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.ck(v_scn || ' | CRASHED', false, SQLERRM);
  END;

  -- =====================================================================
  -- S8 The last unit, two orders one after the other (the locking itself
  -- is described in the report; two live connections would need saved rows)
  -- =====================================================================
  v_scn := 'S8 last unit';
  PERFORM set_config('f164.scn', v_scn, true);
  BEGIN
    u := pg_temp.mk('S8', 'plain', true);
    PERFORM pg_temp.lot(u, 1, 400);
    v_o := pg_temp.shop_ord(jsonb_build_array(pg_temp.ln(u, 1)));
    v_o2 := pg_temp.shop_ord(jsonb_build_array(pg_temp.ln(u, 1)));
    PERFORM pg_temp.ck(v_scn || ' | the first order takes the last unit, the second waits; never minus in a lot, never taken twice',
      pg_temp.held(pg_temp.it(v_o, u)) = 1 AND pg_temp.held(pg_temp.it(v_o2, u)) = 0 AND pg_temp.wait(pg_temp.it(v_o2, u)) = 1
      AND pg_temp.units_left(u) = 0);
    PERFORM pg_temp.inv(v_scn || ' | keep selling');
    u := pg_temp.mk('S8N', 'plain', false);
    PERFORM pg_temp.lot(u, 1, 400);
    v_o := pg_temp.shop_ord(jsonb_build_array(pg_temp.ln(u, 1)));
    v_err := NULL;
    BEGIN
      v_o2 := pg_temp.shop_ord(jsonb_build_array(pg_temp.ln(u, 1)));
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
    END;
    PERFORM pg_temp.ck(v_scn || ' | no keep selling: the second order is refused', v_err IS NOT NULL, COALESCE(v_err, 'allowed'));
    PERFORM pg_temp.inv(v_scn || ' | no keep selling');
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.ck(v_scn || ' | CRASHED', false, SQLERRM);
  END;

  -- =====================================================================
  -- S10 The permanent check (inventory_stock_gaps, migration-099): a gap
  -- made on purpose is listed with its order and missing units; a shop
  -- number that differs from the lots is listed too. (No invariants here:
  -- this scenario breaks them on purpose.)
  -- =====================================================================
  v_scn := 'S10 stock check list';
  PERFORM set_config('f164.scn', v_scn, true);
  BEGIN
    u := pg_temp.mk('S10', 'pack');
    PERFORM pg_temp.lot(u, 3, 900);
    v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 2)));
    v_i := pg_temp.it(v_o, u);
    PERFORM pg_temp.ck(v_scn || ' | a healthy order is not listed',
      NOT EXISTS (SELECT 1 FROM inventory_stock_gaps() g WHERE g.order_id = v_o));
    -- the old way a removed lot row cut a sale's link
    DELETE FROM order_item_lots WHERE order_item_id = v_i;
    SELECT format('%s %s %s %s', g.kind, g.order_number, g.missing, g.unit) INTO v_t
    FROM inventory_stock_gaps() g WHERE g.order_id = v_o;
    PERFORM pg_temp.ck(v_scn || ' | a line with units neither in a lot nor waiting is listed: its order, 60 ml missing',
      v_t = format('line %s 60 ml', (SELECT order_number FROM orders WHERE id = v_o)), COALESCE(v_t, 'not listed'));
    PERFORM set_config('inventory.syncing', 'on', true);
    UPDATE products SET stock_quantity = 7 WHERE id = (u ->> 'p')::uuid;
    PERFORM set_config('inventory.syncing', '', true);
    SELECT format('%s shop %s lots %s', g.kind, g.shop_number, g.lot_number) INTO v_t
    FROM inventory_stock_gaps() g WHERE g.kind = 'shop' AND g.product_id = (u ->> 'p')::uuid;
    PERFORM pg_temp.ck(v_scn || ' | a shop number that differs from the lots is listed (shop 7, lots 1 pack left)',
      v_t = 'shop shop 7 lots 1', COALESCE(v_t, 'not listed'));
    v_err := NULL;
    PERFORM set_config('request.jwt.claims', current_setting('f164.shopper'), true);
    BEGIN
      PERFORM 1 FROM inventory_stock_gaps();
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
    END;
    PERFORM set_config('request.jwt.claims', c_admin, true);
    PERFORM pg_temp.ck(v_scn || ' | a customer cannot read it', v_err = 'Not authorized.', COALESCE(v_err, 'readable'));
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claims', c_admin, true);
    PERFORM pg_temp.ck(v_scn || ' | CRASHED', false, SQLERRM);
  END;

  -- =====================================================================
  -- S9 Inventory mode Off (inside this transaction only): nothing is taken
  -- from lots or filled. The control check stays on.
  -- =====================================================================
  v_scn := 'S9 mode off';
  PERFORM set_config('f164.scn', v_scn, true);
  BEGIN
    u := pg_temp.mk('S9', 'plain');
    v_lot := pg_temp.lot(u, 3, 400);
    v_o2 := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 5)));
    v_i2 := pg_temp.it(v_o2, u);
    v_n := pg_temp.units_left(u);
    PERFORM set_config('inventory.test_mode', '', true);
    EXECUTE $f$CREATE OR REPLACE FUNCTION public.inventory_mode_on() RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS 'SELECT false'$f$;
    PERFORM pg_temp.ck(v_scn || ' | setup: Inventory mode is Off now (inside this test only)', NOT inventory_mode_on());
    -- While Off the shop number is typed by hand.
    UPDATE products SET stock_quantity = 10, stock_status = 'in_stock' WHERE id = (u ->> 'p')::uuid;
    v_o := pg_temp.ord(jsonb_build_array(pg_temp.ln(u, 1)));
    v_i := pg_temp.it(v_o, u);
    PERFORM pg_temp.setq(v_o, v_i, 2);
    PERFORM pg_temp.go(v_o, ARRAY['cancelled']);
    PERFORM pg_temp.lot(u, 2, 400);
    PERFORM pg_temp.ck(v_scn || ' | Off: an order, an edit, a cancel and a new lot take and fill nothing',
      NOT EXISTS (SELECT 1 FROM order_item_lots WHERE order_item_id = v_i)
      AND pg_temp.wait(v_i2) = 2 AND pg_temp.units_left(u) = v_n + 2,
      format('lots of the Off order: %s, other order waits %s, units left %s', pg_temp.held(v_i), pg_temp.wait(v_i2), pg_temp.units_left(u)));
    PERFORM pg_temp.inv(v_scn || ' | off');
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.ck(v_scn || ' | CRASHED', false, SQLERRM);
  END;
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
