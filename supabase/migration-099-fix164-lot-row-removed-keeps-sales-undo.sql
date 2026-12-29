-- ============================================================
-- Fix 164 UNDO: put back the three functions exactly as they were before
-- migration-099-fix164-lot-row-removed-keeps-sales.sql, and remove the new
-- 4-input inventory_take_units and the read-only inventory_stock_gaps(). Run once in the Supabase SQL Editor.
-- After this, removing a lot row with sales cuts those sales' link again
-- (the old behaviour) and saving a lot while Off fills waiting lines again.
-- ============================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.inventory_take_units(p_item order_items, p_units integer, p_order_number text)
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

REVOKE ALL ON FUNCTION inventory_take_units(order_items, integer, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.inventory_unlink_lot_items(p_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_item  uuid;
  v_count integer := 0;
BEGIN
  FOR v_item IN
    SELECT DISTINCT o.order_item_id FROM order_item_lots o WHERE o.lot_item_id = ANY (p_ids)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM order_item_costs c WHERE c.order_item_id = v_item AND c.unit_cost_bdt IS NOT NULL) THEN
      PERFORM inventory_refresh_item_cost(v_item);
    END IF;
    v_count := v_count + 1;
  END LOOP;
  DELETE FROM order_item_lots WHERE lot_item_id = ANY (p_ids);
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

DROP FUNCTION IF EXISTS public.inventory_take_units(order_items, integer, text, uuid[]);
DROP FUNCTION IF EXISTS public.inventory_stock_gaps();

NOTIFY pgrst, 'reload schema';

COMMIT;

SELECT 'Fix 164 undo done' AS result;
