-- ============================================================
-- Fix 164: a sale never loses its stock when a lot row is removed
-- ============================================================
-- Run ONCE in the Supabase SQL Editor. Safe to run twice.
--
-- Before: removing a row from a lot (Edit lot, the small x) or deleting a
-- whole lot cut the link of every sale served from that row. The sale kept
-- its cost but its units were then neither in a lot nor waiting ("sold
-- without stock"), so the shop showed those units as still in stock
-- (NM-10554 after the L-028 edit on 28 Dec). A later return of such a sale
-- also gave nothing back.
-- Also: saving a lot while Inventory mode is Off still filled waiting lines
-- (taking units from lots while Off, which nothing else does).
--
-- Now:
--   1. inventory_unlink_lot_items() (used by Edit lot and Delete lot): the
--      units a not-cancelled, not-returned order still holds in the rows
--      being removed are taken again from the product's other lot rows,
--      exactly like a sale (earliest expiry first). What no lot has left
--      becomes a waiting line, like a sale made anyway. Each such line's
--      stored cost then follows the lots it now takes from (or the buying
--      price while it waits), the same rule every sale already follows.
--      Only while Inventory mode is On. One order-log line per sale.
--   2. inventory_take_units(item, units, order number, rows to skip) is new:
--      the same code a sale uses, able to leave out the rows being removed.
--      The old 3-input form calls it with nothing left out, so every sale,
--      edit and reopen works exactly as before.
--   3. inventory_fill_shortfalls(lot, product, skip_order) does nothing
--      while Inventory mode is Off.
--   4. inventory_stock_gaps() is new and only reads: Inventory > Stock check
--      and Home show order lines whose units are neither in a lot nor
--      waiting, and shop numbers that differ from the lots.
--
-- Nothing in the shop's existing data is changed by running this file: no
-- order, cost, lot or stock number moves until a lot row with sales is
-- removed again. No table or column changes.
-- Undo: migration-099-fix164-lot-row-removed-keeps-sales-undo.sql
-- ============================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.inventory_take_units(p_item order_items, p_units integer, p_order_number text, p_skip_rows uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_need  integer := p_units;
  v_row   record;
  v_take  integer;
  v_unit  text;
  v_parts text[] := '{}';
  v_have  integer;
BEGIN
  IF p_units IS NULL OR p_units <= 0 OR p_item.product_id IS NULL THEN
    RETURN;
  END IF;
  v_unit := inventory_stock_unit(p_item.product_id, p_item.variant_id);

  FOR v_row IN
    SELECT li.id, li.qty_remaining, li.landed_unit_cost_bdt, l.code
    FROM lot_items li
    JOIN lots l ON l.id = li.lot_id
    WHERE li.product_id = p_item.product_id
      AND li.variant_id IS NOT DISTINCT FROM p_item.variant_id
      AND li.qty_remaining > 0
      AND NOT (li.id = ANY (COALESCE(p_skip_rows, '{}'::uuid[])))
    ORDER BY li.expiry_date ASC NULLS LAST, l.lot_date ASC,
             (l.kind = 'opening') DESC, length(l.code), l.code, li.sort_order
    FOR UPDATE OF li
  LOOP
    EXIT WHEN v_need <= 0;
    v_take := LEAST(v_need, v_row.qty_remaining);
    CONTINUE WHEN v_take <= 0;
    INSERT INTO stock_movements (lot_item_id, movement_type, qty, reference, reason, created_by)
    VALUES (v_row.id, 'sale', -v_take, p_order_number, NULL, auth.uid());
    INSERT INTO order_item_lots (order_id, order_item_id, lot_item_id, units, unit_cost_bdt)
    VALUES (p_item.order_id, p_item.id, v_row.id, v_take, v_row.landed_unit_cost_bdt);
    v_parts := v_parts || format('%s %s', v_take, v_row.code);
    v_need := v_need - v_take;
  END LOOP;

  IF v_need > 0 THEN
    v_have := p_units - v_need;
    IF COALESCE(current_setting('inventory.short_ok', true), '') = 'on' THEN
      INSERT INTO stock_shortfalls (order_id, order_item_id, product_id, variant_id, units,
                                    provisional_unit_cost_bdt, created_by)
      VALUES (p_item.order_id, p_item.id, p_item.product_id, p_item.variant_id, v_need,
              inventory_latest_unit_cost(p_item.product_id, p_item.variant_id), auth.uid());
      v_parts := v_parts || format('%s not in stock (sold anyway)', v_need);
    ELSIF COALESCE(current_setting('inventory.short_warn', true), '') = 'on' THEN
      RAISE EXCEPTION 'STOCK_WARNING:%', jsonb_build_array(jsonb_build_object(
        'product_name', p_item.product_name,
        'variant_label', p_item.variant_label,
        'available', v_have,
        'requested', p_units,
        'unit', v_unit))::text;
    ELSE
      RAISE EXCEPTION 'Only % of "%" left in stock.',
        floor(inventory_units_left(p_item.product_id, p_item.variant_id)::numeric
              / inventory_pack_size(p_item.product_id, p_item.variant_id))::integer,
        p_item.product_name;
    END IF;
  END IF;

  PERFORM inventory_log(p_item.order_id, p_order_number,
    format('%s: %s %s taken (%s)', inventory_item_label(p_item), p_units, v_unit, array_to_string(v_parts, ', ')));
END;
$function$;

REVOKE ALL ON FUNCTION inventory_take_units(order_items, integer, text, uuid[]) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.inventory_take_units(p_item order_items, p_units integer, p_order_number text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM inventory_take_units(p_item, p_units, p_order_number, '{}'::uuid[]);
END;
$function$;

REVOKE ALL ON FUNCTION inventory_take_units(order_items, integer, text) FROM PUBLIC, anon, authenticated;

-- Rows about to be removed from a lot (Edit lot) or deleted with it: sales
-- served from them first get a stored cost if they had none (as before),
-- lose their link to these rows, and (Fix 164, Inventory mode On) take the
-- same units again from the product's other rows, or wait for them.
CREATE OR REPLACE FUNCTION public.inventory_unlink_lot_items(p_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_item   uuid;
  v_count  integer := 0;
  v_items  uuid[];
  v_units  integer[];
  v_codes  text[];
  v_i      integer;
  v_line   order_items%ROWTYPE;
  v_order  orders%ROWTYPE;
  v_prev   text;
BEGIN
  FOR v_item IN
    SELECT DISTINCT o.order_item_id FROM order_item_lots o WHERE o.lot_item_id = ANY (p_ids)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM order_item_costs c WHERE c.order_item_id = v_item AND c.unit_cost_bdt IS NOT NULL) THEN
      PERFORM inventory_refresh_item_cost(v_item);
    END IF;
    v_count := v_count + 1;
  END LOOP;

  -- Fix 164: the units each sale still holds in these rows.
  SELECT array_agg(x.order_item_id ORDER BY x.first_seq), array_agg(x.units ORDER BY x.first_seq),
         array_agg(x.codes ORDER BY x.first_seq)
  INTO v_items, v_units, v_codes
  FROM (
    SELECT o.order_item_id, sum(o.units - o.units_back)::integer AS units, min(o.seq) AS first_seq,
           string_agg(DISTINCT l.code, ', ') AS codes
    FROM order_item_lots o
    JOIN lot_items li ON li.id = o.lot_item_id
    JOIN lots l ON l.id = li.lot_id
    WHERE o.lot_item_id = ANY (p_ids) AND o.units > o.units_back
    GROUP BY o.order_item_id
  ) x;

  DELETE FROM order_item_lots WHERE lot_item_id = ANY (p_ids);

  IF inventory_mode_on() AND v_items IS NOT NULL THEN
    v_prev := COALESCE(current_setting('inventory.short_ok', true), '');
    PERFORM set_config('inventory.short_ok', 'on', true);
    FOR v_i IN 1 .. array_length(v_items, 1) LOOP
      SELECT * INTO v_line FROM order_items WHERE id = v_items[v_i];
      CONTINUE WHEN NOT FOUND OR v_line.product_id IS NULL;
      SELECT * INTO v_order FROM orders WHERE id = v_line.order_id;
      CONTINUE WHEN NOT FOUND OR v_order.stock_released OR v_order.status IN ('cancelled', 'returned');
      PERFORM inventory_log(v_line.order_id, v_order.order_number,
        format('%s: %s units were in a lot row that was removed (%s); taken again', inventory_item_label(v_line),
               v_units[v_i], v_codes[v_i]));
      PERFORM inventory_take_units(v_line, v_units[v_i], v_order.order_number, p_ids);
      PERFORM inventory_refresh_item_cost(v_line.id);
    END LOOP;
    PERFORM set_config('inventory.short_ok', v_prev, true);
  END IF;
  RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION inventory_unlink_lot_items(uuid[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.inventory_fill_shortfalls(p_lot_id uuid, p_product_id uuid, p_skip_order_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_sf      record;
  v_row     record;
  v_need    integer;
  v_n       integer;
  v_done    integer;
  v_cost    numeric;
  v_first   uuid;
  v_filled  integer := 0;
  v_diff    numeric;
  v_code    text;
  v_item    order_items%ROWTYPE;
BEGIN
  -- Fix 164: while Inventory mode is Off nothing takes units from lots.
  IF NOT inventory_mode_on() THEN
    RETURN 0;
  END IF;
  SELECT code INTO v_code FROM lots WHERE id = p_lot_id;
  FOR v_sf IN
    SELECT s.*, o.order_number
    FROM stock_shortfalls s
    JOIN orders o ON o.id = s.order_id
    WHERE s.status = 'open'
      AND (p_product_id IS NULL OR s.product_id = p_product_id)
      AND (p_skip_order_id IS NULL OR s.order_id <> p_skip_order_id)
      AND EXISTS (SELECT 1 FROM lot_items li
                  WHERE li.lot_id = p_lot_id AND li.product_id = s.product_id
                    AND li.variant_id IS NOT DISTINCT FROM s.variant_id AND li.qty_remaining > 0)
    ORDER BY s.created_at, s.id
    FOR UPDATE OF s
  LOOP
    v_need := v_sf.units;
    v_cost := 0;
    v_first := NULL;
    SELECT * INTO v_item FROM order_items WHERE id = v_sf.order_item_id;
    FOR v_row IN
      SELECT li.id, li.qty_remaining, li.landed_unit_cost_bdt
      FROM lot_items li
      WHERE li.lot_id = p_lot_id AND li.product_id = v_sf.product_id
        AND li.variant_id IS NOT DISTINCT FROM v_sf.variant_id AND li.qty_remaining > 0
      ORDER BY li.expiry_date ASC NULLS LAST, li.sort_order
      FOR UPDATE
    LOOP
      EXIT WHEN v_need <= 0;
      v_n := LEAST(v_need, v_row.qty_remaining);
      v_diff := (v_row.landed_unit_cost_bdt - v_sf.provisional_unit_cost_bdt) * v_n;
      INSERT INTO stock_movements (lot_item_id, movement_type, qty, reference, reason, created_by)
      VALUES (v_row.id, 'sale', -v_n, v_sf.order_number, 'Sold without stock — filled', auth.uid());
      INSERT INTO order_item_lots (order_id, order_item_id, lot_item_id, units, unit_cost_bdt, adjust_bdt, shortfall_id)
      VALUES (v_sf.order_id, v_sf.order_item_id, v_row.id, v_n, v_sf.provisional_unit_cost_bdt, v_diff, v_sf.id);
      IF round(v_diff, 2) <> 0 THEN
        INSERT INTO cost_adjustments (adj_date, amount_bdt, reason, lot_id, lot_item_id, order_id, order_item_id, note, created_by)
        VALUES (inventory_dhaka_today(), round(v_diff, 2), 'shortfall_filled', p_lot_id, v_row.id,
                v_sf.order_id, v_sf.order_item_id,
                format('%s: %s units sold without stock, filled from %s (real ৳%s vs provisional ৳%s per unit)',
                       v_sf.order_number, v_n, v_code, round(v_row.landed_unit_cost_bdt, 2),
                       round(v_sf.provisional_unit_cost_bdt, 2)),
                auth.uid());
      END IF;
      v_cost := v_cost + v_row.landed_unit_cost_bdt * v_n;
      v_first := COALESCE(v_first, v_row.id);
      v_need := v_need - v_n;
    END LOOP;

    v_done := v_sf.units - v_need;
    -- Fix 158: nothing left for this line; the next waiting line may be
    -- another product of the same lot, so go on (this used to stop here).
    CONTINUE WHEN v_done = 0;
    IF v_need > 0 THEN
      -- Partly filled: this row becomes the filled part, a new open row
      -- keeps the rest (same date, so it stays first in line).
      INSERT INTO stock_shortfalls (order_id, order_item_id, product_id, variant_id, units,
                                    provisional_unit_cost_bdt, status, created_by, created_at)
      VALUES (v_sf.order_id, v_sf.order_item_id, v_sf.product_id, v_sf.variant_id, v_need,
              v_sf.provisional_unit_cost_bdt, 'open', v_sf.created_by, v_sf.created_at);
    END IF;
    UPDATE stock_shortfalls
    SET units = v_done, status = 'filled', filled_at = now(), filled_lot_item_id = v_first,
        real_unit_cost_bdt = round(v_cost / v_done, 6)
    WHERE id = v_sf.id;
    v_filled := v_filled + v_done;
    PERFORM inventory_log(v_sf.order_id, v_sf.order_number,
      format('%s: %s not-in-stock units filled from %s', inventory_item_label(v_item), v_done, v_code));
  END LOOP;
  RETURN v_filled;
END;
$function$;

REVOKE ALL ON FUNCTION inventory_fill_shortfalls(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Fix 164 (read only): order lines whose units are neither taken from a lot
-- nor waiting ("sold without stock") nor sold before Inventory mode, and
-- products / options whose shop stock differs from the whole packs left in
-- their lots. Staff with "View profit & costs" only. Orders made before the
-- opening count (they never took from a lot) and old Kaarbar bills are left
-- out. Empty while Inventory mode is Off.
CREATE OR REPLACE FUNCTION public.inventory_stock_gaps()
 RETURNS TABLE(kind text, order_id uuid, order_number text, order_status text, product_id uuid, variant_id uuid,
               label text, missing integer, unit text, shop_number integer, lot_number integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_since timestamptz;
BEGIN
  IF NOT staff_can('view_profit_costs') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF NOT inventory_mode_on() THEN
    RETURN;
  END IF;
  SELECT min(l.created_at) INTO v_since FROM lots l WHERE l.kind = 'opening';
  RETURN QUERY
  SELECT 'line'::text, z.order_id, z.order_number, z.status, z.product_id, z.variant_id, z.label,
         (z.need - z.lots - z.wait - z.pre)::integer, inventory_stock_unit(z.product_id, z.variant_id), NULL::integer, NULL::integer
  FROM (
    SELECT o.id AS order_id, o.order_number, o.status, o.created_at, oi.product_id, oi.variant_id,
           oi.product_name || COALESCE(' (' || oi.variant_label || ')', '') AS label,
           oi.quantity * inventory_item_factor(oi) AS need,
           (SELECT COALESCE(sum(l.units - l.units_back), 0) FROM order_item_lots l WHERE l.order_item_id = oi.id) AS lots,
           (SELECT COALESCE(sum(s.units), 0) FROM stock_shortfalls s WHERE s.order_item_id = oi.id AND s.status = 'open') AS wait,
           oi.pre_inventory_units + order_item_unstocked_qty(oi.id) * inventory_pack_size(oi.product_id, oi.variant_id) AS pre
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE oi.product_id IS NOT NULL AND oi.quantity > 0
      AND NOT o.stock_released AND o.status NOT IN ('cancelled', 'returned')
      AND COALESCE(o.source, '') <> 'kaarbar'
      AND (v_since IS NULL OR o.created_at >= v_since)
  ) z
  WHERE z.need <> z.lots + z.wait + z.pre
  UNION ALL
  SELECT 'shop'::text, NULL::uuid, NULL::text, NULL::text, c.product_id, c.variant_id, c.label, NULL::integer,
         inventory_stock_unit(c.product_id, c.variant_id), c.shop_number, c.lot_number::integer
  FROM inventory_stock_check() c
  WHERE c.reason_code = 'shop_differs'
  ORDER BY 1, 3, 7;
END;
$function$;

REVOKE ALL ON FUNCTION inventory_stock_gaps() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION inventory_stock_gaps() TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

SELECT 'Fix 164 update done' AS result;
