-- Fix 72.11: units sold without stock must never come back as stock.
--
-- Naeem's case with Inventory mode On (the live shop): stock 0, sell 1
-- anyway, remove it in Edit order. The database already did this right
-- (the "sold without stock" unit is cancelled first, nothing goes back to
-- the lots), and still does. The mistakes were in other places that give
-- units back, all about units sold while Inventory mode is Off:
--
-- 1. admin_mark_order_returned (mode Off): "Mark returned" put the WHOLE
--    quantity back on the stock number, also the units that were never in
--    stock (order_item_unstocked). Now it puts back only what was taken,
--    like Cancel and Delete already did.
-- 2. order_edit_line_stock (mode Off, quantity raised on a "Keep selling"
--    product): the missing part was still counted as "taken from stock"
--    (pre_inventory_units). After switching Inventory mode On, reducing or
--    removing that line put those never-bought units into the opening lot
--    L-000. Now only the covered part counts.
-- 3. inventory_order_item_changed (mode On, a line sold short while Off is
--    reduced): the missing packs are cancelled first, nothing goes back
--    for them.
-- 4. admin_create_order (mode Off, New order → "Sell anyway"): the stock
--    number went below 0, which the database refuses, so the order failed.
--    Now the stock covers what it can and the rest is "bought after the
--    order" (Shopping list), exactly like website checkout.
--
-- Nothing else changes: normal sales, prices, profit, payments, Steadfast,
-- order dates (72.9), merge (72.8), Add expense (72.10). With Inventory
-- mode On everything works as before, except point 3 (only for lines sold
-- short while it was Off). No data is changed. Safe to run more than once.
-- Runs as one transaction.

BEGIN;

CREATE OR REPLACE FUNCTION public.admin_mark_order_returned(p_order_id uuid, p_note text DEFAULT NULL::text, p_customer_paid_delivery numeric DEFAULT 0)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order orders%ROWTYPE;
  v_line  record;
BEGIN
  IF NOT staff_can('change_order_status') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  SELECT * INTO v_order FROM orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;
  IF v_order.status NOT IN ('shipped', 'delivered') THEN
    RAISE EXCEPTION 'Only an order that was sent (In transit or Delivered) can be marked returned.';
  END IF;

  IF NOT v_order.stock_released AND NOT inventory_mode_on() THEN
    PERFORM set_config('app.order_stock_change', 'on', true);
    -- Fix 72.11: only what the stock covered goes back; units sold without
    -- stock (order_item_unstocked) never came out of it (as Cancel does).
    FOR v_line IN SELECT * FROM order_items WHERE order_id = p_order_id AND sold_unit IS NULL LOOP
      IF v_line.variant_id IS NOT NULL THEN
        UPDATE product_variants SET stock_quantity = stock_quantity + (v_line.quantity - order_item_unstocked_qty(v_line.id))
          WHERE id = v_line.variant_id AND stock_quantity IS NOT NULL;
      ELSIF v_line.product_id IS NOT NULL THEN
        UPDATE products SET stock_quantity = stock_quantity + (v_line.quantity - order_item_unstocked_qty(v_line.id))
          WHERE id = v_line.product_id AND stock_quantity IS NOT NULL;
      END IF;
    END LOOP;
    PERFORM set_config('app.order_stock_change', 'off', true);
  END IF;

  UPDATE orders
  SET status = 'returned', stock_released = true, updated_at = now(),
      return_delivery_paid = GREATEST(COALESCE(p_customer_paid_delivery, 0), 0)
  WHERE id = p_order_id;
  INSERT INTO order_status_history (order_id, old_status, new_status, changed_by, note)
  VALUES (p_order_id, v_order.status, 'returned', auth.uid(), NULLIF(btrim(COALESCE(p_note, '')), ''));
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.order_edit_line_stock(p_item_id uuid, p_new_qty integer, p_label text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_item  order_items%ROWTYPE;
  v_unst  integer;
  v_down  integer;
  v_up    integer;
  v_cut   integer;
  v_keep  boolean;
  v_stock integer;
  v_take  integer;
BEGIN
  SELECT * INTO v_item FROM order_items WHERE id = p_item_id;
  IF NOT FOUND OR p_new_qty = v_item.quantity THEN
    RETURN;
  END IF;
  IF inventory_mode_on() THEN
    -- The order_items triggers do it with the lots (as before).
    PERFORM order_edit_stock(v_item.product_id, v_item.variant_id, v_item.quantity - p_new_qty, p_label);
    RETURN;
  END IF;
  v_unst := order_item_unstocked_qty(p_item_id);
  IF p_new_qty < v_item.quantity THEN
    v_down := v_item.quantity - p_new_qty;
    v_cut := LEAST(v_down, v_unst);
    IF v_cut > 0 THEN
      IF v_unst - v_cut > 0 THEN
        UPDATE order_item_unstocked SET qty = v_unst - v_cut WHERE order_item_id = p_item_id;
      ELSE
        DELETE FROM order_item_unstocked WHERE order_item_id = p_item_id;
      END IF;
      -- inventory_order_item_changed lowers pre_inventory_units by the
      -- whole change; the never-taken part was never in it.
      UPDATE order_items SET pre_inventory_units = pre_inventory_units
             + v_cut * inventory_pack_size(v_item.product_id, v_item.variant_id)
      WHERE id = p_item_id;
    END IF;
    PERFORM order_edit_stock(v_item.product_id, v_item.variant_id, v_down - v_cut, p_label);
    RETURN;
  END IF;

  v_up := p_new_qty - v_item.quantity;
  SELECT keep_selling INTO v_keep FROM products WHERE id = v_item.product_id;
  IF v_item.variant_id IS NOT NULL THEN
    SELECT stock_quantity INTO v_stock FROM product_variants WHERE id = v_item.variant_id;
  ELSE
    SELECT stock_quantity INTO v_stock FROM products WHERE id = v_item.product_id;
  END IF;
  IF COALESCE(v_keep, false) AND v_stock IS NOT NULL AND v_stock < v_up THEN
    v_take := GREATEST(v_stock, 0);
    PERFORM order_edit_stock(v_item.product_id, v_item.variant_id, -v_take, p_label);
    INSERT INTO order_item_unstocked (order_item_id, qty) VALUES (p_item_id, v_up - v_take)
    ON CONFLICT (order_item_id) DO UPDATE SET qty = order_item_unstocked.qty + EXCLUDED.qty;
    -- Fix 72.11: inventory_pre_units adds the whole rise to
    -- pre_inventory_units ("taken from the stock number"); the part bought
    -- later never was, so it must never come back (e.g. into L-000).
    UPDATE order_items SET pre_inventory_units = pre_inventory_units
           - (v_up - v_take) * inventory_pack_size(v_item.product_id, v_item.variant_id)
    WHERE id = p_item_id;
  ELSE
    PERFORM order_edit_stock(v_item.product_id, v_item.variant_id, -v_up, p_label);
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.inventory_order_item_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order  orders%ROWTYPE;
  v_holds  boolean;
  v_held   integer;
  v_factor integer;
  v_delta  integer;
  v_back   integer;
  v_left   integer;
  v_unst   integer;
  v_cut    integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF inventory_item_held(OLD.id) > 0 THEN
      PERFORM inventory_give_back(OLD.id, NULL, 'cancel', 'Removed from the order');
    END IF;
    IF OLD.pre_inventory_units > 0 THEN
      PERFORM inventory_give_back_pre(OLD.id, NULL, 'Removed from the order', false);
    END IF;
    RETURN OLD;
  END IF;

  SELECT * INTO v_order FROM orders WHERE id = NEW.order_id;
  v_holds := FOUND AND NOT v_order.stock_released AND v_order.status NOT IN ('cancelled', 'returned');

  IF TG_OP = 'INSERT' THEN
    IF v_holds AND inventory_mode_on() THEN
      PERFORM inventory_take_units(NEW, NEW.quantity * inventory_item_factor(NEW), v_order.order_number);
    END IF;
    PERFORM inventory_refresh_item_cost(NEW.id);
    RETURN NEW;
  END IF;

  IF NEW.quantity = OLD.quantity THEN
    RETURN NEW;
  END IF;
  v_held := inventory_item_held(NEW.id);
  v_factor := CASE
    WHEN NEW.sold_unit IS NOT NULL THEN 1
    WHEN v_held > 0 AND OLD.quantity > 0 AND v_held % OLD.quantity = 0 THEN v_held / OLD.quantity
    ELSE inventory_pack_size(NEW.product_id, NEW.variant_id)
  END;
  v_delta := (NEW.quantity - OLD.quantity) * v_factor;
  IF v_delta < 0 THEN
    v_left := -v_delta;
    -- Fix 72.11: a line sold short while Inventory mode was Off keeps its
    -- missing packs in order_item_unstocked. Those go first: they never
    -- came out of stock, so nothing is given back for them. (While Off,
    -- order_edit_line_stock already does this before the change.)
    IF NEW.sold_unit IS NULL AND inventory_mode_on() THEN
      v_unst := order_item_unstocked_qty(NEW.id);
      IF v_unst > 0 THEN
        v_cut := LEAST(OLD.quantity - NEW.quantity, v_unst);
        IF v_unst > v_cut THEN
          UPDATE order_item_unstocked SET qty = v_unst - v_cut WHERE order_item_id = NEW.id;
        ELSE
          DELETE FROM order_item_unstocked WHERE order_item_id = NEW.id;
        END IF;
        v_left := GREATEST(v_left - v_cut * v_factor, 0);
      END IF;
    END IF;
    v_back := 0;
    IF v_held > 0 AND v_left > 0 THEN
      v_back := LEAST(v_left, v_held);
      PERFORM inventory_give_back(NEW.id, v_back, 'cancel', format('Quantity %s → %s', OLD.quantity, NEW.quantity));
    END IF;
    IF v_left > v_back AND NEW.pre_inventory_units > 0 THEN
      PERFORM inventory_give_back_pre(NEW.id, v_left - v_back, format('Quantity %s → %s', OLD.quantity, NEW.quantity), true);
    END IF;
  ELSIF v_delta > 0 AND v_holds AND inventory_mode_on() THEN
    PERFORM inventory_take_units(NEW, v_delta, v_order.order_number);
  END IF;
  PERFORM inventory_refresh_item_cost(NEW.id);
  RETURN NEW;
END;
$function$;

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
        COALESCE(pv.image_url, p.image_url), p.name, p.is_active
      INTO v_list_price, v_stock_quantity, v_region, v_size,
           v_image_url, v_product_name, v_is_active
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
        p.stock_quantity, p.image_url, p.name, p.is_active
      INTO v_list_price, v_stock_quantity, v_image_url, v_product_name, v_is_active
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
