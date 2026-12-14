-- Fix 92: Edit order saved an ADDED product at the regular price instead of
-- the campaign price.
--
-- The Edit order screen shows a product in a live campaign at its campaign
-- price. When an added line kept the price the screen offered, the screen
-- sent no price, and admin_edit_order() then used the product's regular price
-- (offer price, else retail). NM-10166: ILLIYOON came in at ৳749 instead of
-- ৳740.
--
-- The screen now always sends the Super Admin's price for an added line. This
-- migration makes the database's own price for an added line (used when no
-- price is sent, e.g. by a moderator, who cannot change prices) the live
-- campaign's sale price, with campaign_sale_price(), the same rule checkout
-- and admin_create_order (Fix 91) use.
--
-- Lines already on the order are not touched: they keep their saved price
-- (a price is changed only when the Super Admin types a new one).
-- Nothing else in the function changes: bundles, promo codes, the advance
-- discount, stock from lots, order_item_costs and the wallet are untouched.
--
-- Safe to run more than once. Undo: migration-085-fix92-edit-order-campaign-price-undo.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.admin_edit_order(p_order_id uuid, p_changes jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_is_admin     boolean := is_admin();
  v_order        orders%ROWTYPE;
  v_notes        text[] := '{}';
  v_courier      text[] := '{}';
  v_moves_stock  boolean;
  v_booked       boolean;
  v_name         text;
  v_phone        text;
  v_alt          text;
  v_division     text;
  v_district     text;
  v_thana        text;
  v_address      text;
  v_cnote        text;
  v_fee          numeric(10,2);
  v_discount     numeric(10,2);
  v_dnote        text;
  v_item         jsonb;
  v_old          order_items%ROWTYPE;
  v_keep         uuid[];
  v_qty          integer;
  v_price        numeric(10,2);
  v_product_id   uuid;
  v_variant_id   uuid;
  v_list         numeric(10,2);
  v_pname        text;
  v_vlabel       text;
  v_image        text;
  v_active       boolean;
  v_region       text;
  v_size         text;
  v_label        text;
  v_subtotal     numeric(10,2);
  v_list_value   numeric(10,2);
  v_free         numeric(10,2);
  v_total        numeric(10,2);
  v_note         text;
  v_outdated     text[];
  v_sold_unit    text;
  v_pack         integer;
  v_retail       numeric(10,2);
  v_offer        numeric(10,2);
  v_campaign     numeric(10,2);
BEGIN
  IF NOT staff_can('edit_orders') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF p_changes IS NULL OR jsonb_typeof(p_changes) <> 'object' THEN
    RAISE EXCEPTION 'Nothing to change.';
  END IF;

  SELECT * INTO v_order FROM orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;

  v_moves_stock := v_order.status <> 'cancelled' AND NOT v_order.stock_released;
  v_booked := v_order.steadfast_consignment_id IS NOT NULL
    AND v_order.status NOT IN ('delivered', 'cancelled')
    AND COALESCE(v_order.steadfast_status, '') NOT IN ('delivered', 'partial_delivered', 'cancelled');

  -- ---------- customer and address ----------
  v_name := CASE WHEN p_changes ? 'customer_name' THEN trim(COALESCE(p_changes ->> 'customer_name', '')) ELSE v_order.customer_name END;
  v_phone := CASE WHEN p_changes ? 'customer_phone' THEN trim(COALESCE(p_changes ->> 'customer_phone', '')) ELSE v_order.customer_phone END;
  v_alt := CASE WHEN p_changes ? 'alt_phone' THEN NULLIF(trim(COALESCE(p_changes ->> 'alt_phone', '')), '') ELSE v_order.alt_phone END;
  v_division := CASE WHEN p_changes ? 'division' THEN trim(COALESCE(p_changes ->> 'division', '')) ELSE v_order.division END;
  v_district := CASE WHEN p_changes ? 'district' THEN trim(COALESCE(p_changes ->> 'district', '')) ELSE v_order.district END;
  v_thana := CASE WHEN p_changes ? 'thana' THEN trim(COALESCE(p_changes ->> 'thana', '')) ELSE v_order.thana END;
  v_address := CASE WHEN p_changes ? 'address_line' THEN trim(COALESCE(p_changes ->> 'address_line', '')) ELSE v_order.address_line END;
  v_cnote := CASE WHEN p_changes ? 'courier_note' THEN NULLIF(trim(COALESCE(p_changes ->> 'courier_note', '')), '') ELSE v_order.courier_note END;

  IF v_name = '' THEN
    RAISE EXCEPTION 'Customer name is required.';
  END IF;
  IF v_address = '' THEN
    RAISE EXCEPTION 'Delivery address is required.';
  END IF;

  IF v_name IS DISTINCT FROM v_order.customer_name THEN
    v_notes := v_notes || format('Name %s → %s', v_order.customer_name, v_name);
    v_courier := v_courier || 'Name'::text;
  END IF;
  IF v_phone IS DISTINCT FROM v_order.customer_phone THEN
    v_notes := v_notes || format('Phone %s → %s', COALESCE(NULLIF(v_order.customer_phone, ''), '(none)'), COALESCE(NULLIF(v_phone, ''), '(none)'));
    v_courier := v_courier || 'Phone'::text;
  END IF;
  IF v_alt IS DISTINCT FROM v_order.alt_phone THEN
    v_notes := v_notes || format('Alternative phone %s → %s', COALESCE(v_order.alt_phone, '(none)'), COALESCE(v_alt, '(none)'));
    v_courier := v_courier || 'Alternative phone'::text;
  END IF;
  IF v_division IS DISTINCT FROM v_order.division OR v_district IS DISTINCT FROM v_order.district
     OR v_thana IS DISTINCT FROM v_order.thana OR v_address IS DISTINCT FROM v_order.address_line THEN
    v_notes := v_notes || format('Address %s → %s',
      concat_ws(', ', NULLIF(v_order.address_line, ''), NULLIF(v_order.thana, ''), NULLIF(v_order.district, '')),
      concat_ws(', ', NULLIF(v_address, ''), NULLIF(v_thana, ''), NULLIF(v_district, '')));
    v_courier := v_courier || 'Address'::text;
  END IF;
  IF v_cnote IS DISTINCT FROM v_order.courier_note THEN
    v_notes := v_notes || format('Courier note %s → %s', COALESCE(v_order.courier_note, '(none)'), COALESCE(v_cnote, '(none)'));
    v_courier := v_courier || 'Note'::text;
  END IF;

  -- ---------- delivery fee and discount ----------
  v_fee := v_order.delivery_fee;
  IF p_changes ? 'delivery_fee' THEN
    v_fee := round(NULLIF(p_changes ->> 'delivery_fee', '')::numeric, 2);
    IF v_fee IS NULL OR v_fee < 0 THEN
      RAISE EXCEPTION 'Delivery fee must be 0 or more.';
    END IF;
  END IF;

  v_discount := v_order.discount;
  v_dnote := v_order.discount_note;
  IF p_changes ? 'discount' THEN
    v_discount := round(COALESCE(NULLIF(p_changes ->> 'discount', '')::numeric, 0), 2);
    IF v_discount < 0 THEN
      RAISE EXCEPTION 'Discount must be 0 or more.';
    END IF;
  END IF;
  IF p_changes ? 'discount_note' THEN
    v_dnote := NULLIF(trim(COALESCE(p_changes ->> 'discount_note', '')), '');
  END IF;
  IF NOT v_is_admin AND (v_discount IS DISTINCT FROM v_order.discount OR v_dnote IS DISTINCT FROM v_order.discount_note) THEN
    RAISE EXCEPTION 'Only the Super Admin can change the discount.';
  END IF;

  -- ---------- items ----------
  IF p_changes ? 'items' THEN
    IF jsonb_typeof(p_changes -> 'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p_changes -> 'items') = 0 THEN
      RAISE EXCEPTION 'An order needs at least one item.';
    END IF;

    SELECT COALESCE(array_agg((e ->> 'id')::uuid), '{}'::uuid[]) INTO v_keep
    FROM jsonb_array_elements(p_changes -> 'items') e
    WHERE NULLIF(e ->> 'id', '') IS NOT NULL;

    PERFORM set_config('app.order_stock_change', 'on', true);
    -- Batch 39: while On the order_items triggers take / give back units in
    -- lots. Short: STOCK_WARNING (the screen asks "sell anyway?") unless
    -- the admin already said yes (allow_short).
    PERFORM set_config('inventory.short_warn', 'on', true);
    PERFORM set_config('inventory.short_ok',
      CASE WHEN COALESCE((p_changes ->> 'allow_short')::boolean, false) THEN 'on' ELSE '' END, true);

    -- Lines left out: removed, their stock put back.
    FOR v_old IN SELECT * FROM order_items WHERE order_id = p_order_id AND NOT (id = ANY (v_keep)) LOOP
      v_label := v_old.product_name || COALESCE(' (' || v_old.variant_label || ')', '');
      IF v_moves_stock AND v_old.sold_unit IS NULL THEN
        PERFORM order_edit_stock(v_old.product_id, v_old.variant_id, v_old.quantity - order_item_unstocked_qty(v_old.id), v_label);
      END IF;
      DELETE FROM order_items WHERE id = v_old.id;
      v_notes := v_notes || format('Removed %s ×%s%s', v_label, v_old.quantity, COALESCE(' ' || v_old.sold_unit, ''));
    END LOOP;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_changes -> 'items') LOOP
      v_qty := NULLIF(v_item ->> 'quantity', '')::integer;
      IF v_qty IS NULL OR v_qty <= 0 THEN
        RAISE EXCEPTION 'Quantity must be 1 or more.';
      END IF;
      v_price := round(NULLIF(v_item ->> 'unit_price', '')::numeric, 2);
      IF v_price IS NOT NULL AND v_price < 0 THEN
        RAISE EXCEPTION 'Price must be 0 or more.';
      END IF;

      IF NULLIF(v_item ->> 'id', '') IS NOT NULL THEN
        SELECT * INTO v_old FROM order_items WHERE id = (v_item ->> 'id')::uuid AND order_id = p_order_id;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'One of the items is no longer on this order. Close the sheet and try again.';
        END IF;
        v_label := v_old.product_name || COALESCE(' (' || v_old.variant_label || ')', '');
        IF v_qty <> v_old.quantity THEN
          IF v_moves_stock AND v_old.sold_unit IS NULL THEN
            PERFORM order_edit_line_stock(v_old.id, v_qty, v_label);
          END IF;
          v_notes := v_notes || format('Quantity of %s %s → %s%s', v_label, v_old.quantity, v_qty, COALESCE(' ' || v_old.sold_unit, ''));
        END IF;
        v_price := COALESCE(v_price, v_old.unit_price);
        IF v_price <> v_old.unit_price THEN
          IF NOT v_is_admin THEN
            RAISE EXCEPTION 'Only the Super Admin can change prices.';
          END IF;
          v_notes := v_notes || format('Price of %s %s → %s', v_label, taka_text(v_old.unit_price), taka_text(v_price));
        END IF;
        UPDATE order_items SET
          quantity = v_qty,
          unit_price = v_price,
          line_total = v_price * v_qty,
          reason = CASE WHEN v_price < list_price THEN COALESCE(reason, 'other') ELSE NULL END
        WHERE id = v_old.id;
      ELSE
        v_product_id := NULLIF(v_item ->> 'product_id', '')::uuid;
        v_variant_id := NULLIF(v_item ->> 'variant_id', '')::uuid;
        IF v_product_id IS NULL THEN
          RAISE EXCEPTION 'Choose a product for the new item.';
        END IF;
        IF v_variant_id IS NOT NULL THEN
          SELECT
            CASE WHEN pv.offer_price IS NOT NULL AND pv.offer_price < pv.retail_price THEN pv.offer_price ELSE pv.retail_price END,
            pv.region, pv.size, COALESCE(pv.image_url, p.image_url), p.name, p.is_active,
            pv.retail_price, pv.offer_price
          INTO v_list, v_region, v_size, v_image, v_pname, v_active, v_retail, v_offer
          FROM product_variants pv JOIN products p ON p.id = pv.product_id
          WHERE pv.id = v_variant_id AND pv.product_id = v_product_id;
          IF NOT FOUND THEN
            RAISE EXCEPTION 'That product option no longer exists.';
          END IF;
          v_vlabel := NULLIF(trim(both ' ' from concat_ws(' · ', NULLIF(v_region, ''), NULLIF(v_size, ''))), '');
        ELSE
          SELECT
            CASE WHEN p.offer_price IS NOT NULL AND p.offer_price < p.retail_price THEN p.offer_price ELSE p.retail_price END,
            p.image_url, p.name, p.is_active, p.retail_price, p.offer_price
          INTO v_list, v_image, v_pname, v_active, v_retail, v_offer
          FROM products p WHERE p.id = v_product_id;
          IF NOT FOUND THEN
            RAISE EXCEPTION 'That product no longer exists.';
          END IF;
          v_vlabel := NULL;
        END IF;
        IF NOT v_active THEN
          RAISE EXCEPTION '"%" is not active — reactivate it first if you really want to sell it.', v_pname;
        END IF;
        -- Fix 92: a live campaign's sale price is the price of an ADDED line,
        -- the same one the Edit order screen shows and checkout charges
        -- (campaign_sale_price). Before, an added line with no typed price got
        -- the regular price. Lines already on the order are never re-priced.
        v_campaign := NULL;
        SELECT s.price INTO v_campaign
        FROM campaign_sale_price(v_product_id, v_variant_id, v_retail, v_offer) s;
        IF v_campaign IS NOT NULL THEN
          v_list := v_campaign;
        END IF;
        -- Batch 39: 'pcs' / 'ml' / 'g' = a new line sold in loose units.
        v_sold_unit := NULLIF(trim(COALESCE(v_item ->> 'sold_unit', '')), '');
        v_pack := inventory_pack_size(v_product_id, v_variant_id);
        IF v_sold_unit IS NOT NULL THEN
          IF v_pack <= 1 THEN
            RAISE EXCEPTION '"%" is sold in whole packs only (its pack size is 1).', v_pname;
          END IF;
          v_sold_unit := inventory_stock_unit(v_product_id, v_variant_id);
          v_list := round(v_list / v_pack, 2);
        END IF;
        v_price := COALESCE(v_price, v_list);
        IF v_price <> v_list AND NOT v_is_admin THEN
          RAISE EXCEPTION 'Only the Super Admin can change prices.';
        END IF;
        v_label := v_pname || COALESCE(' (' || v_vlabel || ')', '');
        IF v_moves_stock AND v_sold_unit IS NULL THEN
          PERFORM order_edit_stock(v_product_id, v_variant_id, -v_qty, v_label);
        END IF;
        INSERT INTO order_items (
          order_id, product_id, variant_id, product_name, variant_label, image_url,
          list_price, unit_price, quantity, line_total, reason, sold_unit
        ) VALUES (
          p_order_id, v_product_id, v_variant_id, v_pname, v_vlabel, v_image,
          v_list, v_price, v_qty, v_price * v_qty,
          CASE WHEN v_price < v_list THEN 'other' END, v_sold_unit
        );
        v_notes := v_notes || format('Added %s ×%s%s (%s each)', v_label, v_qty, COALESCE(' ' || v_sold_unit, ''), taka_text(v_price));
      END IF;
    END LOOP;

    PERFORM set_config('app.order_stock_change', 'off', true);
    PERFORM set_config('inventory.short_warn', '', true);
    PERFORM set_config('inventory.short_ok', '', true);
  END IF;

  -- ---------- totals ----------
  SELECT COALESCE(sum(line_total), 0),
         COALESCE(sum(list_price * quantity), 0),
         COALESCE(sum(CASE WHEN unit_price = 0 THEN list_price * quantity ELSE 0 END), 0)
  INTO v_subtotal, v_list_value, v_free
  FROM order_items WHERE order_id = p_order_id;

  IF v_fee IS DISTINCT FROM v_order.delivery_fee THEN
    v_notes := v_notes || format('Delivery fee %s → %s', taka_text(v_order.delivery_fee), taka_text(v_fee));
  END IF;
  v_discount := LEAST(v_discount, v_subtotal);
  IF v_discount IS DISTINCT FROM v_order.discount THEN
    v_notes := v_notes || format('Discount %s → %s%s', taka_text(v_order.discount), taka_text(v_discount),
      COALESCE(' (' || v_dnote || ')', ''));
  ELSIF v_dnote IS DISTINCT FROM v_order.discount_note THEN
    v_notes := v_notes || format('Discount reason %s → %s', COALESCE(v_order.discount_note, '(none)'), COALESCE(v_dnote, '(none)'));
  END IF;
  v_total := GREATEST(v_subtotal + v_fee - v_discount, 0);

  IF cardinality(v_notes) = 0 THEN
    RETURN jsonb_build_object('changed', 0, 'total', v_order.total, 'steadfast_outdated', to_jsonb(v_order.steadfast_outdated));
  END IF;

  IF v_total IS DISTINCT FROM v_order.total THEN
    v_notes := v_notes || format('Total %s → %s', taka_text(v_order.total), taka_text(v_total));
  END IF;

  v_outdated := v_order.steadfast_outdated;
  IF v_booked AND cardinality(v_courier) > 0 THEN
    SELECT COALESCE(array_agg(f ORDER BY array_position(ARRAY['Name', 'Phone', 'Alternative phone', 'Address', 'Note'], f)), '{}'::text[])
    INTO v_outdated
    FROM (SELECT DISTINCT unnest(v_order.steadfast_outdated || v_courier) AS f) x;
  END IF;

  PERFORM set_config('app.activity_quiet', 'on', true);
  UPDATE orders SET
    customer_name   = v_name,
    customer_phone  = v_phone,
    alt_phone       = v_alt,
    division        = v_division,
    district        = v_district,
    thana           = v_thana,
    address_line    = v_address,
    courier_note    = v_cnote,
    delivery_fee    = v_fee,
    discount        = v_discount,
    discount_reason = CASE
                        WHEN v_discount = 0 THEN NULL
                        WHEN v_discount <= COALESCE(v_order.advance_discount, 0) THEN NULL
                        WHEN v_order.promo_code IS NULL THEN COALESCE(v_order.discount_reason, 'other')
                        ELSE v_order.discount_reason
                      END,
    discount_note   = CASE WHEN v_discount = 0 THEN NULL ELSE v_dnote END,
    advance_discount = LEAST(COALESCE(v_order.advance_discount, 0), v_discount),
    subtotal        = v_subtotal,
    list_value      = v_list_value,
    free_value      = v_free,
    total           = v_total,
    steadfast_outdated = v_outdated,
    updated_at      = now()
  WHERE id = p_order_id;
  PERFORM set_config('app.activity_quiet', 'off', true);

  FOREACH v_note IN ARRAY v_notes LOOP
    PERFORM order_history_line(p_order_id, v_order.status, v_note);
  END LOOP;

  PERFORM write_activity('order.edited', 'order', p_order_id::text, v_order.order_number,
    format('%s: %s', v_order.order_number, array_to_string(v_notes, '; ')),
    jsonb_build_object(
      'changes', to_jsonb(v_notes),
      'total', jsonb_build_object('from', v_order.total, 'to', v_total),
      'steadfast_consignment_id', v_order.steadfast_consignment_id));

  PERFORM order_payments_sync(p_order_id);

  RETURN jsonb_build_object('changed', cardinality(v_notes), 'total', v_total, 'steadfast_outdated', to_jsonb(v_outdated));
END;
$function$;

COMMIT;
