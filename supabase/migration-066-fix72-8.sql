-- Fix 72.8: merge two products into one. The Kaarbar import made a second,
-- hidden copy of some products (no photo, ৳0) that carries old sales; this
-- joins such a copy (the source) into the real shop product (the target)
-- without losing any history, then deletes the copy.
--
-- What points at a product or option (checked on the live database,
-- 30 Nov 2026) and what the merge does with it:
--   order_items          product_id, variant_id     moved (names, prices kept)
--   kaarbar_items        product_id, variant_id     moved (old sales follow)
--   kaarbar_items        made_product_id            cleared (the copy is gone)
--   lot_items            product_id, variant_id     moved (Inventory mode re-counts)
--   stock_shortfalls     product_id, variant_id     moved
--   stock_counts         product_id, variant_id     moved
--   stock_write_offs     product_id, variant_id     moved
--   stock_count_plans    product_id, variant_id     moved (target's row kept on a clash)
--   product_buying_prices product_id, variant_id    moved (target's row kept on a clash)
--   campaign_items       product_id, variant_id     moved (target's row kept on a clash)
--   combo_items          product_id, variant_id     moved (same combo: quantities added)
--   wishlist_items       product_id                 moved (one row per customer)
--   products             combined_from_product_id   pointed at the target
--   product_variants     source_product_id          pointed at the target
-- Rows keyed by an order line or a lot line (order_item_costs,
-- order_item_lots, stock_movements, cost_adjustments, ...) need nothing:
-- the line itself stays the same row.
--
-- No order total, price, payment, profit figure or Steadfast row changes.
-- A lot or write-off dated in a locked month is refused by the month lock
-- (nothing is merged then).
--
-- Safe to run more than once. Runs as one transaction.

BEGIN;

-- What would move from p_source (counted per table). Super Admin only;
-- NULL when either product does not exist (the admin page also asks this
-- with two empty ids to see whether this SQL has been run).
CREATE OR REPLACE FUNCTION admin_merge_products_preview(p_source uuid, p_target uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_vars uuid[];
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can merge products.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM products WHERE id = p_source) OR NOT EXISTS (SELECT 1 FROM products WHERE id = p_target) THEN
    RETURN NULL;
  END IF;
  v_vars := ARRAY(SELECT id FROM product_variants WHERE product_id = p_source);
  RETURN jsonb_build_object(
    'order_lines', (SELECT count(*) FROM order_items WHERE product_id = p_source OR variant_id = ANY (v_vars)),
    'old_sales', (SELECT count(*) FROM kaarbar_bill_lines l JOIN kaarbar_items i ON i.id = l.item_id
                  WHERE i.product_id = p_source OR i.variant_id = ANY (v_vars)),
    'kaarbar_items', (SELECT count(*) FROM kaarbar_items WHERE product_id = p_source OR variant_id = ANY (v_vars) OR made_product_id = p_source),
    'lots', (SELECT count(*) FROM lot_items WHERE product_id = p_source OR variant_id = ANY (v_vars)),
    'stock', COALESCE((SELECT stock_quantity FROM products WHERE id = p_source), 0)
             + COALESCE((SELECT sum(COALESCE(stock_quantity, 0)) FROM product_variants WHERE product_id = p_source), 0),
    'wishlist', (SELECT count(*) FROM wishlist_items WHERE product_id = p_source),
    'buying_prices', (SELECT count(*) FROM product_buying_prices WHERE product_id = p_source OR variant_id = ANY (v_vars)),
    'combos', (SELECT count(*) FROM combo_items WHERE product_id = p_source OR variant_id = ANY (v_vars)),
    'campaigns', (SELECT count(*) FROM campaign_items WHERE product_id = p_source OR variant_id = ANY (v_vars)),
    'stock_counts', (SELECT count(*) FROM stock_counts WHERE product_id = p_source OR variant_id = ANY (v_vars))
                    + (SELECT count(*) FROM stock_count_plans WHERE product_id = p_source OR variant_id = ANY (v_vars)),
    'write_offs', (SELECT count(*) FROM stock_write_offs WHERE product_id = p_source OR variant_id = ANY (v_vars)),
    'shortfalls', (SELECT count(*) FROM stock_shortfalls WHERE product_id = p_source OR variant_id = ANY (v_vars))
  );
END;
$$;

REVOKE ALL ON FUNCTION admin_merge_products_preview(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin_merge_products_preview(uuid, uuid) TO authenticated;

-- Merges p_source into p_target and deletes p_source. p_option_map:
-- { "<source option id>": "<target option id>" } for every option of the
-- source; "none" stands for "no option" on either side (the source's own
-- rows when it has no options; the target itself when it has none).
CREATE OR REPLACE FUNCTION admin_merge_products(p_source uuid, p_target uuid, p_option_map jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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

  -- With Inventory mode On the target's stock is counted from its lots.
  IF v_mode_on THEN
    PERFORM inventory_sync_unit(p_target, NULL);
    PERFORM inventory_sync_unit(p_target, x) FROM unnest(v_tvars) x;
  END IF;

  -- The copy goes (its options with it). Nothing points at it any more.
  DELETE FROM products WHERE id = p_source;

  PERFORM set_config('app.activity_quiet', v_prev_quiet, true);
  PERFORM write_activity('product.merged', 'product', p_target::text, v_tgt.name,
    format('Merged "%s" into "%s": %s order lines, %s old sales, %s lot lines, %s wishlist saves moved',
           v_src.name, v_tgt.name, v_moved ->> 'order_items', v_old_sales, v_moved ->> 'lot_items', v_moved ->> 'wishlist_items'),
    jsonb_build_object('source_id', p_source, 'source_name', v_src.name, 'source_sku', v_src.sku,
                       'target_id', p_target, 'target_name', v_tgt.name,
                       'option_map', v_map, 'moved', v_moved, 'stock', v_stock, 'inventory_mode', v_mode_on));

  RETURN jsonb_build_object('moved', v_moved, 'stock', v_stock);
END;
$$;

REVOKE ALL ON FUNCTION admin_merge_products(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin_merge_products(uuid, uuid, jsonb) TO authenticated;

COMMIT;
