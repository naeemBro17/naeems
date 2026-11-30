-- Fix 72.9: order date (back-dated orders) and "Taken for myself" (owner use).
--
-- PART A — Order date. The app reads an order's date from orders.created_at
-- everywhere (order list, order page, invoices, Orders month bar, Reports,
-- Money, customer history). There is no other date column, so a back-dated
-- order gets created_at = 12:00 noon Bangladesh time on the chosen day.
-- What was written in the same step as the order (its first history lines,
-- e.g. "Delivered" for a hand sale, and a "Paid now" payment) moves with it,
-- so its profit and its money also land on that day. Stock is taken from
-- lots exactly as for any order; nothing books on Steadfast by itself.
-- Refused: a future date, a date before the Money start date, a locked
-- month (the existing month lock and its message).
--
-- PART B — "Taken for myself". Products the owner takes for his own use
-- leave stock (from lots, earliest expiry first, while Inventory mode is
-- On; from the shop stock while it is Off) and are recorded in the existing
-- stock_write_offs table with reason 'own_use', at cost (lot landed cost; a
-- lot row with no price, or no lot, uses product_buying_prices — the rule
-- sales use). Profit already subtracts every write-off, so nothing counts
-- twice: money_profit_parts now also says how much of the write-offs is
-- "Owner use (products)". No money_movements row is written, so Cash,
-- bKash and Bank never change, and the Money balance check still matches
-- (the stock value goes down by exactly the cost that profit goes down by).
-- Only the Super Admin, or a team member with the new "Taken for myself"
-- permission (owner_use), can save, see, or undo these entries.
--
-- Safe to run more than once. Runs as one transaction.

BEGIN;

-- ---------------------------------------------------------------------------
-- The new team permission, appended (Off for every person and role).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION staff_permission_names()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT ARRAY[
    'view_orders', 'change_order_status', 'create_orders', 'book_steadfast',
    'edit_products', 'edit_categories', 'view_customers', 'delete_early_orders',
    'view_wholesalers', 'see_sales', 'edit_brands', 'edit_customer_notes',
    'edit_orders', 'manage_customers', 'view_profit_costs', 'add_money_entries',
    'owner_use'
  ];
$$;

CREATE OR REPLACE FUNCTION owner_use_can()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT staff_can('owner_use');
$$;

REVOKE ALL ON FUNCTION owner_use_can() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION owner_use_can() TO authenticated;

-- ===========================================================================
-- PART A — Order date
-- ===========================================================================

-- Refuses a date an order (or an owner-use entry) can't have.
CREATE OR REPLACE FUNCTION order_date_refuse(p_date date, p_what text)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_start date := money_start_date();
BEGIN
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'Pick the date.';
  END IF;
  IF p_date > inventory_dhaka_today() THEN
    RAISE EXCEPTION 'The date can''t be in the future.';
  END IF;
  IF v_start IS NOT NULL AND p_date < v_start THEN
    RAISE EXCEPTION 'The date can''t be before your Money start date (%).', to_char(v_start, 'FMDD Mon YYYY');
  END IF;
  PERFORM money_lock_refuse(p_date, p_what);
END;
$$;

REVOKE ALL ON FUNCTION order_date_refuse(date, text) FROM PUBLIC, anon, authenticated;

-- Moves an order to 12:00 noon (Dhaka) on p_date. What was written when the
-- order was entered (within 2 minutes of its old time) moves with it.
CREATE OR REPLACE FUNCTION admin_order_date_apply(p_order_id uuid, p_date date)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order orders%ROWTYPE;
  v_at    timestamptz := (p_date + time '12:00') AT TIME ZONE 'Asia/Dhaka';
  v_end   timestamptz;
  v_next  timestamptz;
  v_text  text;
BEGIN
  SELECT * INTO v_order FROM orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;
  IF money_dhaka_date(v_order.created_at) = p_date THEN
    RETURN;
  END IF;
  v_end := v_order.created_at + interval '2 minutes';

  -- A status change made later (e.g. shipped, delivered) can't come before
  -- the order itself.
  SELECT min(h.changed_at) INTO v_next
  FROM order_status_history h
  WHERE h.order_id = p_order_id AND h.changed_at > v_end
    AND h.new_status IS DISTINCT FROM h.old_status;
  IF v_next IS NOT NULL AND p_date > money_dhaka_date(v_next) THEN
    RAISE EXCEPTION 'The order date can''t be after % (the order''s status changed that day).',
      to_char(money_dhaka_date(v_next), 'FMDD Mon YYYY');
  END IF;

  PERFORM set_config('app.activity_quiet', 'on', true);
  UPDATE orders SET created_at = v_at WHERE id = p_order_id;
  PERFORM set_config('app.activity_quiet', 'off', true);
  UPDATE order_status_history SET changed_at = v_at
  WHERE order_id = p_order_id AND changed_at <= v_end;
  UPDATE order_payments SET paid_at = v_at
  WHERE order_id = p_order_id AND note = 'Paid when the order was entered' AND paid_at <= v_end;

  v_text := 'Order date set to ' || to_char(p_date, 'FMDD Mon YYYY');
  PERFORM order_history_line(p_order_id, v_order.status, v_text);
  PERFORM write_activity('order.date_set', 'order', p_order_id::text, v_order.order_number,
    format('%s: order date set to %s', v_order.order_number, to_char(p_date, 'FMDD Mon YYYY')),
    jsonb_build_object('from', money_dhaka_date(v_order.created_at), 'to', p_date));
END;
$$;

REVOKE ALL ON FUNCTION admin_order_date_apply(uuid, date) FROM PUBLIC, anon, authenticated;

-- New order with an order date (Super Admin). The same arguments as
-- admin_create_order_v2 plus p_order_date; today (or NULL) saves exactly
-- like admin_create_order_v2.
CREATE OR REPLACE FUNCTION admin_create_order_v3(
  p_source text, p_items jsonb, p_full_name text, p_phone text, p_division text, p_district text,
  p_thana text, p_address_line text, p_delivery_zone text, p_delivery_fee numeric,
  p_order_discount numeric DEFAULT 0, p_discount_reason text DEFAULT NULL, p_discount_note text DEFAULT NULL,
  p_linked_customer_id uuid DEFAULT NULL, p_mark_delivered boolean DEFAULT false, p_admin_note text DEFAULT NULL,
  p_allow_negative_stock boolean DEFAULT false, p_paid_amount numeric DEFAULT 0, p_paid_method text DEFAULT NULL,
  p_paid_trx_id text DEFAULT NULL, p_collect_mode text DEFAULT 'cod', p_alt_phone text DEFAULT NULL,
  p_order_date date DEFAULT NULL
)
RETURNS TABLE(order_id uuid, order_number text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_dated  boolean := p_order_date IS NOT NULL AND p_order_date <> inventory_dhaka_today();
  v_id     uuid;
  v_number text;
BEGIN
  IF v_dated THEN
    IF NOT is_admin() THEN
      RAISE EXCEPTION 'Only the Super Admin can set the order date.';
    END IF;
    PERFORM order_date_refuse(p_order_date, 'an order');
  END IF;

  SELECT c.order_id, c.order_number INTO v_id, v_number
  FROM admin_create_order_v2(
    p_source, p_items, p_full_name, p_phone, p_division, p_district, p_thana, p_address_line,
    p_delivery_zone, p_delivery_fee, p_order_discount, p_discount_reason, p_discount_note,
    p_linked_customer_id, p_mark_delivered, p_admin_note, p_allow_negative_stock,
    p_paid_amount, p_paid_method, p_paid_trx_id, p_collect_mode, p_alt_phone
  ) c;

  IF v_dated THEN
    PERFORM admin_order_date_apply(v_id, p_order_date);
  END IF;
  RETURN QUERY SELECT v_id, v_number;
END;
$$;

REVOKE ALL ON FUNCTION admin_create_order_v3(text, jsonb, text, text, text, text, text, text, text, numeric, numeric, text, text,
  uuid, boolean, text, boolean, numeric, text, text, text, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin_create_order_v3(text, jsonb, text, text, text, text, text, text, text, numeric, numeric, text, text,
  uuid, boolean, text, boolean, numeric, text, text, text, text, date) TO authenticated;

-- Edit order → Order date (Super Admin).
CREATE OR REPLACE FUNCTION admin_set_order_date(p_order_id uuid, p_date date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old timestamptz;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can set the order date.';
  END IF;
  SELECT created_at INTO v_old FROM orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;
  IF money_dhaka_date(v_old) <> p_date THEN
    PERFORM order_date_refuse(p_date, 'an order');
    PERFORM admin_order_date_apply(p_order_id, p_date);
  END IF;
  RETURN jsonb_build_object('created_at', (SELECT created_at FROM orders WHERE id = p_order_id));
END;
$$;

REVOKE ALL ON FUNCTION admin_set_order_date(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin_set_order_date(uuid, date) TO authenticated;

-- ===========================================================================
-- PART B — Taken for myself
-- ===========================================================================

-- One "Taken for myself" entry can have several lines (one row each).
ALTER TABLE stock_write_offs ADD COLUMN IF NOT EXISTS owner_entry_id uuid;
-- Packs taken from the shop stock while Inventory mode was Off (NULL when
-- the units came from lots).
ALTER TABLE stock_write_offs ADD COLUMN IF NOT EXISTS stock_packs integer;
CREATE INDEX IF NOT EXISTS idx_stock_write_offs_owner_entry ON stock_write_offs (owner_entry_id)
  WHERE owner_entry_id IS NOT NULL;

-- Own-use rows are only for the Super Admin and "Taken for myself".
DROP POLICY IF EXISTS stock_write_offs_read ON stock_write_offs;
CREATE POLICY stock_write_offs_read ON stock_write_offs FOR SELECT TO authenticated
  USING (money_can_view() AND (reason <> 'own_use' OR staff_can('owner_use')));

-- Inventory → Remove stock: "Own use" needs the same permission.
CREATE OR REPLACE FUNCTION money_write_off(
  p_product_id uuid, p_variant_id uuid, p_units integer, p_reason text, p_note text DEFAULT NULL, p_lot_item_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF NOT money_can_view() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF NOT inventory_mode_on() THEN
    RAISE EXCEPTION 'Remove stock works only while Inventory mode is On (stock then comes from lots).';
  END IF;
  IF p_reason NOT IN ('expired', 'damaged', 'gift', 'own_use', 'lost', 'count_difference') THEN
    RAISE EXCEPTION 'Pick a reason.';
  END IF;
  IF p_reason = 'own_use' AND NOT staff_can('owner_use') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF p_variant_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM product_variants WHERE id = p_variant_id AND product_id = p_product_id) THEN
    RAISE EXCEPTION 'Option not found.';
  END IF;
  v_id := money_write_off_units(p_product_id, p_variant_id, p_units, p_reason, p_note, p_lot_item_id, NULL, NULL);
  RETURN (SELECT to_jsonb(w) FROM stock_write_offs w WHERE w.id = v_id);
END;
$$;

REVOKE ALL ON FUNCTION money_write_off(uuid, uuid, integer, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION money_write_off(uuid, uuid, integer, text, text, uuid) TO authenticated;

-- "Product — AU · 50 ml" for a write-off line.
CREATE OR REPLACE FUNCTION owner_use_label(p_product_id uuid, p_variant_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.name || COALESCE(' — ' || NULLIF(concat_ws(' · ', NULLIF(btrim(v.region), ''), NULLIF(btrim(v.size), '')), ''), '')
  FROM products p LEFT JOIN product_variants v ON v.id = p_variant_id
  WHERE p.id = p_product_id;
$$;

REVOKE ALL ON FUNCTION owner_use_label(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- The lines of p_items checked and turned into stock units:
-- [{product_id, variant_id, quantity, sold_unit}] (sold_unit NULL = whole
-- packs, as on an order line).
CREATE OR REPLACE FUNCTION owner_use_lines(p_items jsonb)
RETURNS TABLE(n integer, product_id uuid, variant_id uuid, quantity integer, packs integer, units integer, label text, unit text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item jsonb;
  v_i    integer := 0;
  v_pid  uuid;
  v_vid  uuid;
  v_qty  integer;
  v_loose boolean;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Add at least one product.';
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_i := v_i + 1;
    v_pid := NULLIF(v_item ->> 'product_id', '')::uuid;
    v_vid := NULLIF(v_item ->> 'variant_id', '')::uuid;
    v_qty := (v_item ->> 'quantity')::integer;
    v_loose := NULLIF(v_item ->> 'sold_unit', '') IS NOT NULL;
    IF v_pid IS NULL OR NOT EXISTS (SELECT 1 FROM products p WHERE p.id = v_pid) THEN
      RAISE EXCEPTION 'Product not found.';
    END IF;
    IF v_vid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.id = v_vid AND v.product_id = v_pid) THEN
      RAISE EXCEPTION 'Option not found.';
    END IF;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'Type how many.';
    END IF;
    n := v_i;
    product_id := v_pid;
    variant_id := v_vid;
    quantity := v_qty;
    packs := CASE WHEN v_loose THEN NULL ELSE v_qty END;
    units := v_qty * CASE WHEN v_loose THEN 1 ELSE inventory_pack_size(v_pid, v_vid) END;
    label := COALESCE(owner_use_label(v_pid, v_vid), 'this product');
    unit := inventory_stock_unit(v_pid, v_vid);
    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION owner_use_lines(jsonb) FROM PUBLIC, anon, authenticated;

-- What each line would cost and whether there is enough, before saving.
-- [{n, units, unit, cost, enough, missing_price}]
CREATE OR REPLACE FUNCTION owner_use_quote(p_items jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_line  record;
  v_row   record;
  v_on    boolean := inventory_mode_on();
  v_need  integer;
  v_take  integer;
  v_cost  numeric;
  v_bp    numeric;
  v_miss  boolean;
  v_have  bigint;
  v_out   jsonb := '[]'::jsonb;
BEGIN
  IF NOT owner_use_can() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  FOR v_line IN SELECT * FROM owner_use_lines(p_items) LOOP
    v_cost := 0;
    v_miss := false;
    v_bp := inventory_buying_price(v_line.product_id, v_line.variant_id);
    IF v_on THEN
      v_need := v_line.units;
      FOR v_row IN
        SELECT li.qty_remaining, li.landed_unit_cost_bdt AS landed
        FROM lot_items li JOIN lots l ON l.id = li.lot_id
        WHERE li.product_id = v_line.product_id AND li.variant_id IS NOT DISTINCT FROM v_line.variant_id
          AND li.qty_remaining > 0
        ORDER BY li.expiry_date ASC NULLS LAST, l.lot_date ASC, (l.kind = 'opening') DESC, length(l.code), l.code, li.sort_order
      LOOP
        EXIT WHEN v_need <= 0;
        v_take := LEAST(v_need, v_row.qty_remaining);
        IF COALESCE(v_row.landed, 0) > 0 THEN
          v_cost := v_cost + v_take * v_row.landed;
        ELSIF v_bp IS NOT NULL THEN
          v_cost := v_cost + v_take * v_bp;
        ELSE
          v_miss := true;
        END IF;
        v_need := v_need - v_take;
      END LOOP;
      v_have := inventory_units_left(v_line.product_id, v_line.variant_id);
    ELSE
      v_need := 0;
      IF v_bp IS NULL THEN
        v_miss := true;
      ELSE
        v_cost := v_line.units * v_bp;
      END IF;
      v_have := CASE WHEN v_line.variant_id IS NULL
        THEN (SELECT p.stock_quantity FROM products p WHERE p.id = v_line.product_id)
        ELSE (SELECT v.stock_quantity FROM product_variants v WHERE v.id = v_line.variant_id) END;
      v_have := CASE WHEN v_have IS NULL THEN NULL ELSE v_have * inventory_pack_size(v_line.product_id, v_line.variant_id) END;
    END IF;
    v_out := v_out || jsonb_build_object(
      'n', v_line.n, 'units', v_line.units, 'unit', v_line.unit, 'cost', round(v_cost, 2),
      'enough', CASE WHEN v_on THEN v_need <= 0 ELSE (v_have IS NULL OR v_have >= v_line.units) END,
      'available_units', v_have,
      'missing_price', v_miss,
      'loose_needs_lots', NOT v_on AND v_line.packs IS NULL);
  END LOOP;
  RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION owner_use_quote(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION owner_use_quote(jsonb) TO authenticated;

-- Save "Taken for myself": stock out, one write-off row per line (reason
-- own_use, at cost), dated p_date. No money moves.
CREATE OR REPLACE FUNCTION owner_use_save(p_date date, p_items jsonb, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today  date := inventory_dhaka_today();
  v_date   date := COALESCE(p_date, inventory_dhaka_today());
  v_entry  uuid := gen_random_uuid();
  v_ref    text;
  v_note   text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_on     boolean := inventory_mode_on();
  v_line   record;
  v_row    record;
  v_need   integer;
  v_take   integer;
  v_unitc  numeric;
  v_cost   numeric;
  v_total  numeric := 0;
  v_bp     numeric;
  v_lots   jsonb;
  v_have   integer;
  v_parts  text[] := '{}';
  v_prev_sync text;
  v_prev_flag text;
BEGIN
  IF NOT owner_use_can() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF v_date <> v_today AND NOT is_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can pick another date.';
  END IF;
  PERFORM order_date_refuse(v_date, 'an owner-use entry');
  v_ref := 'Owner use ' || left(v_entry::text, 8);

  FOR v_line IN SELECT * FROM owner_use_lines(p_items) LOOP
    v_cost := 0;
    v_lots := '[]'::jsonb;
    v_bp := inventory_buying_price(v_line.product_id, v_line.variant_id);
    IF v_on THEN
      v_need := v_line.units;
      FOR v_row IN
        SELECT li.id, li.qty_remaining, li.landed_unit_cost_bdt AS landed, l.code
        FROM lot_items li JOIN lots l ON l.id = li.lot_id
        WHERE li.product_id = v_line.product_id AND li.variant_id IS NOT DISTINCT FROM v_line.variant_id
          AND li.qty_remaining > 0
        ORDER BY li.expiry_date ASC NULLS LAST, l.lot_date ASC, (l.kind = 'opening') DESC, length(l.code), l.code, li.sort_order
        FOR UPDATE OF li
      LOOP
        EXIT WHEN v_need <= 0;
        v_take := LEAST(v_need, v_row.qty_remaining);
        CONTINUE WHEN v_take <= 0;
        v_unitc := CASE WHEN COALESCE(v_row.landed, 0) > 0 THEN v_row.landed ELSE v_bp END;
        IF v_unitc IS NULL THEN
          RAISE EXCEPTION 'No buying price for "%". Set it in Inventory → Set buying prices, then save again.', v_line.label;
        END IF;
        INSERT INTO stock_movements (lot_item_id, movement_type, qty, reference, reason, created_by)
        VALUES (v_row.id, 'adjustment', -v_take, v_ref, 'Own use' || COALESCE(': ' || v_note, ''), auth.uid());
        v_cost := v_cost + v_take * v_unitc;
        v_lots := v_lots || jsonb_build_object('lot_item_id', v_row.id, 'code', v_row.code, 'units', v_take, 'unit_cost', v_unitc);
        v_need := v_need - v_take;
      END LOOP;
      IF v_need > 0 THEN
        RAISE EXCEPTION 'Only % % of "%" are in stock.', v_line.units - v_need, v_line.unit, v_line.label;
      END IF;
    ELSE
      IF v_line.packs IS NULL THEN
        RAISE EXCEPTION 'Loose units of "%" can be taken only while Inventory mode is On. Take whole packs.', v_line.label;
      END IF;
      IF v_bp IS NULL THEN
        RAISE EXCEPTION 'No buying price for "%". Set it in Inventory → Set buying prices, then save again.', v_line.label;
      END IF;
      IF v_line.variant_id IS NULL THEN
        SELECT p.stock_quantity INTO v_have FROM products p WHERE p.id = v_line.product_id FOR UPDATE;
      ELSE
        SELECT v.stock_quantity INTO v_have FROM product_variants v WHERE v.id = v_line.variant_id FOR UPDATE;
      END IF;
      IF v_have IS NOT NULL AND v_have < v_line.packs THEN
        RAISE EXCEPTION 'Only % of "%" left in stock.', GREATEST(v_have, 0), v_line.label;
      END IF;
      IF v_have IS NOT NULL THEN
        v_prev_sync := COALESCE(current_setting('inventory.syncing', true), '');
        v_prev_flag := COALESCE(current_setting('app.order_stock_change', true), '');
        PERFORM set_config('inventory.syncing', 'on', true);
        PERFORM set_config('app.order_stock_change', 'on', true);
        IF v_line.variant_id IS NULL THEN
          UPDATE products
          SET stock_quantity = v_have - v_line.packs,
              stock_status = CASE WHEN v_have - v_line.packs <= 0 THEN 'out_of_stock' ELSE stock_status END
          WHERE id = v_line.product_id;
        ELSE
          UPDATE product_variants
          SET stock_quantity = v_have - v_line.packs, in_stock = (v_have - v_line.packs > 0)
          WHERE id = v_line.variant_id;
        END IF;
        PERFORM set_config('inventory.syncing', v_prev_sync, true);
        PERFORM set_config('app.order_stock_change', v_prev_flag, true);
      END IF;
      v_cost := v_line.units * v_bp;
    END IF;

    INSERT INTO stock_write_offs (write_date, product_id, variant_id, label, units, reason, note, cost_bdt, lots,
                                  owner_entry_id, stock_packs, created_by, created_by_username)
    VALUES (v_date, v_line.product_id, v_line.variant_id, v_line.label, v_line.units, 'own_use', v_note,
            round(v_cost, 2), v_lots, v_entry,
            CASE WHEN v_on OR v_have IS NULL THEN NULL ELSE v_line.packs END,
            auth.uid(), current_actor_username());
    v_total := v_total + round(v_cost, 2);
    v_parts := v_parts || format('%s %s %s', v_line.units, v_line.unit, v_line.label);
  END LOOP;

  PERFORM write_activity('money.owner_use', 'owner_use', v_entry::text, 'Taken for myself',
    format('Taken for myself (%s): %s — %s at cost, no money moved', to_char(v_date, 'FMDD Mon YYYY'),
           array_to_string(v_parts, ', '), money_short(v_total)),
    jsonb_build_object('date', v_date, 'cost', v_total, 'note', v_note));
  RETURN jsonb_build_object('entry_id', v_entry, 'date', v_date, 'total_cost', v_total);
END;
$$;

REVOKE ALL ON FUNCTION owner_use_save(date, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION owner_use_save(date, jsonb, text) TO authenticated;

-- Past entries (newest first), with the lines of each. With no dates: the
-- last 100 entries. can_undo: saved in the last 7 days, month not locked.
CREATE OR REPLACE FUNCTION owner_use_entries(p_from date DEFAULT NULL, p_to date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT owner_use_can() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(e ORDER BY (e ->> 'write_date') DESC, (e ->> 'created_at') DESC)
    FROM (
      SELECT jsonb_build_object(
               'entry_id', COALESCE(w.owner_entry_id, min(w.id::text)::uuid),
               'write_date', min(w.write_date),
               'created_at', min(w.created_at),
               'note', min(w.note),
               'total_cost', sum(w.cost_bdt),
               'created_by_username', min(w.created_by_username),
               'can_undo', w.owner_entry_id IS NOT NULL AND min(w.created_at) >= now() - interval '7 days'
                           AND NOT money_month_locked(min(w.write_date)),
               'lines', jsonb_agg(jsonb_build_object('label', w.label, 'units', w.units,
                          'unit', COALESCE(inventory_stock_unit(w.product_id, w.variant_id), 'pcs'),
                          'packs', w.units / GREATEST(COALESCE(inventory_pack_size(w.product_id, w.variant_id), 1), 1),
                          'cost', w.cost_bdt) ORDER BY w.created_at, w.id)) AS e
      FROM stock_write_offs w
      WHERE w.reason = 'own_use'
        AND (p_from IS NULL OR w.write_date >= p_from)
        AND (p_to IS NULL OR w.write_date <= p_to)
      GROUP BY w.owner_entry_id, CASE WHEN w.owner_entry_id IS NULL THEN w.id END
      ORDER BY min(w.write_date) DESC, min(w.created_at) DESC
      LIMIT CASE WHEN p_from IS NULL AND p_to IS NULL THEN 100 ELSE 2000 END
    ) x
  ), '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION owner_use_entries(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION owner_use_entries(date, date) TO authenticated;

-- Undo an entry from the last 7 days: the units go back where they came
-- from and the expense is removed.
CREATE OR REPLACE FUNCTION owner_use_undo(p_entry_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row   stock_write_offs%ROWTYPE;
  v_lot   jsonb;
  v_ref   text := 'Owner use ' || left(p_entry_id::text, 8);
  v_total numeric := 0;
  v_date  date;
  v_parts text[] := '{}';
  v_prev_sync text;
  v_prev_flag text;
BEGIN
  IF NOT owner_use_can() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM stock_write_offs WHERE owner_entry_id = p_entry_id) THEN
    RAISE EXCEPTION 'This entry was not found (already undone?).';
  END IF;
  IF EXISTS (SELECT 1 FROM stock_write_offs WHERE owner_entry_id = p_entry_id AND created_at < now() - interval '7 days') THEN
    RAISE EXCEPTION 'Only entries from the last 7 days can be undone.';
  END IF;

  FOR v_row IN SELECT * FROM stock_write_offs WHERE owner_entry_id = p_entry_id ORDER BY created_at, id FOR UPDATE LOOP
    v_date := v_row.write_date;
    PERFORM money_lock_refuse(v_row.write_date, 'an owner-use entry');
    IF jsonb_array_length(v_row.lots) > 0 THEN
      FOR v_lot IN SELECT value FROM jsonb_array_elements(v_row.lots) LOOP
        IF NOT EXISTS (SELECT 1 FROM lot_items WHERE id = (v_lot ->> 'lot_item_id')::uuid) THEN
          RAISE EXCEPTION 'A lot "%" came from was deleted. Add the stock back in Inventory instead.', v_row.label;
        END IF;
        INSERT INTO stock_movements (lot_item_id, movement_type, qty, reference, reason, created_by)
        VALUES ((v_lot ->> 'lot_item_id')::uuid, 'adjustment', (v_lot ->> 'units')::integer, v_ref,
                'Own use undone', auth.uid());
      END LOOP;
    ELSIF v_row.stock_packs IS NOT NULL THEN
      IF inventory_mode_on() THEN
        RAISE EXCEPTION 'Inventory mode was switched On after this entry. Add the stock of "%" back in Inventory instead.', v_row.label;
      END IF;
      v_prev_sync := COALESCE(current_setting('inventory.syncing', true), '');
      v_prev_flag := COALESCE(current_setting('app.order_stock_change', true), '');
      PERFORM set_config('inventory.syncing', 'on', true);
      PERFORM set_config('app.order_stock_change', 'on', true);
      IF v_row.variant_id IS NULL THEN
        UPDATE products
        SET stock_quantity = COALESCE(stock_quantity, 0) + v_row.stock_packs,
            stock_status = CASE WHEN stock_status = 'out_of_stock' AND COALESCE(stock_quantity, 0) + v_row.stock_packs > 0
                                THEN 'in_stock' ELSE stock_status END
        WHERE id = v_row.product_id AND stock_quantity IS NOT NULL;
      ELSE
        UPDATE product_variants
        SET stock_quantity = COALESCE(stock_quantity, 0) + v_row.stock_packs,
            in_stock = (COALESCE(stock_quantity, 0) + v_row.stock_packs > 0)
        WHERE id = v_row.variant_id AND stock_quantity IS NOT NULL;
      END IF;
      PERFORM set_config('inventory.syncing', v_prev_sync, true);
      PERFORM set_config('app.order_stock_change', v_prev_flag, true);
    END IF;
    v_total := v_total + v_row.cost_bdt;
    v_parts := v_parts || format('%s %s', v_row.units, v_row.label);
  END LOOP;

  DELETE FROM stock_write_offs WHERE owner_entry_id = p_entry_id;
  PERFORM write_activity('money.owner_use_undone', 'owner_use', p_entry_id::text, 'Taken for myself',
    format('Taken for myself (%s) undone: %s back in stock, %s expense removed', to_char(v_date, 'FMDD Mon YYYY'),
           array_to_string(v_parts, ', '), money_short(v_total)),
    jsonb_build_object('date', v_date, 'cost', v_total));
  RETURN jsonb_build_object('entry_id', p_entry_id, 'total_cost', v_total);
END;
$$;

REVOKE ALL ON FUNCTION owner_use_undo(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION owner_use_undo(uuid) TO authenticated;

-- THE profit function (as in migration-058) plus one key: owner_use, the
-- part of write_offs that is "Owner use (products)". write_offs and
-- net_profit are unchanged, so nothing is counted twice. Without the
-- "Taken for myself" permission owner_use is 0 (the amount stays inside
-- write_offs).
CREATE OR REPLACE FUNCTION money_profit_parts(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_start    date := money_start_date();
  v_sales    jsonb;
  v_old      jsonb;
  v_exp      numeric;
  v_wo       numeric;
  v_own      numeric;
  v_share    numeric;
  v_with     numeric;
  v_own_in   numeric;
  v_nb       numeric;
  v_adj      numeric;
  v_lock     numeric;
  v_net      numeric;
BEGIN
  IF NOT money_can_view() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  v_sales := inventory_sales_profit_core(p_from, p_to, true) -> 'totals';
  SELECT COALESCE(-sum(amount) FILTER (WHERE type = 'expense'), 0),
         COALESCE(-sum(amount) FILTER (WHERE type = 'investor_profit_share'), 0),
         COALESCE(-sum(amount) FILTER (WHERE type = 'owner_withdrawal'), 0),
         COALESCE(sum(amount) FILTER (WHERE type = 'owner_money_in'), 0),
         COALESCE(sum(amount) FILTER (WHERE type IN ('non_business_in', 'non_business_out')), 0),
         COALESCE(sum(amount) FILTER (WHERE type = 'adjustment'), 0)
  INTO v_exp, v_share, v_with, v_own_in, v_nb, v_adj
  FROM money_movements
  WHERE entry_date BETWEEN p_from AND p_to
    AND (v_start IS NULL OR entry_date >= v_start);
  SELECT COALESCE(sum(cost_bdt), 0), COALESCE(sum(cost_bdt) FILTER (WHERE reason = 'own_use'), 0) INTO v_wo, v_own
  FROM stock_write_offs
  WHERE write_date BETWEEN p_from AND p_to AND (v_start IS NULL OR write_date >= v_start);
  IF NOT staff_can('owner_use') THEN
    v_own := 0;
  END IF;
  v_old := kaarbar_old_parts(p_from, p_to);
  v_lock := COALESCE((v_sales ->> 'locked_adjustments')::numeric, 0);
  v_net := (v_sales ->> 'sales')::numeric - (v_sales ->> 'cost')::numeric + (v_sales ->> 'delivery')::numeric
           - (v_sales ->> 'courier')::numeric - (v_sales ->> 'adjustments')::numeric + v_lock - v_exp - v_wo
           + (v_old ->> 'old_profit')::numeric;
  RETURN v_old || jsonb_build_object(
    'from', p_from, 'to', p_to, 'start_date', v_start,
    'orders', (v_sales ->> 'orders')::integer, 'uncosted_orders', (v_sales ->> 'uncosted_orders')::integer,
    'items_missing_cost', COALESCE((v_sales ->> 'items_missing_cost')::integer, 0),
    'sales', (v_sales ->> 'sales')::numeric, 'cost', (v_sales ->> 'cost')::numeric,
    'provisional', (v_sales ->> 'provisional')::numeric,
    'delivery', (v_sales ->> 'delivery')::numeric, 'courier', (v_sales ->> 'courier')::numeric,
    'cost_adjustments', (v_sales ->> 'adjustments')::numeric,
    'locked_adjustments', v_lock,
    'gross_profit', (v_sales ->> 'sales')::numeric - (v_sales ->> 'cost')::numeric
                    + (v_old ->> 'old_sales')::numeric - (v_old ->> 'old_cost')::numeric,
    'expenses', v_exp, 'write_offs', v_wo, 'owner_use', v_own, 'net_profit', v_net,
    'profit_share', v_share, 'your_profit', v_net - v_share,
    'withdrawals', v_with, 'left_in_business', v_net - v_share - v_with,
    'owner_money_in', v_own_in, 'not_shop_money', v_nb, 'count_differences', v_adj);
END;
$function$;

COMMIT;
