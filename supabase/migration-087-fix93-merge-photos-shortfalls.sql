-- Fix 93: merging two products ("Merge into another product…") now also
--   1. keeps the photos: when the product that stays has none, the merged
--      product's photos become its photos; when both have photos, the kept
--      product's stay first and the others are added after them. Before,
--      the merged product's photos were dropped with it.
--   2. fills "sold without stock" lines that move with the merge from the
--      kept product's lots straight away (Inventory mode On), with the
--      same steps as saving a lot: inventory_fill_shortfalls(), then
--      inventory_refresh_item_cost() for each filled sale. Before, the
--      line stayed open and the lot still showed the unit as in stock.
--   3. returns what moved (order lines, lot lines, photos, filled lines)
--      so the admin screen can show a summary.
-- Everything else the merge does is unchanged.
--
-- inventory_fill_shortfalls(lot, product) is new: the same fill as before,
-- limited to one product's lines, so a merge never fills another product's
-- line. The old inventory_fill_shortfalls(lot) (used by saving a lot) now
-- calls it with no product, which is exactly what it did before.
--
-- Safe to run more than once. Undo: migration-087-fix93-merge-photos-shortfalls-undo.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.inventory_fill_shortfalls(p_lot_id uuid, p_product_id uuid)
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
    EXIT WHEN v_done = 0;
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
    EXIT WHEN v_need > 0;
  END LOOP;
  RETURN v_filled;
END;
$function$;

REVOKE ALL ON FUNCTION inventory_fill_shortfalls(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.inventory_fill_shortfalls(p_lot_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN inventory_fill_shortfalls(p_lot_id, NULL::uuid);
END;
$function$;

REVOKE ALL ON FUNCTION inventory_fill_shortfalls(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_merge_products(p_source uuid, p_target uuid, p_option_map jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_src        products%ROWTYPE;
  v_tgt        products%ROWTYPE;
  v_map        jsonb := COALESCE(p_option_map, '{}'::jsonb);
  v_res        jsonb := '{}'::jsonb;   -- source option id → target option id (JSON null = none)
  v_none       uuid;                   -- where the source's own (no option) rows go
  v_vars       uuid[];
  v_tvars      uuid[];
  v_key        text;
  v_val        text;
  v_sv         product_variants%ROWTYPE;
  v_tv         product_variants%ROWTYPE;
  v_n          integer;
  v_moved      jsonb := '{}'::jsonb;
  v_old_sales  integer;
  v_stock      jsonb := '[]'::jsonb;
  v_qty        integer;
  v_dest_qty   integer;
  v_mode_on    boolean := inventory_mode_on();
  v_prev_quiet text := COALESCE(current_setting('app.activity_quiet', true), '');
  v_src_imgs   text[];
  v_tgt_imgs   text[];
  v_add_imgs   text[];
  v_open_ids   uuid[] := '{}';
  v_lot        uuid;
  v_item       uuid;
  v_filled     integer := 0;
  v_filled_list jsonb := '[]'::jsonb;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can merge products.';
  END IF;
  IF p_source IS NULL OR p_target IS NULL THEN
    RAISE EXCEPTION 'Pick the product to merge and the product to keep.';
  END IF;
  IF p_source = p_target THEN
    RAISE EXCEPTION 'A product cannot be merged into itself. Pick another product.';
  END IF;
  IF jsonb_typeof(v_map) <> 'object' THEN
    RAISE EXCEPTION 'The option list is not readable. Open Merge again.';
  END IF;

  -- Both rows stay locked until the end (in id order, so two merges at the
  -- same moment cannot wait on each other forever).
  PERFORM 1 FROM products WHERE id IN (p_source, p_target) ORDER BY id FOR UPDATE;
  SELECT * INTO v_src FROM products WHERE id = p_source;
  SELECT * INTO v_tgt FROM products WHERE id = p_target;
  IF v_src.id IS NULL OR v_tgt.id IS NULL THEN
    RAISE EXCEPTION 'One of the two products no longer exists. Reload the page.';
  END IF;
  v_vars := ARRAY(SELECT id FROM product_variants WHERE product_id = p_source ORDER BY sort_order, created_at);
  v_tvars := ARRAY(SELECT id FROM product_variants WHERE product_id = p_target);

  -- Every key is one of the source's options (or "none").
  FOR v_key IN SELECT jsonb_object_keys(v_map) LOOP
    IF v_key <> 'none' AND NOT (v_key = ANY (SELECT unnest(v_vars)::text)) THEN
      RAISE EXCEPTION 'An option in the list does not belong to "%". Open Merge again.', v_src.name;
    END IF;
  END LOOP;

  -- Each source option: mapped to an option of the target (or to the
  -- target itself when it has no options), same pack size and unit.
  FOREACH v_key IN ARRAY (SELECT COALESCE(array_agg(x::text), '{}') FROM unnest(v_vars) x) LOOP
    SELECT * INTO v_sv FROM product_variants WHERE id = v_key::uuid;
    IF NOT v_map ? v_key THEN
      RAISE EXCEPTION 'Pick which option of "%" the option "%" becomes.', v_tgt.name, concat_ws(' ', v_sv.region, v_sv.size);
    END IF;
    v_val := NULLIF(v_map ->> v_key, 'none');
    IF v_val IS NULL THEN
      IF cardinality(v_tvars) > 0 THEN
        RAISE EXCEPTION 'Pick which option of "%" the option "%" becomes.', v_tgt.name, concat_ws(' ', v_sv.region, v_sv.size);
      END IF;
      IF v_sv.pack_size <> v_tgt.pack_size OR v_sv.stock_unit <> v_tgt.stock_unit THEN
        RAISE EXCEPTION 'Pack size or stock unit differ: "%" is % % a pack, "%" is % %. Fix one of them first.',
          concat_ws(' ', v_src.name, v_sv.size), v_sv.pack_size, v_sv.stock_unit, v_tgt.name, v_tgt.pack_size, v_tgt.stock_unit;
      END IF;
      v_res := v_res || jsonb_build_object(v_key, NULL);
    ELSE
      IF NOT (v_val = ANY (SELECT unnest(v_tvars)::text)) THEN
        RAISE EXCEPTION 'An option was matched to an option of another product. Open Merge again.';
      END IF;
      SELECT * INTO v_tv FROM product_variants WHERE id = v_val::uuid;
      IF v_sv.pack_size <> v_tv.pack_size OR v_sv.stock_unit <> v_tv.stock_unit THEN
        RAISE EXCEPTION 'Pack size or stock unit differ: "%" is % % a pack, "%" is % %. Fix one of them first.',
          concat_ws(' ', v_src.name, v_sv.size), v_sv.pack_size, v_sv.stock_unit,
          concat_ws(' ', v_tgt.name, v_tv.size), v_tv.pack_size, v_tv.stock_unit;
      END IF;
      v_res := v_res || jsonb_build_object(v_key, v_val);
    END IF;
  END LOOP;

  -- The source's own rows (no option).
  v_val := NULLIF(v_map ->> 'none', 'none');
  IF v_val IS NOT NULL AND NOT (v_val = ANY (SELECT unnest(v_tvars)::text)) THEN
    RAISE EXCEPTION 'An option was matched to an option of another product. Open Merge again.';
  END IF;
  IF v_val IS NULL AND cardinality(v_vars) = 0 AND cardinality(v_tvars) > 0 THEN
    RAISE EXCEPTION 'Pick which option of "%" the product "%" becomes.', v_tgt.name, v_src.name;
  END IF;
  v_none := v_val::uuid;
  IF cardinality(v_vars) = 0
     OR EXISTS (SELECT 1 FROM lot_items WHERE product_id = p_source AND variant_id IS NULL)
     OR EXISTS (SELECT 1 FROM order_items WHERE product_id = p_source AND variant_id IS NULL) THEN
    IF v_none IS NULL THEN
      IF v_src.pack_size <> v_tgt.pack_size OR v_src.stock_unit <> v_tgt.stock_unit THEN
        RAISE EXCEPTION 'Pack size or stock unit differ: "%" is % % a pack, "%" is % %. Fix one of them first.',
          v_src.name, v_src.pack_size, v_src.stock_unit, v_tgt.name, v_tgt.pack_size, v_tgt.stock_unit;
      END IF;
    ELSE
      SELECT * INTO v_tv FROM product_variants WHERE id = v_none;
      IF v_src.pack_size <> v_tv.pack_size OR v_src.stock_unit <> v_tv.stock_unit THEN
        RAISE EXCEPTION 'Pack size or stock unit differ: "%" is % % a pack, "%" is % %. Fix one of them first.',
          v_src.name, v_src.pack_size, v_src.stock_unit, concat_ws(' ', v_tgt.name, v_tv.size), v_tv.pack_size, v_tv.stock_unit;
      END IF;
    END IF;
  END IF;

  -- One Activity Log line for the whole merge, not one per changed row.
  PERFORM set_config('app.activity_quiet', 'on', true);

  -- Stock first (before lots move): with Inventory mode Off the numbers
  -- are added; with it On the shop's stock always equals the lots, which
  -- move below and are counted again by their own trigger.
  IF NOT v_mode_on THEN
    FOR v_key, v_qty IN
      SELECT 'none', v_src.stock_quantity
      UNION ALL
      SELECT v.id::text, v.stock_quantity FROM product_variants v WHERE v.product_id = p_source
    LOOP
      CONTINUE WHEN COALESCE(v_qty, 0) = 0;
      v_val := CASE WHEN v_key = 'none' THEN v_none::text ELSE v_res ->> v_key END;
      IF v_val IS NULL THEN
        v_dest_qty := (SELECT stock_quantity FROM products WHERE id = p_target);
        IF v_dest_qty IS NOT NULL THEN
          UPDATE products
          SET stock_quantity = stock_quantity + v_qty,
              stock_status = CASE WHEN stock_quantity + v_qty > 0 AND stock_status = 'out_of_stock' THEN 'in_stock' ELSE stock_status END
          WHERE id = p_target;
        END IF;
      ELSE
        v_dest_qty := (SELECT stock_quantity FROM product_variants WHERE id = v_val::uuid);
        IF v_dest_qty IS NOT NULL THEN
          UPDATE product_variants
          SET stock_quantity = stock_quantity + v_qty,
              in_stock = in_stock OR stock_quantity + v_qty > 0
          WHERE id = v_val::uuid;
        END IF;
      END IF;
      v_stock := v_stock || jsonb_build_object('from', v_key, 'to', COALESCE(v_val, 'none'), 'packs', v_qty,
                                               'added', v_dest_qty IS NOT NULL);
    END LOOP;
  END IF;

  -- Order lines: only the product they point at changes.
  UPDATE order_items
  SET product_id = p_target,
      variant_id = CASE WHEN variant_id IS NULL OR NOT (variant_id = ANY (v_vars)) THEN v_none ELSE (v_res ->> variant_id::text)::uuid END
  WHERE product_id = p_source OR variant_id = ANY (v_vars);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('order_items', v_n);

  -- Old Kaarbar sales follow their item.
  v_old_sales := (SELECT count(*) FROM kaarbar_bill_lines l JOIN kaarbar_items i ON i.id = l.item_id
                  WHERE i.product_id = p_source OR i.variant_id = ANY (v_vars));
  UPDATE kaarbar_items
  SET match_how = CASE WHEN made_product_id = p_source AND match_how = 'hidden' THEN 'hand' ELSE match_how END,
      made_product_id = CASE WHEN made_product_id = p_source THEN NULL ELSE made_product_id END,
      product_id = CASE WHEN product_id = p_source OR variant_id = ANY (v_vars) THEN p_target ELSE product_id END,
      variant_id = CASE
        WHEN variant_id = ANY (v_vars) THEN (v_res ->> variant_id::text)::uuid
        WHEN product_id = p_source THEN v_none
        ELSE variant_id END,
      updated_at = now(),
      updated_by_username = current_actor_username()
  WHERE product_id = p_source OR variant_id = ANY (v_vars) OR made_product_id = p_source;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('kaarbar_items', v_n, 'old_sales', v_old_sales);

  -- Tables with no "one row per product" rule.
  UPDATE lot_items
  SET product_id = p_target,
      variant_id = CASE WHEN variant_id IS NULL OR NOT (variant_id = ANY (v_vars)) THEN v_none ELSE (v_res ->> variant_id::text)::uuid END
  WHERE product_id = p_source OR variant_id = ANY (v_vars);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('lot_items', v_n);

  UPDATE stock_shortfalls
  SET product_id = p_target,
      variant_id = CASE WHEN variant_id IS NULL OR NOT (variant_id = ANY (v_vars)) THEN v_none ELSE (v_res ->> variant_id::text)::uuid END
  WHERE product_id = p_source OR variant_id = ANY (v_vars);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('stock_shortfalls', v_n);

  UPDATE stock_counts
  SET product_id = p_target,
      variant_id = CASE WHEN variant_id IS NULL OR NOT (variant_id = ANY (v_vars)) THEN v_none ELSE (v_res ->> variant_id::text)::uuid END
  WHERE product_id = p_source OR variant_id = ANY (v_vars);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('stock_counts', v_n);

  UPDATE stock_write_offs
  SET product_id = p_target,
      variant_id = CASE WHEN variant_id IS NULL OR NOT (variant_id = ANY (v_vars)) THEN v_none ELSE (v_res ->> variant_id::text)::uuid END
  WHERE product_id = p_source OR variant_id = ANY (v_vars);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('stock_write_offs', v_n);

  -- Tables with one row per product and option: where the target already
  -- has the row (or two source options become the same target option),
  -- one row is kept, the target's first.
  CREATE TEMP TABLE IF NOT EXISTS pg_temp.merge_rows (id uuid PRIMARY KEY, grp text, new_variant uuid) ON COMMIT DROP;

  TRUNCATE pg_temp.merge_rows;
  INSERT INTO pg_temp.merge_rows
  SELECT id, month::text,
         CASE WHEN variant_id IS NULL OR NOT (variant_id = ANY (v_vars)) THEN v_none ELSE (v_res ->> variant_id::text)::uuid END
  FROM stock_count_plans WHERE product_id = p_source OR variant_id = ANY (v_vars);
  DELETE FROM stock_count_plans s USING pg_temp.merge_rows m
  WHERE s.id = m.id AND (
    EXISTS (SELECT 1 FROM stock_count_plans t WHERE t.product_id = p_target AND t.month::text = m.grp
              AND t.variant_id IS NOT DISTINCT FROM m.new_variant)
    OR EXISTS (SELECT 1 FROM pg_temp.merge_rows o WHERE o.grp = m.grp AND o.new_variant IS NOT DISTINCT FROM m.new_variant AND o.id < m.id));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE stock_count_plans s SET product_id = p_target, variant_id = m.new_variant FROM pg_temp.merge_rows m WHERE s.id = m.id;
  v_moved := v_moved || jsonb_build_object('stock_count_plans', (SELECT count(*) FROM pg_temp.merge_rows) - v_n,
                                           'stock_count_plans_kept_target', v_n);

  TRUNCATE pg_temp.merge_rows;
  INSERT INTO pg_temp.merge_rows
  SELECT id, '',
         CASE WHEN variant_id IS NULL OR NOT (variant_id = ANY (v_vars)) THEN v_none ELSE (v_res ->> variant_id::text)::uuid END
  FROM product_buying_prices WHERE product_id = p_source OR variant_id = ANY (v_vars);
  DELETE FROM product_buying_prices s USING pg_temp.merge_rows m
  WHERE s.id = m.id AND (
    EXISTS (SELECT 1 FROM product_buying_prices t WHERE t.product_id = p_target AND t.variant_id IS NOT DISTINCT FROM m.new_variant)
    OR EXISTS (SELECT 1 FROM pg_temp.merge_rows o WHERE o.new_variant IS NOT DISTINCT FROM m.new_variant AND o.id < m.id));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE product_buying_prices s SET product_id = p_target, variant_id = m.new_variant, updated_at = now()
  FROM pg_temp.merge_rows m WHERE s.id = m.id;
  v_moved := v_moved || jsonb_build_object('product_buying_prices', (SELECT count(*) FROM pg_temp.merge_rows) - v_n,
                                           'product_buying_prices_kept_target', v_n);

  TRUNCATE pg_temp.merge_rows;
  INSERT INTO pg_temp.merge_rows
  SELECT id, campaign_id::text,
         CASE WHEN variant_id IS NULL OR NOT (variant_id = ANY (v_vars)) THEN v_none ELSE (v_res ->> variant_id::text)::uuid END
  FROM campaign_items WHERE product_id = p_source OR variant_id = ANY (v_vars);
  DELETE FROM campaign_items s USING pg_temp.merge_rows m
  WHERE s.id = m.id AND (
    EXISTS (SELECT 1 FROM campaign_items t WHERE t.product_id = p_target AND t.campaign_id::text = m.grp
              AND t.variant_id IS NOT DISTINCT FROM m.new_variant)
    OR EXISTS (SELECT 1 FROM pg_temp.merge_rows o WHERE o.grp = m.grp AND o.new_variant IS NOT DISTINCT FROM m.new_variant AND o.id < m.id));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE campaign_items s SET product_id = p_target, variant_id = m.new_variant FROM pg_temp.merge_rows m WHERE s.id = m.id;
  v_moved := v_moved || jsonb_build_object('campaign_items', (SELECT count(*) FROM pg_temp.merge_rows) - v_n,
                                           'campaign_items_kept_target', v_n);

  -- A combo holding both: one line, the two quantities added.
  TRUNCATE pg_temp.merge_rows;
  INSERT INTO pg_temp.merge_rows
  SELECT id, combo_id::text,
         CASE WHEN variant_id IS NULL OR NOT (variant_id = ANY (v_vars)) THEN v_none ELSE (v_res ->> variant_id::text)::uuid END
  FROM combo_items WHERE product_id = p_source OR variant_id = ANY (v_vars);
  UPDATE combo_items t
  SET quantity = t.quantity + (SELECT sum(c.quantity) FROM combo_items c JOIN pg_temp.merge_rows m ON m.id = c.id
                               WHERE m.grp = t.combo_id::text AND m.new_variant IS NOT DISTINCT FROM t.variant_id)
  WHERE t.product_id = p_target
    AND EXISTS (SELECT 1 FROM pg_temp.merge_rows m WHERE m.grp = t.combo_id::text AND m.new_variant IS NOT DISTINCT FROM t.variant_id);
  DELETE FROM combo_items s USING pg_temp.merge_rows m
  WHERE s.id = m.id
    AND EXISTS (SELECT 1 FROM combo_items t WHERE t.product_id = p_target AND t.combo_id::text = m.grp
                  AND t.variant_id IS NOT DISTINCT FROM m.new_variant);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE combo_items s SET product_id = p_target, variant_id = m.new_variant FROM pg_temp.merge_rows m WHERE s.id = m.id;
  v_moved := v_moved || jsonb_build_object('combo_items', (SELECT count(*) FROM pg_temp.merge_rows) - v_n,
                                           'combo_items_added_to_target', v_n);

  -- Saved by the same customer: one heart.
  DELETE FROM wishlist_items s
  WHERE s.product_id = p_source
    AND EXISTS (SELECT 1 FROM wishlist_items t WHERE t.product_id = p_target AND t.customer_id = s.customer_id);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('wishlist_items_kept_target', v_n);
  UPDATE wishlist_items SET product_id = p_target WHERE product_id = p_source;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('wishlist_items', v_n);

  -- "Combined from" notes point at the product that stays.
  UPDATE products
  SET combined_from_product_id = CASE WHEN id = p_target THEN NULL ELSE p_target END
  WHERE combined_from_product_id = p_source;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('products_combined_from', v_n);
  UPDATE product_variants SET source_product_id = p_target WHERE source_product_id = p_source AND product_id <> p_source;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('product_variants_source', v_n);

  -- Fix 93: photos. The kept product's photos stay first; the merged
  -- product's photos it does not have yet are added after them (so with
  -- none of its own, the first merged photo becomes its main photo). Each
  -- small "card" copy stays next to its photo (the photo itself when a
  -- product has no small copy for it, as the editor does).
  v_src_imgs := CASE WHEN cardinality(v_src.image_urls) > 0 THEN v_src.image_urls
                     WHEN COALESCE(v_src.image_url, '') <> '' THEN ARRAY[v_src.image_url]
                     ELSE '{}'::text[] END;
  v_tgt_imgs := CASE WHEN cardinality(v_tgt.image_urls) > 0 THEN v_tgt.image_urls
                     WHEN COALESCE(v_tgt.image_url, '') <> '' THEN ARRAY[v_tgt.image_url]
                     ELSE '{}'::text[] END;
  v_add_imgs := ARRAY(SELECT u FROM unnest(v_src_imgs) WITH ORDINALITY t(u, n)
                      WHERE NOT (u = ANY (v_tgt_imgs)) ORDER BY n);
  IF cardinality(v_add_imgs) > 0 THEN
    UPDATE products
    SET image_urls = v_tgt_imgs || v_add_imgs,
        image_url = (v_tgt_imgs || v_add_imgs)[1],
        image_urls_thumb =
          ARRAY(SELECT COALESCE(NULLIF(v_tgt.image_urls_thumb[n], ''), u)
                FROM unnest(v_tgt_imgs) WITH ORDINALITY t(u, n) ORDER BY n)
          || ARRAY(SELECT COALESCE(NULLIF(v_src.image_urls_thumb[array_position(v_src_imgs, u)], ''), u)
                   FROM unnest(v_add_imgs) WITH ORDINALITY t(u, n) ORDER BY n)
    WHERE id = p_target;
  END IF;
  v_moved := v_moved || jsonb_build_object('photos', cardinality(v_add_imgs));

  -- With Inventory mode On the target's stock is counted from its lots.
  IF v_mode_on THEN
    -- Fix 93: "sold without stock" lines that are now on the kept product
    -- are filled from its lots at once (earliest expiry first), the same
    -- way saving a lot fills them, and those sales take the lot's cost.
    v_open_ids := ARRAY(SELECT id FROM stock_shortfalls WHERE product_id = p_target AND status = 'open');
    IF cardinality(v_open_ids) > 0 THEN
      FOR v_lot IN
        SELECT li.lot_id
        FROM lot_items li JOIN lots l ON l.id = li.lot_id
        WHERE li.product_id = p_target AND li.qty_remaining > 0
        GROUP BY li.lot_id, l.lot_date, l.kind, l.code
        ORDER BY min(li.expiry_date) ASC NULLS LAST, l.lot_date ASC, (l.kind = 'opening') DESC, length(l.code), l.code
      LOOP
        EXIT WHEN NOT EXISTS (SELECT 1 FROM stock_shortfalls WHERE product_id = p_target AND status = 'open');
        v_filled := v_filled + inventory_fill_shortfalls(v_lot, p_target);
      END LOOP;
      FOR v_item IN
        SELECT DISTINCT order_item_id FROM stock_shortfalls WHERE id = ANY (v_open_ids) AND status = 'filled'
      LOOP
        PERFORM inventory_refresh_item_cost(v_item);
      END LOOP;
      SELECT COALESCE(jsonb_agg(jsonb_build_object('order_number', o.order_number, 'units', s.units, 'lot', l.code)
                                ORDER BY s.created_at, o.order_number), '[]'::jsonb)
      INTO v_filled_list
      FROM stock_shortfalls s
      JOIN orders o ON o.id = s.order_id
      LEFT JOIN lot_items li ON li.id = s.filled_lot_item_id
      LEFT JOIN lots l ON l.id = li.lot_id
      WHERE s.id = ANY (v_open_ids) AND s.status = 'filled';
    END IF;
    PERFORM inventory_sync_unit(p_target, NULL);
    PERFORM inventory_sync_unit(p_target, x) FROM unnest(v_tvars) x;
  END IF;
  v_moved := v_moved || jsonb_build_object('shortfall_units_filled', v_filled);

  -- The copy goes (its options with it). Nothing points at it any more.
  DELETE FROM products WHERE id = p_source;

  PERFORM set_config('app.activity_quiet', v_prev_quiet, true);
  PERFORM write_activity('product.merged', 'product', p_target::text, v_tgt.name,
    format('Merged "%s" into "%s": %s order lines, %s old sales, %s lot lines, %s wishlist saves, %s photos moved%s',
           v_src.name, v_tgt.name, v_moved ->> 'order_items', v_old_sales, v_moved ->> 'lot_items', v_moved ->> 'wishlist_items',
           cardinality(v_add_imgs),
           CASE WHEN v_filled > 0 THEN format('; %s not-in-stock units filled from lots', v_filled) ELSE '' END),
    jsonb_build_object('source_id', p_source, 'source_name', v_src.name, 'source_sku', v_src.sku,
                       'target_id', p_target, 'target_name', v_tgt.name,
                       'option_map', v_map, 'moved', v_moved, 'stock', v_stock, 'inventory_mode', v_mode_on,
                       'photos_added', to_jsonb(v_add_imgs), 'shortfalls_filled', v_filled_list));

  RETURN jsonb_build_object('moved', v_moved, 'stock', v_stock, 'filled', v_filled_list);
END;
$function$;

REVOKE ALL ON FUNCTION admin_merge_products(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin_merge_products(uuid, uuid, jsonb) TO authenticated;

COMMIT;

-- Check (read only): both lines are true once this has run.
-- SELECT pg_get_functiondef('admin_merge_products(uuid,uuid,jsonb)'::regprocedure) LIKE '%Fix 93%' AS merge_updated,
--        to_regprocedure('inventory_fill_shortfalls(uuid,uuid)') IS NOT NULL AS fill_for_one_product;
