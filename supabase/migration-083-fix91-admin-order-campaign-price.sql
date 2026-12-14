-- Fix 91: admin "New order" saved the regular price instead of the campaign
-- price.
--
-- The New order screen shows a product in a live campaign at its campaign
-- price. When a line kept the price the screen offered, the screen sent no
-- price at all, and admin_create_order() then used the product's regular
-- price (offer price, else retail). So the saved order cost more than the
-- screen said (NM-10176: screen ৳1,860, saved ৳2,069).
--
-- The screen now always sends the Super Admin's line price. This migration
-- makes the database's own price (used when no price is sent, e.g. by a
-- moderator, who cannot change prices) the live campaign's sale price too,
-- with campaign_sale_price(), the same rule checkout uses.
--
-- Nothing else in the function changes: bundles, promo codes, the advance
-- discount, stock from lots and order_item_costs are untouched. Website
-- checkout (place_order_core) is not touched at all.
--
-- Safe to run more than once. Undo: migration-083-fix91-admin-order-campaign-price-undo.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.admin_create_order(p_source text, p_items jsonb, p_full_name text, p_phone text, p_division text, p_district text, p_thana text, p_address_line text, p_delivery_zone text, p_delivery_fee numeric, p_order_discount numeric DEFAULT 0, p_discount_reason text DEFAULT NULL::text, p_discount_note text DEFAULT NULL::text, p_payment_method text DEFAULT 'cod'::text, p_bkash_trx_id text DEFAULT NULL::text, p_bkash_sender text DEFAULT NULL::text, p_linked_customer_id uuid DEFAULT NULL::uuid, p_mark_delivered boolean DEFAULT false, p_admin_note text DEFAULT NULL::text, p_allow_negative_stock boolean DEFAULT false)
 RETURNS TABLE(order_id uuid, order_number text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_item             jsonb;
  v_product_id       uuid;
  v_variant_id       uuid;
  v_quantity         integer;
  v_sold_price_in    numeric(10,2);
  v_list_price       numeric(10,2);
  v_unit_price       numeric(10,2);
  v_product_name     text;
  v_variant_label    text;
  v_image_url        text;
  v_is_active        boolean;
  v_stock_quantity   integer;
  v_region           text;
  v_size             text;
  v_reason           text;
  v_reason_note      text;
  v_subtotal         numeric(10,2) := 0;
  v_list_value       numeric(10,2) := 0;
  v_free_value       numeric(10,2) := 0;
  v_delivery_fee     numeric(10,2);
  v_discount         numeric(10,2);
  v_total            numeric(10,2);
  v_order_id         uuid;
  v_order_number     text;
  v_item_count       integer := 0;
  v_warnings         jsonb := '[]'::jsonb;
  v_payment_status   text;
  v_initial_status   text;
  v_is_admin         boolean := is_admin();
  v_sold_unit        text;
  v_pack             integer;
  v_mode_on          boolean := inventory_mode_on();
  v_line             record;
  v_have             integer;
  v_take             integer;
  v_retail           numeric(10,2);
  v_offer            numeric(10,2);
  v_campaign_price   numeric(10,2);
BEGIN
  IF NOT staff_can('create_orders') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;

  IF p_source NOT IN ('web', 'facebook', 'whatsapp', 'phone', 'shop', 'family', 'other') THEN
    RAISE EXCEPTION 'Invalid order source.';
  END IF;
  IF p_delivery_zone NOT IN ('inside_dhaka', 'outside_dhaka', 'hand_delivered') THEN
    RAISE EXCEPTION 'Invalid delivery zone.';
  END IF;
  IF p_payment_method NOT IN ('cod', 'bkash', 'cash', 'due') THEN
    RAISE EXCEPTION 'Invalid payment method.';
  END IF;
  IF p_full_name IS NULL OR trim(p_full_name) = '' THEN
    RAISE EXCEPTION 'Customer name is required.';
  END IF;
  IF p_address_line IS NULL OR trim(p_address_line) = '' THEN
    RAISE EXCEPTION 'Delivery address is required.';
  END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Add at least one item.';
  END IF;
  IF NOT v_is_admin AND COALESCE(p_order_discount, 0) <> 0 THEN
    RAISE EXCEPTION 'Only the Super Admin can give a discount.';
  END IF;

  v_delivery_fee := CASE WHEN p_delivery_zone = 'hand_delivered' THEN 0
                          ELSE GREATEST(COALESCE(p_delivery_fee, 0), 0) END;
  v_discount := GREATEST(COALESCE(p_order_discount, 0), 0);

  CREATE TEMP TABLE IF NOT EXISTS _admin_order_lines (
    product_id        uuid,
    variant_id        uuid,
    product_name      text,
    variant_label     text,
    image_url         text,
    list_price        numeric(10,2),
    unit_price        numeric(10,2),
    quantity          integer,
    line_total        numeric(10,2),
    reason            text,
    reason_note       text,
    is_tracked_stock  boolean,
    stock_available   integer,
    sold_unit         text,
    units             integer
  ) ON COMMIT DROP;
  TRUNCATE _admin_order_lines;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_item_count := v_item_count + 1;
    v_product_id := (v_item->>'product_id')::uuid;
    v_variant_id := NULLIF(v_item->>'variant_id', '')::uuid;
    v_quantity   := (v_item->>'quantity')::integer;
    v_sold_price_in := NULLIF(v_item->>'sold_price', '')::numeric;
    v_reason      := NULLIF(trim(COALESCE(v_item->>'reason', '')), '');
    v_reason_note := NULLIF(trim(COALESCE(v_item->>'reason_note', '')), '');
    -- Batch 39: 'pcs' / 'ml' / 'g' = sold in loose units, quantity = units.
    v_sold_unit   := NULLIF(trim(COALESCE(v_item->>'sold_unit', '')), '');

    IF v_reason IS NOT NULL AND v_reason NOT IN
      ('family', 'gift', 'free_sample', 'personal_use', 'promotion', 'other') THEN
      v_reason := 'other';
    END IF;

    IF v_product_id IS NULL OR v_quantity IS NULL OR v_quantity <= 0 THEN
      RAISE EXCEPTION 'Invalid item at position %.', v_item_count;
    END IF;

    IF v_variant_id IS NOT NULL THEN
      SELECT
        CASE WHEN pv.offer_price IS NOT NULL AND pv.offer_price < pv.retail_price
             THEN pv.offer_price ELSE pv.retail_price END,
        pv.stock_quantity, pv.region, pv.size,
        COALESCE(pv.image_url, p.image_url), p.name, p.is_active,
        pv.retail_price, pv.offer_price
      INTO v_list_price, v_stock_quantity, v_region, v_size,
           v_image_url, v_product_name, v_is_active,
           v_retail, v_offer
      FROM product_variants pv
      JOIN products p ON p.id = pv.product_id
      WHERE pv.id = v_variant_id AND pv.product_id = v_product_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'One of the chosen items no longer exists.';
      END IF;
      v_variant_label := NULLIF(trim(both ' ' from concat_ws(' · ', NULLIF(v_region, ''), NULLIF(v_size, ''))), '');
    ELSE
      SELECT
        CASE WHEN p.offer_price IS NOT NULL AND p.offer_price < p.retail_price
             THEN p.offer_price ELSE p.retail_price END,
        p.stock_quantity, p.image_url, p.name, p.is_active,
        p.retail_price, p.offer_price
      INTO v_list_price, v_stock_quantity, v_image_url, v_product_name, v_is_active,
           v_retail, v_offer
      FROM products p
      WHERE p.id = v_product_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'One of the chosen items no longer exists.';
      END IF;
      v_variant_label := NULL;
    END IF;

    IF NOT v_is_active THEN
      RAISE EXCEPTION '"%" is not active — reactivate it first if you really want to sell it.', v_product_name;
    END IF;

    -- Fix 91: a live campaign's sale price is the price, the same one the
    -- New order screen shows and checkout charges (campaign_sale_price).
    -- Before, this used the regular price, so an order saved without a
    -- typed price got the regular price instead of the campaign price.
    SELECT s.price INTO v_campaign_price
    FROM campaign_sale_price(v_product_id, v_variant_id, v_retail, v_offer) s;
    IF v_campaign_price IS NOT NULL THEN
      v_list_price := v_campaign_price;
    END IF;

    v_pack := inventory_pack_size(v_product_id, v_variant_id);
    IF v_sold_unit IS NOT NULL THEN
      IF v_pack <= 1 THEN
        RAISE EXCEPTION '"%" is sold in whole packs only (its pack size is 1).', v_product_name;
      END IF;
      v_sold_unit := inventory_stock_unit(v_product_id, v_variant_id);
      -- The list price of one unit.
      v_list_price := round(v_list_price / v_pack, 2);
    END IF;

    IF NOT v_is_admin AND v_sold_price_in IS NOT NULL AND v_sold_price_in <> v_list_price THEN
      RAISE EXCEPTION 'Only the Super Admin can change prices.';
    END IF;

    v_unit_price := COALESCE(v_sold_price_in, v_list_price);
    IF v_unit_price < 0 THEN
      RAISE EXCEPTION 'Price cannot be negative.';
    END IF;
    IF v_unit_price < v_list_price AND v_reason IS NULL THEN
      v_reason := 'other';
    END IF;

    -- While On the check is in units, for all lines together (below).
    IF NOT v_mode_on AND v_sold_unit IS NULL AND v_stock_quantity IS NOT NULL AND v_stock_quantity < v_quantity THEN
      v_warnings := v_warnings || jsonb_build_object(
        'product_name', v_product_name,
        'variant_label', v_variant_label,
        'available', v_stock_quantity,
        'requested', v_quantity
      );
    END IF;

    INSERT INTO _admin_order_lines (
      product_id, variant_id, product_name, variant_label, image_url,
      list_price, unit_price, quantity, line_total, reason, reason_note,
      is_tracked_stock, stock_available, sold_unit, units
    ) VALUES (
      v_product_id, v_variant_id, v_product_name, v_variant_label, v_image_url,
      v_list_price, v_unit_price, v_quantity, v_unit_price * v_quantity, v_reason, v_reason_note,
      (v_stock_quantity IS NOT NULL AND v_sold_unit IS NULL), v_stock_quantity, v_sold_unit,
      v_quantity * CASE WHEN v_sold_unit IS NULL THEN v_pack ELSE 1 END
    );

    v_subtotal   := v_subtotal + (v_unit_price * v_quantity);
    v_list_value := v_list_value + (v_list_price * v_quantity);
    IF v_unit_price = 0 THEN
      v_free_value := v_free_value + (v_list_price * v_quantity);
    END IF;
  END LOOP;

  -- Batch 39: while Inventory mode is On, units in lots (all lines of the
  -- same product / option together).
  IF v_mode_on THEN
    SELECT v_warnings || COALESCE(jsonb_agg(jsonb_build_object(
             'product_name', w.product_name, 'variant_label', w.variant_label,
             'available', w.available, 'requested', w.requested, 'unit', w.unit)), '[]'::jsonb)
    INTO v_warnings
    FROM (
      SELECT min(l.product_name) AS product_name, min(l.variant_label) AS variant_label,
             sum(l.units) AS requested,
             inventory_units_left(l.product_id, l.variant_id) AS available,
             inventory_stock_unit(l.product_id, l.variant_id) AS unit
      FROM _admin_order_lines l
      GROUP BY l.product_id, l.variant_id
    ) w
    WHERE w.requested > w.available;
  END IF;

  IF jsonb_array_length(v_warnings) > 0 AND NOT p_allow_negative_stock THEN
    RAISE EXCEPTION 'STOCK_WARNING:%', v_warnings::text;
  END IF;

  v_total := GREATEST(v_subtotal + v_delivery_fee - v_discount, 0);

  v_payment_status := CASE
    WHEN p_payment_method = 'cash' THEN 'paid'
    WHEN p_payment_method = 'bkash' AND p_bkash_trx_id IS NOT NULL AND trim(p_bkash_trx_id) <> '' THEN 'paid'
    WHEN p_payment_method = 'bkash' THEN 'pending_verification'
    ELSE 'unpaid'
  END;

  v_initial_status := CASE WHEN p_mark_delivered THEN 'delivered' ELSE 'confirmed' END;

  INSERT INTO orders (
    order_number, customer_id, source, customer_name, customer_phone,
    division, district, thana, address_line,
    delivery_zone, delivery_fee, subtotal, discount, discount_reason, discount_note,
    list_value, free_value, total,
    payment_method, bkash_trx_id, bkash_sender, payment_status,
    status, admin_note
  ) VALUES (
    next_order_number(), p_linked_customer_id, p_source, trim(p_full_name), COALESCE(p_phone, ''),
    COALESCE(p_division, ''), COALESCE(p_district, ''), COALESCE(p_thana, ''), trim(p_address_line),
    p_delivery_zone, v_delivery_fee, v_subtotal, v_discount,
    NULLIF(trim(COALESCE(p_discount_reason, '')), ''), NULLIF(trim(COALESCE(p_discount_note, '')), ''),
    v_list_value, v_free_value, v_total,
    p_payment_method, NULLIF(trim(COALESCE(p_bkash_trx_id, '')), ''), NULLIF(trim(COALESCE(p_bkash_sender, '')), ''),
    v_payment_status,
    v_initial_status, NULLIF(trim(COALESCE(p_admin_note, '')), '')
  )
  RETURNING id, orders.order_number INTO v_order_id, v_order_number;

  -- Batch 39: the order_items trigger takes the units from lots (while On).
  -- Short: STOCK_WARNING (the screen asks), or recorded as "sold without
  -- stock" after the admin said "sell anyway".
  PERFORM set_config('inventory.short_warn', 'on', true);
  PERFORM set_config('inventory.short_ok', CASE WHEN p_allow_negative_stock THEN 'on' ELSE '' END, true);
  INSERT INTO order_items (
    order_id, product_id, variant_id, product_name, variant_label, image_url,
    list_price, unit_price, quantity, line_total, reason, reason_note, sold_unit
  )
  SELECT
    v_order_id, product_id, variant_id, product_name, variant_label, image_url,
    list_price, unit_price, quantity, line_total, reason, reason_note, sold_unit
  FROM _admin_order_lines;
  PERFORM set_config('inventory.short_warn', '', true);
  PERFORM set_config('inventory.short_ok', '', true);

  PERFORM set_config('app.order_stock_change', 'on', true);
  IF v_mode_on THEN
    UPDATE product_variants pv SET stock_quantity = pv.stock_quantity - l.quantity
      FROM _admin_order_lines l
      WHERE l.variant_id IS NOT NULL AND l.is_tracked_stock AND pv.id = l.variant_id;
    UPDATE products p SET stock_quantity = p.stock_quantity - l.quantity
      FROM _admin_order_lines l
      WHERE l.variant_id IS NULL AND l.is_tracked_stock AND p.id = l.product_id;
  ELSE
    -- Fix 72.11: Off — the stock number goes down only by what it covers
    -- (it can never go below 0, so "Sell anyway" used to fail here). The
    -- rest is bought after the order (Shopping list), like checkout.
    FOR v_line IN
      SELECT oi.id, oi.product_id, oi.variant_id, oi.quantity
      FROM order_items oi
      WHERE oi.order_id = v_order_id AND oi.sold_unit IS NULL AND oi.product_id IS NOT NULL
      ORDER BY oi.id
    LOOP
      IF v_line.variant_id IS NOT NULL THEN
        SELECT stock_quantity INTO v_have FROM product_variants WHERE id = v_line.variant_id FOR UPDATE;
      ELSE
        SELECT stock_quantity INTO v_have FROM products WHERE id = v_line.product_id FOR UPDATE;
      END IF;
      CONTINUE WHEN v_have IS NULL;
      v_take := LEAST(v_line.quantity, GREATEST(v_have, 0));
      IF v_line.variant_id IS NOT NULL THEN
        UPDATE product_variants SET stock_quantity = stock_quantity - v_take WHERE id = v_line.variant_id;
      ELSE
        UPDATE products SET stock_quantity = stock_quantity - v_take WHERE id = v_line.product_id;
      END IF;
      IF v_take < v_line.quantity THEN
        INSERT INTO order_item_unstocked (order_item_id, qty) VALUES (v_line.id, v_line.quantity - v_take)
        ON CONFLICT (order_item_id) DO UPDATE SET qty = EXCLUDED.qty;
        UPDATE order_items
        SET pre_inventory_units = v_take * inventory_pack_size(v_line.product_id, v_line.variant_id)
        WHERE id = v_line.id;
      END IF;
    END LOOP;
  END IF;
  PERFORM set_config('app.order_stock_change', 'off', true);

  INSERT INTO order_status_history (order_id, old_status, new_status, changed_by, note)
  VALUES (
    v_order_id, NULL, v_initial_status, auth.uid(),
    format('Entered manually — source: %s', p_source)
  );

  RETURN QUERY SELECT v_order_id, v_order_number;
END;
$function$;

COMMIT;
