-- ============================================================
-- Fix 158: units that go back into a lot fill "sold without stock" lines
-- ============================================================
-- Run ONCE in the Supabase SQL Editor. Safe to run twice.
--
-- Before: when an order was cancelled, returned or deleted, or a line was
-- removed / made smaller in Edit order, its units went back into their lot,
-- but customers already waiting for that product ("sold without stock",
-- stock_shortfalls) stayed waiting. Only saving a lot filled them.
--
-- Now:
--   1. inventory_give_back() ends by offering the units it put back to the
--      waiting lines, with the same filler a new lot uses
--      (inventory_fill_shortfalls), oldest waiting line first, and then
--      stores each filled line's cost the same way (inventory_refresh_item_cost).
--      Lines of the order that is giving units back are never filled from
--      it. Only while Inventory mode is On.
--   2. The filler now skips a waiting line it cannot fill and goes on with
--      the next one (it used to stop the whole run there).
--   3. inventory_fill_shortfalls(lot, product, skip_order) is new: the same
--      filler, able to leave out one order. The two older forms call it with
--      no order left out, so saving a lot and merging work as before.
--
-- No table or column changes. Undo: migration-097-fix158-give-back-fills-waiting-undo.sql
-- ============================================================

BEGIN;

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

CREATE OR REPLACE FUNCTION public.inventory_fill_shortfalls(p_lot_id uuid, p_product_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN inventory_fill_shortfalls(p_lot_id, p_product_id, NULL::uuid);
END;
$function$;

REVOKE ALL ON FUNCTION inventory_fill_shortfalls(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Gives units of an order line back: open shortfalls first (they are
-- always the newest part), then the units taken most recently, each to the
-- exact lot row it came from. p_units NULL = everything the line holds.
-- Cost adjustments recorded for those units are undone in proportion.
-- Fix 158: then (Inventory mode On) the units put back fill other orders'
-- "sold without stock" lines of that product, oldest first.
CREATE OR REPLACE FUNCTION public.inventory_give_back(p_item_id uuid, p_units integer, p_type text, p_reason text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_item  order_items%ROWTYPE;
  v_ref   text;
  v_left  integer := COALESCE(p_units, 2147483647);
  v_sf    stock_shortfalls%ROWTYPE;
  v_oil   order_item_lots%ROWTYPE;
  v_n     integer;
  v_net   integer;
  v_rev   numeric;
  v_back  integer := 0;
  v_open  integer := 0;
  v_code  text;
  v_lot   uuid;
  v_parts text[] := '{}';
  v_prod  uuid;
  v_lots  uuid[] := '{}';
  v_prods uuid[] := '{}';
  v_i     integer;
  v_wait  uuid[];
  v_fill  uuid;
BEGIN
  SELECT * INTO v_item FROM order_items WHERE id = p_item_id;
  IF NOT FOUND OR v_left <= 0 THEN
    RETURN 0;
  END IF;
  SELECT order_number INTO v_ref FROM orders WHERE id = v_item.order_id;

  FOR v_sf IN
    SELECT * FROM stock_shortfalls
    WHERE order_item_id = p_item_id AND status = 'open'
    ORDER BY created_at DESC, id DESC
    FOR UPDATE
  LOOP
    EXIT WHEN v_left <= 0;
    v_n := LEAST(v_left, v_sf.units);
    IF v_n = v_sf.units THEN
      UPDATE stock_shortfalls SET status = 'cancelled' WHERE id = v_sf.id;
    ELSE
      UPDATE stock_shortfalls SET units = units - v_n WHERE id = v_sf.id;
    END IF;
    v_open := v_open + v_n;
    v_left := v_left - v_n;
  END LOOP;

  FOR v_oil IN
    SELECT * FROM order_item_lots
    WHERE order_item_id = p_item_id AND units > units_back
    ORDER BY seq DESC
    FOR UPDATE
  LOOP
    EXIT WHEN v_left <= 0;
    v_net := v_oil.units - v_oil.units_back;
    v_n := LEAST(v_left, v_net);
    INSERT INTO stock_movements (lot_item_id, movement_type, qty, reference, reason, created_by)
    VALUES (v_oil.lot_item_id, p_type, v_n, v_ref, p_reason, auth.uid());
    v_rev := CASE WHEN v_oil.adjust_bdt <> 0 THEN v_oil.adjust_bdt * v_n / v_net ELSE 0 END;
    UPDATE order_item_lots
    SET units_back = units_back + v_n, adjust_bdt = adjust_bdt - v_rev
    WHERE id = v_oil.id;
    SELECT l.code, l.id, li.product_id INTO v_code, v_lot, v_prod FROM lot_items li JOIN lots l ON l.id = li.lot_id WHERE li.id = v_oil.lot_item_id;
    IF round(v_rev, 2) <> 0 THEN
      INSERT INTO cost_adjustments (adj_date, amount_bdt, reason, lot_id, lot_item_id, order_id, order_item_id, note, created_by)
      VALUES (inventory_dhaka_today(), -round(v_rev, 2), 'given_back', v_lot, v_oil.lot_item_id,
              v_item.order_id, v_item.id,
              format('%s: %s units back to %s (%s)', COALESCE(v_ref, 'order'), v_n, v_code, p_reason), auth.uid());
    END IF;
    IF v_prod IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM unnest(v_lots, v_prods) AS d(lot_id, product_id) WHERE d.lot_id = v_lot AND d.product_id = v_prod
    ) THEN
      v_lots := v_lots || v_lot;
      v_prods := v_prods || v_prod;
    END IF;
    v_parts := v_parts || format('%s %s', v_n, v_code);
    v_back := v_back + v_n;
    v_left := v_left - v_n;
  END LOOP;

  IF v_back > 0 OR v_open > 0 THEN
    PERFORM inventory_log(v_item.order_id, COALESCE(v_ref, 'order'),
      format('%s: %s%s%s', inventory_item_label(v_item),
             CASE WHEN v_back > 0 THEN format('%s back to lots (%s)', v_back, array_to_string(v_parts, ', ')) ELSE '' END,
             CASE WHEN v_back > 0 AND v_open > 0 THEN ', ' ELSE '' END,
             CASE WHEN v_open > 0 THEN format('%s not-in-stock units cancelled', v_open) ELSE '' END));
  END IF;

  -- Fix 158: the units just put back go to customers already waiting for
  -- them (other orders only), oldest first, exactly as when a lot is
  -- saved: the same filler, then each filled line's cost is stored again.
  IF v_back > 0 AND inventory_mode_on() THEN
    FOR v_i IN 1 .. COALESCE(array_length(v_lots, 1), 0) LOOP
      SELECT array_agg(s.id) INTO v_wait
      FROM stock_shortfalls s
      WHERE s.product_id = v_prods[v_i] AND s.status = 'open' AND s.order_id <> v_item.order_id;
      CONTINUE WHEN v_wait IS NULL;
      IF inventory_fill_shortfalls(v_lots[v_i], v_prods[v_i], v_item.order_id) > 0 THEN
        FOR v_fill IN
          SELECT DISTINCT s.order_item_id FROM stock_shortfalls s
          WHERE s.id = ANY (v_wait) AND s.status = 'filled'
        LOOP
          PERFORM inventory_refresh_item_cost(v_fill);
        END LOOP;
      END IF;
    END LOOP;
  END IF;
  RETURN v_back;
END;
$function$;

REVOKE ALL ON FUNCTION inventory_give_back(uuid, integer, text, text) FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

SELECT 'Fix 158 update done' AS result;
