-- =====================================================================
-- Batch 74 — old Kaarbar bills become real orders.
--
-- Run it AFTER the Batch 74 site is live (merge the PR first). Paste the
-- whole file into the Supabase SQL Editor and press Run once. It is one
-- transaction (all or nothing) and safe to run again: a bill that is
-- already an order is skipped. The last line it shows is the result; send
-- it to Claude.
--
-- In order:
--   1. Four cost corrections Naeem decided (only where still wrong).
--   2. New columns, rules, database guards and helpers; the functions
--      that change (each marked "Batch 74").
--   3. The old receipts' full notes (Kaarbar printed long notes on several
--      lines; only the first line had been kept).
--   4. Every old Kaarbar bill dated before 1 Oct 2026 becomes a normal
--      order: Delivered, dated the bill date, number SS + 4 digits, source
--      "kaarbar", the same customer, lines, discount, delivery and total,
--      each line with the cost profit used for it. What was paid on the
--      bill becomes one Cash payment "Paid in Kaarbar" on the bill date.
--      Previous-balance payments stay one entry each and are applied to
--      the customer's unpaid old orders, oldest first.
--   5. Each receipt's note becomes the order's private note (staff only).
--   6. The result in plain words.
--
-- What it never does:
--   * No stock moves (Inventory mode stays On; the old orders never take
--     or give back stock, also when edited).
--   * Nothing is sent: no Telegram, Steadfast, customer note, promo,
--     wallet or activity entry.
--   * Customers never see these orders (a database rule).
--   * Profit, the Money check ("All figures match") and every customer's
--     due stay the same. "Paid in Kaarbar" and previous-balance shares are
--     never counted as money received (they are inside the opening and the
--     previous-balance payments).
--   * Bills from 1 Oct 2026 on are website orders and are never touched.
--
-- From now on: old Kaarbar orders stay Delivered, keep their source and
-- customer, can't be booked or deleted (Undo merge on the customer removes
-- them), and can be edited and paid like any order. A new "Merge old data"
-- turns the merged bills into orders at once. A cost fix on a Kaarbar item
-- reaches its old lines.
--
-- Undo: supabase/migration-070-batch74-undo.sql
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Four cost corrections Naeem decided, BEFORE the conversion (the
--    conversion stores each old line's cost). Each changes a row only while
--    it still holds the old wrong value, so it is safe if already run. The
--    ones this file really changes are written down, so the undo puts back
--    only those.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS batch74_cost_fixes (fix text PRIMARY KEY, done_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE batch74_cost_fixes ENABLE ROW LEVEL SECURITY;

-- Organic Cotton Pads: one pack of 80 for ৳200 = ৳2.50 a pad.
WITH u AS (
  UPDATE kaarbar_items
     SET cost_per_pack = 2.50, unit_costs = jsonb_set(unit_costs, '{pcs}', '2.5'::jsonb), updated_at = now()
   WHERE id = '9e1befe9-5725-41a4-a9f6-3e3864cf7c87' AND cost_per_pack = 200 AND unit_costs ->> 'pcs' = '200'
  RETURNING 1)
INSERT INTO batch74_cost_fixes (fix) SELECT 'cotton_pads_item' FROM u ON CONFLICT DO NOTHING;
WITH u AS (
  UPDATE product_buying_prices SET unit_cost_bdt = 2.50, updated_at = now()
   WHERE id = '0838e57e-58e9-4c14-abcf-2a7ebf41c8c9' AND unit_cost_bdt = 200
  RETURNING 1)
INSERT INTO batch74_cost_fixes (fix) SELECT 'cotton_pads_buying_price' FROM u ON CONFLICT DO NOTHING;
-- Blackmores Fish Oil 1000 | 400: ৳7 a capsule ("it was 7 tk a piece").
WITH u AS (
  UPDATE kaarbar_items SET unit_costs = jsonb_set(unit_costs, '{pcs}', '7'::jsonb), updated_at = now()
   WHERE id = '6261cb25-8fae-414d-8841-caead26c5da8' AND unit_costs ->> 'pcs' = '18'
  RETURNING 1)
INSERT INTO batch74_cost_fixes (fix) SELECT 'fish_oil' FROM u ON CONFLICT DO NOTHING;
-- BoJ Revive Eye Serum 10 ml: one third of the 30 ml cost.
WITH u AS (
  UPDATE kaarbar_items SET cost_per_pack = 393.33, updated_at = now()
   WHERE id = '582c1762-c5f7-4829-b0a2-a761b9533af6' AND cost_per_pack = 1180
  RETURNING 1)
INSERT INTO batch74_cost_fixes (fix) SELECT 'boj_eye_serum' FROM u ON CONFLICT DO NOTHING;
-- Surgical hair cap: ৳1 a cap.
WITH u AS (
  UPDATE kaarbar_items SET unit_costs = jsonb_set(unit_costs, '{pcs}', '1'::jsonb), updated_at = now()
   WHERE id = '15c077dc-ec4f-4014-ab70-1d292d25e982' AND unit_costs ->> 'pcs' = '5'
  RETURNING 1)
INSERT INTO batch74_cost_fixes (fix) SELECT 'hair_cap' FROM u ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Columns and rules
-- ---------------------------------------------------------------------------
-- A new order source: an old Kaarbar bill.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_source_check;
ALTER TABLE orders ADD CONSTRAINT orders_source_check
  CHECK (source = ANY (ARRAY['web', 'facebook', 'whatsapp', 'phone', 'shop', 'family', 'other', 'kaarbar']));
-- Customers never see a Kaarbar order: it can never carry a customer login
-- (every customer view of orders goes through orders.customer_id).
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_kaarbar_no_customer;
ALTER TABLE orders ADD CONSTRAINT orders_kaarbar_no_customer
  CHECK (source <> 'kaarbar' OR customer_id IS NULL);

-- A line's cost as it was in Kaarbar.
ALTER TABLE order_item_costs DROP CONSTRAINT IF EXISTS order_item_costs_source_check;
ALTER TABLE order_item_costs ADD CONSTRAINT order_item_costs_source_check
  CHECK (source = ANY (ARRAY['lots', 'buying_price', 'missing', 'kaarbar']));

-- The bill's own payment, and a share of a previous-balance payment.
ALTER TABLE order_payments DROP CONSTRAINT IF EXISTS order_payments_source_check;
ALTER TABLE order_payments ADD CONSTRAINT order_payments_source_check
  CHECK (source = ANY (ARRAY['manual', 'mark_paid', 'status_paid', 'steadfast_cod', 'store_wallet',
                             'kaarbar_bill', 'previous_payment']));
ALTER TABLE order_payments ADD COLUMN IF NOT EXISTS due_payment_id uuid
  REFERENCES customer_due_payments(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_order_payments_due_payment
  ON order_payments (due_payment_id) WHERE due_payment_id IS NOT NULL;

-- The archive remembers what each bill and line became.
ALTER TABLE kaarbar_bills ADD COLUMN IF NOT EXISTS order_id uuid REFERENCES orders(id) ON DELETE SET NULL;
ALTER TABLE kaarbar_bills ADD COLUMN IF NOT EXISTS converted_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS idx_kaarbar_bills_order ON kaarbar_bills (order_id) WHERE order_id IS NOT NULL;
ALTER TABLE kaarbar_bill_lines ADD COLUMN IF NOT EXISTS order_item_id uuid REFERENCES order_items(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- 2b. New helpers: what old Kaarbar orders mean for dues and the cash check,
--     the previous-balance payments applied to them (oldest first), the
--     guards, the cost-fix trigger and the conversion itself.
-- ---------------------------------------------------------------------------

-- For the Money cash check: old Kaarbar orders are inside the previous
-- balances. changed = how much their totals changed since they were bills
-- (an edit; a Cancelled / Returned one asks 0); paid_since = money received
-- on them since the Money start date: not the bill's own payment ("Paid in
-- Kaarbar", inside the opening) and not the previous-balance shares (the
-- previous-balance payment itself is the money).
CREATE OR REPLACE FUNCTION kaarbar_cash_parts()
RETURNS TABLE(changed numeric, paid_since numeric)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    COALESCE((SELECT sum(CASE WHEN o.status IN ('cancelled', 'returned') THEN 0 ELSE o.total END - b.bill_total)
              FROM kaarbar_bills b JOIN orders o ON o.id = b.order_id), 0),
    COALESCE((SELECT sum(CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END)
              FROM order_payments p JOIN orders o ON o.id = p.order_id
              WHERE o.source = 'kaarbar' AND p.source NOT IN ('kaarbar_bill', 'previous_payment')
                AND p.method <> 'store_wallet'
                AND money_start_ts() IS NOT NULL AND p.paid_at >= money_start_ts()), 0);
$$;
REVOKE ALL ON FUNCTION kaarbar_cash_parts() FROM PUBLIC, anon, authenticated;

-- Per customer: the part of the previous balance that now sits on old
-- Kaarbar orders = what the bills still asked when converted, less the
-- previous-balance payments applied to them.
CREATE OR REPLACE FUNCTION kaarbar_covered_by_customer()
RETURNS TABLE(customer_key text, covered numeric)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT k.customer_key,
         sum(b.bill_total - LEAST(COALESCE(b.paid_amount, b.bill_total), b.bill_total) - COALESCE(pp.parts, 0))
  FROM kaarbar_bills b
  JOIN order_customer_keys() k ON k.order_id = b.order_id
  LEFT JOIN (SELECT p.order_id, sum(p.amount) AS parts FROM order_payments p
             WHERE p.due_payment_id IS NOT NULL GROUP BY p.order_id) pp ON pp.order_id = b.order_id
  GROUP BY k.customer_key;
$$;
REVOKE ALL ON FUNCTION kaarbar_covered_by_customer() FROM PUBLIC, anon, authenticated;

-- Paid / Unpaid of old Kaarbar orders, from their payments (like Kaarbar:
-- nothing left to pay = Paid). Touches nothing else on the order.
CREATE OR REPLACE FUNCTION kaarbar_set_payment_status(p_orders uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sync  text := COALESCE(current_setting('app.payments_sync', true), '');
  v_quiet text := COALESCE(current_setting('app.activity_quiet', true), '');
  v_wal   text := COALESCE(current_setting('app.store_wallet_sync', true), '');
BEGIN
  PERFORM set_config('app.payments_sync', 'on', true);
  PERFORM set_config('app.activity_quiet', 'on', true);
  PERFORM set_config('app.store_wallet_sync', 'on', true);
  UPDATE orders o
  SET payment_status = x.st
  FROM (SELECT o2.id,
               CASE WHEN (CASE WHEN o2.status IN ('cancelled', 'returned') THEN 0 ELSE o2.total END)
                         - order_payment_net(o2.id) <= 0 THEN 'paid' ELSE 'unpaid' END AS st
        FROM orders o2 WHERE o2.id = ANY (p_orders) AND o2.source = 'kaarbar') x
  WHERE o.id = x.id AND o.payment_status IS DISTINCT FROM x.st;
  PERFORM set_config('app.payments_sync', v_sync, true);
  PERFORM set_config('app.activity_quiet', v_quiet, true);
  PERFORM set_config('app.store_wallet_sync', v_wal, true);
END;
$$;
REVOKE ALL ON FUNCTION kaarbar_set_payment_status(uuid[]) FROM PUBLIC, anon, authenticated;

-- Applies one customer's previous-balance payments to their unpaid old
-- Kaarbar orders, oldest payment first, oldest order first. Each share is
-- an order payment (source previous_payment) linked to the payment; it is
-- not money again (money_ledger skips it). What is left over stays on the
-- previous balance, as before. Safe to run any time: it rebuilds the
-- shares from scratch. Returns how many shares it made.
CREATE OR REPLACE FUNCTION kaarbar_apply_due_payments(p_customer_key text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_orders uuid[];
  v_d      record;
  v_o      record;
  v_left   numeric;
  v_due    numeric;
  v_take   numeric;
  v_n      integer := 0;
  v_wal    text := COALESCE(current_setting('app.store_wallet_sync', true), '');
BEGIN
  IF p_customer_key IS NULL THEN
    RETURN 0;
  END IF;
  SELECT COALESCE(array_agg(k.order_id), '{}') INTO v_orders
  FROM order_customer_keys() k JOIN orders o ON o.id = k.order_id
  WHERE o.source = 'kaarbar' AND k.customer_key = p_customer_key;

  PERFORM set_config('app.store_wallet_sync', 'on', true);
  PERFORM set_config('app.kaarbar_shares', 'on', true);
  DELETE FROM order_payments p
  WHERE p.due_payment_id IS NOT NULL
    AND (p.order_id = ANY (v_orders)
         OR p.due_payment_id IN (SELECT d.id FROM customer_due_payments d
                                 WHERE money_customer_key_for_phone(d.phone_key) = p_customer_key));

  IF cardinality(v_orders) > 0 THEN
    FOR v_d IN
      SELECT d.* FROM customer_due_payments d
      WHERE money_customer_key_for_phone(d.phone_key) = p_customer_key
      ORDER BY d.paid_date, d.created_at, d.id
    LOOP
      v_left := v_d.amount;
      FOR v_o IN
        SELECT o.id, CASE WHEN o.status IN ('cancelled', 'returned') THEN 0 ELSE o.total END AS basis
        FROM orders o WHERE o.id = ANY (v_orders)
        ORDER BY o.created_at, o.order_number
      LOOP
        EXIT WHEN v_left <= 0;
        v_due := v_o.basis - order_payment_net(v_o.id);
        IF v_due > 0 THEN
          v_take := LEAST(v_left, v_due);
          INSERT INTO order_payments (order_id, kind, amount, method, paid_at, note, source, due_payment_id,
                                      created_by, created_by_username)
          VALUES (v_o.id, 'payment', v_take, 'other', (v_d.paid_date + time '12:00') AT TIME ZONE 'Asia/Dhaka',
                  'Part of the previous-balance payment of ' || to_char(v_d.paid_date, 'FMDD Mon YYYY'),
                  'previous_payment', v_d.id, v_d.created_by, v_d.created_by_username);
          v_left := v_left - v_take;
          v_n := v_n + 1;
        END IF;
      END LOOP;
    END LOOP;
  END IF;
  PERFORM set_config('app.kaarbar_shares', '', true);
  PERFORM set_config('app.store_wallet_sync', v_wal, true);
  PERFORM kaarbar_set_payment_status(v_orders);
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION kaarbar_apply_due_payments(text) FROM PUBLIC, anon, authenticated;

-- A previous-balance payment added, changed, moved (customer merge) or
-- deleted: apply that customer's payments again.
CREATE OR REPLACE FUNCTION kaarbar_due_payment_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM kaarbar_bills WHERE order_id IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    PERFORM kaarbar_apply_due_payments(money_customer_key_for_phone(OLD.phone_key));
  END IF;
  IF TG_OP <> 'DELETE' THEN
    PERFORM kaarbar_apply_due_payments(money_customer_key_for_phone(NEW.phone_key));
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS kaarbar_due_payment_changed ON customer_due_payments;
CREATE TRIGGER kaarbar_due_payment_changed
  AFTER INSERT OR UPDATE OR DELETE ON customer_due_payments
  FOR EACH ROW EXECUTE FUNCTION kaarbar_due_payment_changed();

-- ---------------------------------------------------------------------------
-- The conversion. Every old bill (kind sale, dated before p_before, not yet
-- an order; with p_customer_key only that customer's) becomes an order.
-- Stops with an error, changing nothing, if a bill can't be converted
-- exactly. A new merge calls it for the merged customer.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS kaarbar_convert_bills(date);
CREATE OR REPLACE FUNCTION kaarbar_convert_bills(p_before date DEFAULT '2026-10-01', p_customer_key text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b       record;
  v_l       record;
  v_no      text;
  v_pid     uuid;
  v_name    text;
  v_phone   text;
  v_addr    record;
  v_at      timestamptz;
  v_order   uuid;
  v_item    uuid;
  v_scale   integer;
  v_qty     numeric;
  v_unit    text;
  v_paid    numeric;
  v_list    numeric;
  v_free    numeric;
  v_bills   integer := 0;
  v_lines   integer := 0;
  v_pays    integer := 0;
  v_shares  integer := 0;
  v_key     text;
  v_wrong   text;
BEGIN
  PERFORM set_config('app.activity_quiet', 'on', true);
  PERFORM set_config('app.payments_sync', 'on', true);
  PERFORM set_config('app.store_wallet_sync', 'on', true);
  PERFORM set_config('app.kaarbar_convert', 'on', true);

  FOR v_b IN
    SELECT b.* FROM kaarbar_bills b
    WHERE b.order_id IS NULL AND b.kind = 'sale' AND b.bill_date < p_before
      AND (p_customer_key IS NULL OR b.customer_key = p_customer_key)
    ORDER BY b.bill_date, b.bill_no
  LOOP
    v_no := 'SS' || lpad(regexp_replace(regexp_replace(v_b.bill_no, '\D', '', 'g'), '^0+', ''), 4, '0');
    IF v_no = 'SS0000' THEN
      RAISE EXCEPTION 'Kaarbar bill "%" has no number.', v_b.bill_no;
    END IF;
    IF EXISTS (SELECT 1 FROM orders WHERE order_number = v_no) THEN
      RAISE EXCEPTION 'Order number % is already used (Kaarbar bill %).', v_no, v_b.bill_no;
    END IF;
    IF abs(v_b.items_total - v_b.bill_discount + v_b.delivery - v_b.bill_total) >= 0.005
       OR abs(v_b.items_total - (SELECT COALESCE(sum(l.line_total), 0) FROM kaarbar_bill_lines l WHERE l.bill_id = v_b.id)) >= 0.005 THEN
      RAISE EXCEPTION 'Kaarbar bill % does not add up.', v_b.bill_no;
    END IF;

    -- The customer the bill belongs to on the site.
    v_pid := NULL;
    v_name := NULLIF(trim(v_b.party_name), '');
    v_phone := '';
    IF v_b.customer_key LIKE 'p:%' THEN
      SELECT p.id, COALESCE(v_name, NULLIF(trim(p.full_name), '')), COALESCE(p.phone, v_b.party_phone, '')
      INTO v_pid, v_name, v_phone
      FROM profiles p WHERE p.id = substr(v_b.customer_key, 3)::uuid AND p.role = 'customer';
    ELSIF v_b.customer_key LIKE 'ph:%' THEN
      v_phone := substr(v_b.customer_key, 4);
    ELSIF v_b.customer_key LIKE 'n:%' THEN
      IF v_name IS NULL OR lower(v_name) <> substr(v_b.customer_key, 3) THEN
        v_name := substr(v_b.customer_key, 3);
      END IF;
    END IF;
    SELECT c.full_name, c.division, c.district, c.thana, c.address_line INTO v_addr
    FROM customers c WHERE c.customer_key = v_b.customer_key;
    v_name := COALESCE(v_name, NULLIF(trim(v_addr.full_name), ''), 'Kaarbar customer');

    v_at := (v_b.bill_date + time '12:00') AT TIME ZONE 'Asia/Dhaka';
    INSERT INTO orders (order_number, customer_id, admin_customer_id, customer_name, customer_phone,
                        division, district, thana, address_line, delivery_zone, delivery_fee,
                        subtotal, discount, total, payment_method, payment_status, status, source,
                        collect_mode, stock_released, created_at, updated_at)
    VALUES (v_no, NULL, v_pid, v_name, v_phone,
            COALESCE(v_addr.division, ''), COALESCE(v_addr.district, ''), COALESCE(v_addr.thana, ''),
            COALESCE(v_addr.address_line, ''), 'hand_delivered', v_b.delivery,
            v_b.items_total, v_b.bill_discount, v_b.bill_total, 'cash', 'unpaid', 'delivered', 'kaarbar',
            'pay_later', true, v_at, v_at)
    RETURNING id INTO v_order;

    v_list := 0;
    v_free := 0;
    FOR v_l IN
      SELECT l.*, i.product_id, i.variant_id, kaarbar_line_unit_cost(i, l.unit) AS unit_cost,
             p.name AS pname, COALESCE(pv.image_url, p.image_url) AS image,
             NULLIF(trim(both ' ' from concat_ws(' · ', NULLIF(pv.region, ''), NULLIF(pv.size, ''))), '') AS vlabel
      FROM kaarbar_bill_lines l
      JOIN kaarbar_items i ON i.id = l.item_id
      LEFT JOIN products p ON p.id = i.product_id
      LEFT JOIN product_variants pv ON pv.id = i.variant_id
      WHERE l.bill_id = v_b.id
      ORDER BY l.line_no, l.id
    LOOP
      IF kaarbar_is_delivery_name(v_l.kaarbar_name) THEN
        RAISE EXCEPTION 'Kaarbar bill % has a delivery line ("%"): move it to the bill''s delivery first.', v_b.bill_no, v_l.kaarbar_name;
      END IF;
      -- A line with no cost yet keeps "no cost" (profit counts ৳0 and shows
      -- it as a missing buying price, as before); a later cost fix on the
      -- Kaarbar item reaches it (kaarbar_item_cost_changed).
      IF v_l.product_id IS NULL THEN
        RAISE EXCEPTION 'Kaarbar bill %, line "%": no product.', v_b.bill_no, v_l.kaarbar_name;
      END IF;
      -- Kaarbar units -> the site's loose units (kg is sold in grams).
      v_scale := CASE WHEN v_l.unit = 'kg' THEN 1000 ELSE 1 END;
      v_unit := CASE v_l.unit WHEN 'pcs' THEN 'pcs' WHEN 'ml' THEN 'ml' WHEN 'tbs' THEN 'tab' WHEN 'tab' THEN 'tab'
                              WHEN 'g' THEN 'g' WHEN 'kg' THEN 'g' END;
      IF v_l.unit IS NOT NULL AND v_unit IS NULL THEN
        RAISE EXCEPTION 'Kaarbar bill %, line "%": unknown unit "%".', v_b.bill_no, v_l.kaarbar_name, v_l.unit;
      END IF;
      v_qty := v_l.quantity * v_scale;
      IF v_qty <> trunc(v_qty) OR v_qty <= 0 THEN
        RAISE EXCEPTION 'Kaarbar bill %, line "%": quantity % is not a whole number.', v_b.bill_no, v_l.kaarbar_name, v_l.quantity;
      END IF;
      INSERT INTO order_items (order_id, product_id, variant_id, product_name, variant_label, image_url,
                               list_price, unit_price, quantity, line_total, reason, sold_unit)
      VALUES (v_order, v_l.product_id, v_l.variant_id, COALESCE(v_l.pname, v_l.kaarbar_name), v_l.vlabel, v_l.image,
              round(v_l.rate / v_scale, 2), round(v_l.line_total / v_qty, 2), v_qty::integer, v_l.line_total,
              CASE WHEN round(v_l.line_total / v_qty, 2) < round(v_l.rate / v_scale, 2) THEN 'other' END, v_unit)
      RETURNING id INTO v_item;
      -- The cost profit used for this line before (per site unit).
      INSERT INTO order_item_costs (order_item_id, unit_cost_bdt, source, updated_at)
      VALUES (v_item, v_l.unit_cost / v_scale, 'kaarbar', now())
      ON CONFLICT (order_item_id) DO UPDATE
      SET unit_cost_bdt = EXCLUDED.unit_cost_bdt, source = 'kaarbar', updated_at = now();
      UPDATE kaarbar_bill_lines SET order_item_id = v_item WHERE id = v_l.id;
      v_list := v_list + round(v_l.rate / v_scale, 2) * v_qty;
      IF v_l.line_total = 0 THEN
        v_free := v_free + round(v_l.rate / v_scale, 2) * v_qty;
      END IF;
      v_lines := v_lines + 1;
    END LOOP;
    UPDATE orders SET list_value = v_list, free_value = v_free WHERE id = v_order;

    -- What the customer paid on the bill.
    v_paid := LEAST(COALESCE(v_b.paid_amount, v_b.bill_total), v_b.bill_total);
    IF v_paid > 0 THEN
      INSERT INTO order_payments (order_id, kind, amount, method, paid_at, note, source, created_by_username)
      VALUES (v_order, 'payment', v_paid, 'cash', v_at, 'Paid in Kaarbar (bill ' || v_b.bill_no || ')',
              'kaarbar_bill', 'kaarbar');
      v_pays := v_pays + 1;
    END IF;

    -- The receipt's note becomes the order's private note (staff only).
    IF NULLIF(btrim(COALESCE(v_b.note, '')), '') IS NOT NULL THEN
      INSERT INTO order_private_notes (order_id, admin_note, updated_at)
      VALUES (v_order, v_b.note, now())
      ON CONFLICT (order_id) DO UPDATE SET admin_note = EXCLUDED.admin_note, updated_at = now()
      WHERE NULLIF(btrim(COALESCE(order_private_notes.admin_note, '')), '') IS NULL;
    END IF;

    INSERT INTO order_status_history (order_id, old_status, new_status, changed_at, note, changed_by_username)
    VALUES (v_order, NULL, 'delivered', v_at, 'Old Kaarbar bill ' || v_b.bill_no, 'kaarbar');

    UPDATE kaarbar_bills SET order_id = v_order, converted_at = now() WHERE id = v_b.id;

    -- It must belong to the same customer as the bill.
    SELECT k.customer_key INTO v_key FROM order_customer_keys() k WHERE k.order_id = v_order;
    IF v_key IS DISTINCT FROM v_b.customer_key THEN
      RAISE EXCEPTION 'Kaarbar bill % would belong to % instead of %.', v_b.bill_no, v_key, v_b.customer_key;
    END IF;
    v_bills := v_bills + 1;
  END LOOP;

  -- Previous-balance payments, oldest first, for every customer with old
  -- orders (only the merged customer on a merge).
  FOR v_key IN
    SELECT DISTINCT k.customer_key FROM order_customer_keys() k JOIN orders o ON o.id = k.order_id
    WHERE o.source = 'kaarbar' AND (p_customer_key IS NULL OR k.customer_key = p_customer_key)
  LOOP
    v_shares := v_shares + kaarbar_apply_due_payments(v_key);
  END LOOP;
  PERFORM kaarbar_set_payment_status(ARRAY(
    SELECT k.order_id FROM order_customer_keys() k JOIN orders o ON o.id = k.order_id
    WHERE o.source = 'kaarbar' AND (p_customer_key IS NULL OR k.customer_key = p_customer_key)));

  -- Every line's cost is the Kaarbar cost, and no stock was taken.
  SELECT string_agg(o.order_number, ', ') INTO v_wrong
  FROM orders o
  WHERE o.source = 'kaarbar'
    AND (EXISTS (SELECT 1 FROM order_item_lots x WHERE x.order_id = o.id)
         OR EXISTS (SELECT 1 FROM stock_shortfalls x WHERE x.order_id = o.id)
         OR EXISTS (SELECT 1 FROM order_items oi LEFT JOIN order_item_costs c ON c.order_item_id = oi.id
                    WHERE oi.order_id = o.id AND c.source IS DISTINCT FROM 'kaarbar'
                      AND EXISTS (SELECT 1 FROM kaarbar_bill_lines l WHERE l.order_item_id = oi.id)));
  IF v_wrong IS NOT NULL THEN
    RAISE EXCEPTION 'Stock or cost went wrong on: %', v_wrong;
  END IF;

  PERFORM set_config('app.activity_quiet', '', true);
  PERFORM set_config('app.payments_sync', '', true);
  PERFORM set_config('app.store_wallet_sync', '', true);
  PERFORM set_config('app.kaarbar_convert', '', true);
  RETURN jsonb_build_object('bills', v_bills, 'lines', v_lines, 'bill_payments', v_pays,
                            'previous_payment_shares', v_shares,
                            'kaarbar_orders', (SELECT count(*) FROM orders WHERE source = 'kaarbar'));
END;
$$;
REVOKE ALL ON FUNCTION kaarbar_convert_bills(date, text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Guards, in the database (every screen and function goes through them).
-- An old Kaarbar order: made only by the conversion; stays Delivered; its
-- source, customer and stock flag never change; never booked on Steadfast;
-- removed only by Undo merge. Editing lines, prices, discount and delivery
-- stays allowed.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION kaarbar_order_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.source = 'kaarbar' AND COALESCE(current_setting('app.kaarbar_convert', true), '') <> 'on' THEN
      RAISE EXCEPTION 'Kaarbar orders are made only from merged Kaarbar bills.';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.source = 'kaarbar' AND COALESCE(current_setting('app.kaarbar_remove', true), '') <> 'on' THEN
      RAISE EXCEPTION 'Use Undo merge on the customer to remove old Kaarbar bills.';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.source IS DISTINCT FROM OLD.source AND (OLD.source = 'kaarbar' OR NEW.source = 'kaarbar') THEN
    RAISE EXCEPTION 'The source of an old Kaarbar order can''t change, and no order can become one.';
  END IF;
  IF OLD.source = 'kaarbar' THEN
    IF NEW.status IS DISTINCT FROM OLD.status OR NEW.stock_released IS DISTINCT FROM OLD.stock_released THEN
      RAISE EXCEPTION 'Old Kaarbar orders stay Delivered.';
    END IF;
    IF NEW.steadfast_consignment_id IS DISTINCT FROM OLD.steadfast_consignment_id THEN
      RAISE EXCEPTION 'Old Kaarbar orders can''t be booked on Steadfast.';
    END IF;
    IF NEW.customer_id IS DISTINCT FROM OLD.customer_id OR NEW.admin_customer_id IS DISTINCT FROM OLD.admin_customer_id
       OR NEW.customer_phone IS DISTINCT FROM OLD.customer_phone THEN
      RAISE EXCEPTION 'An old Kaarbar order stays with its customer. Use Undo merge on the customer to remove it.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS kaarbar_order_guard ON orders;
CREATE TRIGGER kaarbar_order_guard
  BEFORE INSERT OR UPDATE OR DELETE ON orders
  FOR EACH ROW EXECUTE FUNCTION kaarbar_order_guard();

-- "Paid in Kaarbar" and previous-balance shares are history: they can't be
-- edited or deleted by hand. They go with their order (Undo merge) or with
-- the previous-balance payment they came from.
CREATE OR REPLACE FUNCTION kaarbar_payment_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.source NOT IN ('kaarbar_bill', 'previous_payment')
     OR COALESCE(current_setting('app.kaarbar_remove', true), '') = 'on'
     OR COALESCE(current_setting('app.kaarbar_shares', true), '') = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE'
     AND (NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = OLD.order_id)
          OR (OLD.due_payment_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM customer_due_payments d WHERE d.id = OLD.due_payment_id))) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'This payment comes from the old Kaarbar bill or a previous-balance payment, so it can''t be changed here.';
END;
$$;
DROP TRIGGER IF EXISTS kaarbar_payment_guard ON order_payments;
CREATE TRIGGER kaarbar_payment_guard
  BEFORE UPDATE OR DELETE ON order_payments
  FOR EACH ROW EXECUTE FUNCTION kaarbar_payment_guard();

-- A later cost fix on a Kaarbar item reaches every converted line of it,
-- worked out exactly as the conversion did (kg is stored per gram).
CREATE OR REPLACE FUNCTION kaarbar_item_cost_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE order_item_costs c
  SET unit_cost_bdt = x.cost, updated_at = now()
  FROM (SELECT l.order_item_id AS item, kaarbar_line_unit_cost(NEW, l.unit) / CASE WHEN l.unit = 'kg' THEN 1000 ELSE 1 END AS cost
        FROM kaarbar_bill_lines l
        WHERE l.item_id = NEW.id AND l.order_item_id IS NOT NULL) x
  WHERE c.order_item_id = x.item AND c.source = 'kaarbar' AND c.unit_cost_bdt IS DISTINCT FROM x.cost;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS kaarbar_item_cost_changed ON kaarbar_items;
CREATE TRIGGER kaarbar_item_cost_changed
  AFTER UPDATE OF cost_per_pack, unit_costs ON kaarbar_items
  FOR EACH ROW
  WHEN (OLD.cost_per_pack IS DISTINCT FROM NEW.cost_per_pack OR OLD.unit_costs IS DISTINCT FROM NEW.unit_costs)
  EXECUTE FUNCTION kaarbar_item_cost_changed();

-- ---------------------------------------------------------------------------
-- 2c. Existing functions, each changed only where marked "Batch 74".
-- ---------------------------------------------------------------------------

-- notify_telegram_order
CREATE OR REPLACE FUNCTION public.notify_telegram_order()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_secret text;
BEGIN
  -- Batch 74: an old Kaarbar bill turned into an order is history; it never
  -- sends an alert (not when it is made, not when it is edited).
  IF NEW.source = 'kaarbar' THEN
    RETURN NULL;
  END IF;
  SELECT decrypted_secret INTO v_secret
  FROM vault.decrypted_secrets WHERE name = 'notify_telegram_order_secret';
  IF v_secret IS NULL THEN
    RAISE WARNING 'notify_telegram_order: Vault secret missing, alert not sent';
    RETURN NULL;
  END IF;
  PERFORM net.http_post(
    url := 'https://afkgkpuppmwmkyrbheew.supabase.co/functions/v1/notify-telegram-order',
    body := jsonb_build_object(
      'type', TG_OP,
      'table', TG_TABLE_NAME,
      'schema', TG_TABLE_SCHEMA,
      'record', to_jsonb(NEW),
      'old_record', CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE NULL END
    ),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-notify-secret', v_secret
    ),
    timeout_milliseconds := 5000
  );
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify_telegram_order failed: %', SQLERRM;
  RETURN NULL;
END;
$function$;

-- inventory_refresh_item_cost
CREATE OR REPLACE FUNCTION public.inventory_refresh_item_cost(p_item_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_item     order_items%ROWTYPE;
  v_factor   integer;
  v_need     numeric;
  v_units    numeric;
  v_cost     numeric;
  v_bp       numeric;
  v_per_unit numeric;
  v_source   text;
BEGIN
  -- Batch 74: a line of an old Kaarbar bill keeps the cost profit used for
  -- it before (per unit; a quantity change keeps that unit cost).
  IF EXISTS (SELECT 1 FROM order_item_costs WHERE order_item_id = p_item_id AND source = 'kaarbar') THEN
    RETURN;
  END IF;
  SELECT * INTO v_item FROM order_items WHERE id = p_item_id;
  IF NOT FOUND OR v_item.product_id IS NULL OR v_item.quantity <= 0 THEN
    RETURN;
  END IF;
  v_factor := inventory_item_factor(v_item);
  v_need := v_item.quantity * v_factor;
  SELECT COALESCE(sum(o.units - o.units_back), 0), COALESCE(sum((o.units - o.units_back) * li.landed_unit_cost_bdt), 0)
  INTO v_units, v_cost
  FROM order_item_lots o JOIN lot_items li ON li.id = o.lot_item_id
  WHERE o.order_item_id = p_item_id AND o.units > o.units_back AND li.landed_unit_cost_bdt > 0;
  v_bp := inventory_buying_price(v_item.product_id, v_item.variant_id);

  IF v_units > 0 AND v_units >= v_need THEN
    v_per_unit := v_cost / v_units;
    v_source := 'lots';
  ELSIF v_units > 0 AND v_bp IS NOT NULL THEN
    v_per_unit := (v_cost + (v_need - v_units) * v_bp) / v_need;
    v_source := 'lots';
  ELSIF v_units > 0 THEN
    v_per_unit := v_cost / v_units;
    v_source := 'lots';
  ELSIF v_bp IS NOT NULL THEN
    v_per_unit := v_bp;
    v_source := 'buying_price';
  ELSE
    INSERT INTO order_item_costs (order_item_id, unit_cost_bdt, source)
    VALUES (p_item_id, NULL, 'missing')
    ON CONFLICT (order_item_id) DO NOTHING;
    RETURN;
  END IF;

  INSERT INTO order_item_costs (order_item_id, unit_cost_bdt, source, updated_at)
  VALUES (p_item_id, round(v_per_unit * v_factor, 6), v_source, now())
  ON CONFLICT (order_item_id) DO UPDATE
  SET unit_cost_bdt = EXCLUDED.unit_cost_bdt, source = EXCLUDED.source, updated_at = now()
  WHERE order_item_costs.unit_cost_bdt IS DISTINCT FROM EXCLUDED.unit_cost_bdt
     OR order_item_costs.source IS DISTINCT FROM EXCLUDED.source;
END;
$function$;

-- kaarbar_old_lines
CREATE OR REPLACE FUNCTION public.kaarbar_old_lines(p_from date, p_to date)
 RETURNS TABLE(bill_id uuid, bill_date date, line_id uuid, item_id uuid, product_id uuid, variant_id uuid, label text, quantity numeric, unit text, sign integer, line_total numeric, discount_share numeric, sale numeric, cost numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH lines AS (
    SELECT b.id AS bid, b.bill_date AS bdate, CASE WHEN b.kind = 'return' THEN -1 ELSE 1 END AS sg,
           b.bill_discount, l.id AS lid, l.item_id AS iid, i.product_id AS pid, i.variant_id AS vid,
           COALESCE(report_unit_label(i.product_id, i.variant_id), l.kaarbar_name) AS lbl,
           l.quantity AS qty, l.unit AS u, l.line_total AS lt,
           l.quantity * COALESCE(kaarbar_line_unit_cost(i, l.unit), 0) AS c
    FROM kaarbar_bills b
    JOIN kaarbar_bill_lines l ON l.bill_id = b.id
    JOIN kaarbar_items i ON i.id = l.item_id
    WHERE b.bill_date BETWEEN p_from AND p_to
      AND b.order_id IS NULL  -- Batch 74: a converted bill counts as its order
  ), paisa AS (
    SELECT x.*, round(x.lt * 100) AS lp, round(x.bill_discount * 100) AS dp,
           sum(round(x.lt * 100)) OVER (PARTITION BY x.bid) AS tp
    FROM lines x
  ), floors AS (
    SELECT p.*,
           CASE WHEN p.tp > 0 THEN div(LEAST(p.dp, p.tp) * p.lp, p.tp) ELSE 0 END AS d_floor,
           CASE WHEN p.tp > 0 THEN mod(LEAST(p.dp, p.tp) * p.lp, p.tp) ELSE 0 END AS d_rem
    FROM paisa p
  ), ranked AS (
    SELECT f.*,
           row_number() OVER (PARTITION BY f.bid ORDER BY f.d_rem DESC, f.lid) AS d_rank,
           LEAST(f.dp, f.tp) - sum(f.d_floor) OVER (PARTITION BY f.bid) AS d_left
    FROM floors f
  )
  SELECT r.bid, r.bdate, r.lid, r.iid, r.pid, r.vid, r.lbl, r.qty, r.u, r.sg, r.lt,
         (r.d_floor + CASE WHEN r.d_rank <= r.d_left THEN 1 ELSE 0 END) / 100.0,
         r.sg * (r.lp - r.d_floor - CASE WHEN r.d_rank <= r.d_left THEN 1 ELSE 0 END) / 100.0,
         r.sg * round(r.c, 2)
  FROM ranked r;
$function$;

-- kaarbar_old_parts
CREATE OR REPLACE FUNCTION public.kaarbar_old_parts(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH b AS (
    SELECT count(*) AS bills,
           COALESCE(sum(CASE WHEN kind = 'return' THEN -items_total ELSE items_total END), 0) AS gross,
           COALESCE(sum(CASE WHEN kind = 'return' THEN -bill_discount ELSE bill_discount END), 0) AS disc,
           COALESCE(sum(CASE WHEN kind = 'return' THEN -delivery ELSE delivery END), 0) AS delivery
    FROM kaarbar_bills
    WHERE bill_date BETWEEN p_from AND p_to
      AND order_id IS NULL  -- Batch 74: a converted bill counts as its order
  ), c AS (
    SELECT COALESCE(sum(x.cost) FILTER (WHERE NOT d.dl), 0) AS cost,
           COALESCE(round(sum(x.sale) FILTER (WHERE d.dl), 2), 0) AS dl_sale,
           count(*) FILTER (WHERE d.dl) AS dl_lines
    FROM kaarbar_old_lines(p_from, p_to) x
    CROSS JOIN LATERAL (SELECT kaarbar_line_is_delivery(x.line_id) AS dl) d
  )
  SELECT jsonb_build_object(
    'old_bills', b.bills,
    'old_sales_gross', b.gross,
    'old_bill_discounts', b.disc,
    'old_sales', b.gross - b.disc - c.dl_sale,
    'old_cost', c.cost,
    'old_delivery', b.delivery + c.dl_sale,
    'old_delivery_lines', c.dl_sale,
    'old_delivery_line_count', c.dl_lines,
    'old_profit', b.gross - b.disc - c.cost + b.delivery)
  FROM b, c;
$function$;

-- profit_month
CREATE OR REPLACE FUNCTION public.profit_month(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_today   date := inventory_dhaka_today();
  v_all     boolean := p_from IS NULL;
  v_from    date := p_from;
  v_to      date := COALESCE(p_to, inventory_dhaka_today());
  v_c       jsonb;
  v_old     jsonb;
  v_own_ok  boolean := staff_can('owner_use');
  v_bills   integer;
  v_orders  integer;
  v_sales   jsonb;
  v_exp     jsonb;
  v_sum_s   numeric;
  v_sum_e   numeric;
  v_due     numeric;
  v_due_n   integer;
  v_missing integer;
BEGIN
  IF NOT staff_can('view_profit_costs') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF v_all THEN
    -- From the very first record to today (or a later dated entry).
    v_from := LEAST((SELECT min((created_at AT TIME ZONE 'Asia/Dhaka')::date) FROM orders),
                    (SELECT min(bill_date) FROM kaarbar_bills),
                    (SELECT min(entry_date) FROM money_movements WHERE type = 'expense'),
                    (SELECT min(write_date) FROM stock_write_offs),
                    (SELECT min(adj_date) FROM cost_adjustments),
                    (SELECT min((paid_at AT TIME ZONE 'Asia/Dhaka')::date) FROM steadfast_payouts),
                    v_today);
    v_to := GREATEST(v_today,
                     (SELECT max((created_at AT TIME ZONE 'Asia/Dhaka')::date) FROM orders),
                     (SELECT max(bill_date) FROM kaarbar_bills),
                     (SELECT max(entry_date) FROM money_movements WHERE type = 'expense'),
                     (SELECT max(write_date) FROM stock_write_offs),
                     (SELECT max(adj_date) FROM cost_adjustments));
  END IF;
  IF v_from IS NULL OR v_to < v_from THEN
    RAISE EXCEPTION 'Pick a date range.';
  END IF;

  v_c := profit_parts_core(v_from, v_to);
  v_old := v_c -> 'old';
  SELECT count(*) INTO v_bills FROM kaarbar_bills WHERE kind <> 'return' AND bill_date BETWEEN v_from AND v_to
    AND order_id IS NULL;
  v_orders := (v_c ->> 'orders')::integer + v_bills;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('key', l.key, 'label', l.label, 'hint', l.hint, 'amount', l.amount)
                            ORDER BY l.amount DESC, l.label), '[]'::jsonb),
         COALESCE(sum(l.amount), 0)
  INTO v_sales, v_sum_s
  FROM (VALUES
    ('products', 'Products sold', CASE WHEN v_orders = 1 THEN '1 order' ELSE v_orders || ' orders' END,
     (v_c ->> 'sales')::numeric + (v_old ->> 'old_sales')::numeric),
    ('delivery', 'Delivery charge collected', NULL,
     (v_c ->> 'delivery')::numeric + (v_old ->> 'old_delivery')::numeric)
  ) AS l(key, label, hint, amount)
  WHERE l.amount <> 0;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('key', l.key, 'label', l.label, 'hint', l.hint, 'amount', l.amount)
                            ORDER BY l.amount DESC, l.label), '[]'::jsonb),
         COALESCE(sum(l.amount), 0)
  INTO v_exp, v_sum_e
  FROM (
    SELECT 'product_cost' AS key, 'Product cost' AS label, 'Buying price of items sold' AS hint,
           (v_c ->> 'cost')::numeric + (v_old ->> 'old_cost')::numeric AS amount
    UNION ALL
    SELECT 'courier', 'Courier charges', 'Steadfast, incl. returns',
           (v_c ->> 'courier_orders')::numeric + (v_c ->> 'courier_no_order')::numeric
    UNION ALL
    SELECT 'cat:' || COALESCE(c.id::text, 'other'), COALESCE(c.name, 'Other'), NULL, -sum(m.amount)
    FROM money_movements m LEFT JOIN money_categories c ON c.id = m.category_id
    WHERE m.type = 'expense' AND m.entry_date BETWEEN v_from AND v_to
    GROUP BY c.id, c.name
    UNION ALL
    SELECT 'damaged', 'Damaged / written off', NULL,
           (v_c ->> 'write_offs')::numeric - CASE WHEN v_own_ok THEN (v_c ->> 'own_use')::numeric ELSE 0 END
    UNION ALL
    SELECT 'own_use', 'Taken for myself', NULL,
           CASE WHEN v_own_ok THEN (v_c ->> 'own_use')::numeric ELSE 0 END
    UNION ALL
    SELECT 'cost_fix', 'Cost corrections', NULL, (v_c ->> 'adjustments')::numeric
  ) l
  WHERE l.amount <> 0;

  -- Due: what is still owed today (the per-order rule of Money's customer
  -- dues). A month: its orders that are sales. All time: everything Money
  -- shows under "To receive (customers)", previous balances included.
  IF v_all THEN
    SELECT COALESCE(sum(k.due), 0), count(*) FILTER (WHERE k.due > 0) INTO v_due, v_due_n
    FROM order_customer_keys() k;
    v_due := v_due + COALESCE((SELECT sum(amount) FROM customer_opening_dues), 0)
             - COALESCE((SELECT sum(amount) FROM customer_due_payments), 0)
             + COALESCE((SELECT sum(amount_change) FROM customer_previous_corrections), 0)
             -- Batch 74: the part of the previous balances now on old Kaarbar orders.
             - COALESCE((SELECT sum(c.covered) FROM kaarbar_covered_by_customer() c), 0);
  ELSE
    SELECT COALESCE(sum(k.due), 0), count(*) FILTER (WHERE k.due > 0) INTO v_due, v_due_n
    FROM order_customer_keys() k JOIN orders o ON o.id = k.order_id
    WHERE o.status NOT IN ('cancelled', 'returned')
      AND o.created_at >= (v_from::timestamp AT TIME ZONE 'Asia/Dhaka')
      AND o.created_at < ((v_to + 1)::timestamp AT TIME ZONE 'Asia/Dhaka');
  END IF;

  -- Products with no buying price among the lines that are sales in the
  -- dates (website and old Kaarbar lines; a Kaarbar delivery line is not a
  -- product).
  SELECT count(*) INTO v_missing FROM (
    SELECT c.product_id, c.variant_id, CASE WHEN c.product_id IS NULL THEN c.label END AS lbl
    FROM inventory_item_costs(ARRAY(
           SELECT o.id FROM orders o
           WHERE o.status NOT IN ('cancelled', 'returned')
             AND o.created_at >= (v_from::timestamp AT TIME ZONE 'Asia/Dhaka')
             AND o.created_at < ((v_to + 1)::timestamp AT TIME ZONE 'Asia/Dhaka'))) c
    WHERE NOT c.costed
    UNION
    SELECT i.product_id, i.variant_id, CASE WHEN i.product_id IS NULL THEN l.kaarbar_name END
    FROM kaarbar_bills b
    JOIN kaarbar_bill_lines l ON l.bill_id = b.id
    JOIN kaarbar_items i ON i.id = l.item_id
    WHERE b.bill_date BETWEEN v_from AND v_to
      AND b.order_id IS NULL
      AND kaarbar_line_unit_cost(i, l.unit) IS NULL
      AND NOT kaarbar_line_is_delivery(l.id)
  ) x;

  RETURN jsonb_build_object(
    'from', v_from, 'to', v_to, 'all_time', v_all,
    'orders', v_orders,
    'cancelled_returned', (v_c ->> 'cancelled_returned')::integer,
    'sales', v_sum_s,
    'expenses', v_sum_e,
    'profit', v_sum_s - v_sum_e,
    'due', v_due,
    'due_orders', v_due_n,
    'waiting_courier', (v_c ->> 'waiting_courier')::integer,
    'estimated', (v_c ->> 'waiting_courier')::integer > 0 OR (v_c ->> 'provisional')::numeric > 0,
    'missing_price_products', v_missing,
    'sales_lines', v_sales,
    'expense_lines', v_exp);
END;
$function$;

-- inventory_sales_profit_core_cash
CREATE OR REPLACE FUNCTION public.inventory_sales_profit_core_cash(p_from date, p_to date, p_for_money boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_start    date := money_start_date();
  v_ts       timestamptz := money_start_ts();
  v_ids      uuid[];
  v_orders   jsonb;
  v_products jsonb;
  v_adjust   jsonb;
  v_totals   jsonb;
  v_adj_sum  numeric;
  v_ret      numeric;
  v_ret_n    integer;
  v_fix      record;
  v_posted   numeric;
BEGIN
  IF NOT staff_can('view_profit_costs') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RAISE EXCEPTION 'Pick a date range.';
  END IF;

  -- Orders that count in these dates, on or after the money start date.
  SELECT COALESCE(array_agg(o.id), '{}') INTO v_ids
  FROM orders o
  LEFT JOIN order_courier_costs cc ON cc.order_id = o.id
  CROSS JOIN LATERAL (SELECT COALESCE(inventory_order_counted_at(o.id, o.status),
                                     CASE WHEN o.status = 'cancelled' THEN cc.paid_at END) AS at) x
  WHERE o.source <> 'kaarbar'  -- Batch 74: old bills are inside the opening
    AND (o.status IN ('delivered', 'returned') OR (o.status = 'cancelled' AND cc.order_id IS NOT NULL))
    AND (x.at AT TIME ZONE 'Asia/Dhaka')::date BETWEEN p_from AND p_to
    AND (v_ts IS NULL OR x.at >= v_ts);

  CREATE TEMP TABLE IF NOT EXISTS _sp58_orders (
    id uuid, order_number text, status text, counted_at timestamptz, sale numeric, discount numeric,
    delivery numeric, courier numeric, courier_known boolean, courier_kind text, cost numeric,
    provisional numeric, costed boolean, items_missing integer
  ) ON COMMIT DROP;
  TRUNCATE _sp58_orders;
  INSERT INTO _sp58_orders (id, order_number, status, counted_at, sale, discount, delivery, courier, courier_known,
                            courier_kind, cost, provisional, costed, items_missing)
  SELECT p.order_id, p.order_number, p.status, p.counted_at, p.sale, p.discount, p.delivery, p.courier, p.courier_known,
         p.courier_kind, p.cost, p.provisional, p.costed, p.items_missing
  FROM money_order_parts_for(v_ids) p;

  CREATE TEMP TABLE IF NOT EXISTS _sp_items (
    order_item_id uuid, order_id uuid, product_id uuid, variant_id uuid, label text, line_total numeric,
    units integer, cost numeric, provisional numeric, costed boolean
  ) ON COMMIT DROP;
  TRUNCATE _sp_items;
  INSERT INTO _sp_items SELECT * FROM inventory_item_costs(v_ids);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'order_id', id, 'order_number', order_number, 'status', status, 'counted_at', counted_at,
           'sale', sale, 'cost', cost, 'provisional', provisional, 'delivery', delivery,
           'courier', courier, 'courier_known', courier_known, 'courier_kind', courier_kind,
           'costed', items_missing = 0, 'items_missing', items_missing,
           'profit', sale - cost + delivery - courier,
           'margin', CASE WHEN sale > 0 THEN round((sale - cost + delivery - courier) / sale * 100, 1) END)
         ORDER BY counted_at DESC, order_number DESC), '[]'::jsonb)
  INTO v_orders FROM _sp58_orders;

  -- Per product: every delivered order (a line with no cost counts ৳0).
  WITH lines AS (
    SELECT i.*, o.discount AS order_discount, o.id AS oid
    FROM _sp_items i JOIN _sp58_orders o ON o.id = i.order_id
    WHERE o.status = 'delivered'
  ), paisa AS (
    SELECT l.*, round(l.line_total * 100) AS lp, round(l.order_discount * 100) AS dp,
           sum(round(l.line_total * 100)) OVER (PARTITION BY l.oid) AS tp
    FROM lines l
  ), floors AS (
    SELECT p.*,
           CASE WHEN p.tp > 0 THEN div(LEAST(p.dp, p.tp) * p.lp, p.tp) ELSE 0 END AS d_floor,
           CASE WHEN p.tp > 0 THEN mod(LEAST(p.dp, p.tp) * p.lp, p.tp) ELSE 0 END AS d_rem
    FROM paisa p
  ), ranked AS (
    SELECT f.*,
           row_number() OVER (PARTITION BY f.oid ORDER BY f.d_rem DESC, f.order_item_id) AS d_rank,
           LEAST(f.dp, f.tp) - sum(f.d_floor) OVER (PARTITION BY f.oid) AS d_left
    FROM floors f
  ), shared AS (
    SELECT r.product_id, r.variant_id, r.label, r.units, r.cost,
           (r.lp - r.d_floor - CASE WHEN r.d_rank <= r.d_left THEN 1 ELSE 0 END) / 100.0 AS sale
    FROM ranked r
  ), per_product AS (
    SELECT s.product_id, s.variant_id, min(s.label) AS label, sum(s.units)::bigint AS units,
           round(sum(s.sale), 2) AS sales, round(sum(s.cost), 2) AS cost
    FROM shared s
    GROUP BY s.product_id, s.variant_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'product_id', product_id, 'variant_id', variant_id, 'label', label, 'units', units,
           'stock_unit', inventory_stock_unit(product_id, variant_id),
           'pack_size', inventory_pack_size(product_id, variant_id),
           'sales', sales, 'cost', cost, 'profit', sales - cost,
           'margin', CASE WHEN sales > 0 THEN round((sales - cost) / sales * 100, 1) END)
         ORDER BY sales - cost DESC, label), '[]'::jsonb)
  INTO v_products FROM per_product;

  SELECT COALESCE(sum(amount_bdt), 0),
         COALESCE(jsonb_agg(jsonb_build_object('date', adj_date, 'amount', amount_bdt, 'reason', reason, 'note', note)
                            ORDER BY adj_date, created_at), '[]'::jsonb)
  INTO v_adj_sum, v_adjust
  FROM cost_adjustments WHERE adj_date BETWEEN p_from AND p_to
    AND (v_start IS NULL OR adj_date >= v_start)
    -- Batch 45: a sale's cost is stored on the sale; these old corrections
    -- are already inside it.
    AND reason NOT IN ('late_bill', 'shortfall_filled', 'given_back');

  -- Locked months: an order counted in a locked month keeps the numbers
  -- it had when the month was locked; the later change is posted on the
  -- day it happened (money_lock_adjustments).
  SELECT COALESCE(sum(d_sale), 0) AS s, COALESCE(sum(d_cost), 0) AS c,
         COALESCE(sum(d_delivery), 0) AS d, COALESCE(sum(d_courier), 0) AS k
  INTO v_fix
  FROM money_lock_adjustments
  WHERE affects_date BETWEEN p_from AND p_to AND (v_start IS NULL OR affects_date >= v_start);
  SELECT COALESCE(sum(amount), 0) INTO v_posted
  FROM money_lock_adjustments
  WHERE posted_date BETWEEN p_from AND p_to AND (v_start IS NULL OR posted_date >= v_start);

  SELECT jsonb_build_object(
           'orders', count(*),
           'uncosted_orders', count(*) FILTER (WHERE status = 'delivered' AND items_missing > 0),
           'items_missing_cost', COALESCE(sum(items_missing), 0),
           'sales', COALESCE(sum(sale), 0) - v_fix.s,
           'cost', COALESCE(sum(cost), 0) - v_fix.c,
           'provisional', COALESCE(sum(provisional), 0),
           'delivery', COALESCE(sum(delivery), 0) - v_fix.d,
           'courier', COALESCE(sum(courier), 0) - v_fix.k,
           'adjustments', v_adj_sum,
           'locked_adjustments', v_posted)
  INTO v_totals FROM _sp58_orders;

  -- Batch 46: a returned parcel whose order was deleted (its payout line is
  -- marked "returned"): no sale; Steadfast's charge is a courier cost on
  -- the payout's date, with the other returned parcels' charges.
  SELECT COALESCE(sum(i.delivery_charge + i.cod_fee + i.other_deduction + i.bill_paid_separately), 0), count(*)
  INTO v_ret, v_ret_n
  FROM steadfast_payout_items i JOIN steadfast_payouts sp ON sp.id = i.payout_id
  WHERE i.line_kind = 'returned' AND i.order_id IS NULL
    AND (sp.paid_at AT TIME ZONE 'Asia/Dhaka')::date BETWEEN p_from AND p_to
    AND (v_ts IS NULL OR sp.paid_at >= v_ts);
  v_totals := v_totals || jsonb_build_object(
    'courier', (v_totals ->> 'courier')::numeric + v_ret,
    'courier_no_order', v_ret, 'returned_no_order', v_ret_n);

  v_totals := v_totals || jsonb_build_object(
    'profit', (v_totals ->> 'sales')::numeric - (v_totals ->> 'cost')::numeric + (v_totals ->> 'delivery')::numeric
              - (v_totals ->> 'courier')::numeric - v_adj_sum + v_posted);
  v_totals := v_totals || jsonb_build_object(
    'margin', CASE WHEN (v_totals ->> 'sales')::numeric > 0
                   THEN round((v_totals ->> 'profit')::numeric / (v_totals ->> 'sales')::numeric * 100, 1) END);

  RETURN jsonb_build_object('from', p_from, 'to', p_to, 'totals', v_totals,
                            'orders', v_orders, 'products', v_products, 'adjustments', v_adjust,
                            'start_date', v_start);
END;
$function$;

-- money_opening_net_worth
CREATE OR REPLACE FUNCTION public.money_opening_net_worth()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_start   date := money_start_date();
  v_ts      timestamptz := money_start_ts();
  v_acc     numeric;
  v_prev    numeric;
  v_stock   numeric;
  v_orders  numeric;
  v_pay     numeric;
  v_wallets numeric;
BEGIN
  IF v_start IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(sum(amount), 0) INTO v_acc FROM money_movements WHERE type = 'opening_balance';
  SELECT COALESCE(sum(amount), 0) INTO v_prev FROM customer_opening_dues;
  SELECT COALESCE(round(sum(li.qty * li.landed_unit_cost_bdt), 2), 0) INTO v_stock
  FROM lot_items li JOIN lots l ON l.id = li.lot_id
  WHERE l.kind = 'opening' OR l.lot_date < v_start;
  -- Site orders placed before the start date: what they were worth then.
  SELECT COALESCE(sum(
           CASE k.kind WHEN 'sold' THEN o.total
                       WHEN 'open' THEN money_order_goods_cost(o.id)
                       ELSE 0 END
           - COALESCE((SELECT sum(CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END)
                       FROM order_payments p WHERE p.order_id = o.id AND p.paid_at < v_ts), 0)), 0)
  INTO v_orders
  FROM orders o
  CROSS JOIN LATERAL (SELECT money_order_opening_kind(o.id) AS kind) k
  WHERE o.created_at < v_ts
    AND o.source <> 'kaarbar';  -- Batch 74: inside previous_balances
  SELECT COALESCE(sum(amount), 0) INTO v_pay FROM money_opening_payables;
  -- Batch 60: customer wallets on the start date.
  SELECT COALESCE(sum(amount), 0) INTO v_wallets FROM store_wallet_entries WHERE entry_date < v_start;
  RETURN jsonb_build_object('accounts', v_acc, 'previous_balances', v_prev, 'stock', v_stock,
                            'site_orders', v_orders, 'payables', v_pay, 'customer_wallets', v_wallets,
                            'total', v_acc + v_prev + v_stock + v_orders - v_pay - v_wallets);
END;
$function$;

-- money_position
CREATE OR REPLACE FUNCTION public.money_position()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_start     date := money_start_date();
  v_ts        timestamptz := money_start_ts();
  v_today     date := inventory_dhaka_today();
  v_accounts  jsonb;
  v_acc_sum   numeric;
  v_sf        numeric;
  v_recv      numeric;
  v_adv       numeric;
  v_prev      numeric;
  v_stock     numeric;
  v_goods     numeric;
  v_goods_old numeric;
  v_open_val  numeric;
  v_short     numeric;
  v_give      numeric;
  v_give_inv  numeric;
  v_give_sup  numeric;
  v_give_oth  numeric;
  v_give_cour numeric;
  v_give_wal  numeric;
  v_wal_corr  numeric := 0;
  v_have      numeric;
  v_owe       numeric;
  v_open      jsonb;
  v_parts     jsonb;
  v_outside   numeric := 0;
  v_out_orders numeric := 0;
  v_out_unm   numeric := 0;
  v_rhs       numeric;
  v_diff      numeric;
  v_first     date;
  v_last_ok   date;
  v_sf_reported numeric;
  v_sf_at     timestamptz;
  v_unplaced  jsonb;
  v_corr      numeric := 0;
  v_k         record;
BEGIN
  SELECT COALESCE(jsonb_agg(jsonb_build_object('account_id', b.account_id, 'name', b.name, 'kind', b.kind,
                    'archived', b.archived, 'balance', b.balance)), '[]'::jsonb),
         COALESCE(sum(b.balance) FILTER (WHERE b.kind <> 'steadfast'), 0),
         COALESCE(sum(b.balance) FILTER (WHERE b.kind = 'steadfast'), 0)
  INTO v_accounts, v_acc_sum, v_sf
  FROM money_account_balances() b;

  -- Customers (per order: owed − paid; Cancelled / Returned owe nothing),
  -- open orders, and orders whose sale is inside the opening balances.
  WITH per AS (
    SELECT o.id, o.status, o.total, money_order_opening_kind(o.id) AS kind,
           (CASE WHEN o.status IN ('cancelled', 'returned') THEN 0 ELSE o.total END) AS basis,
           COALESCE((SELECT sum(CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END)
                     FROM order_payments p WHERE p.order_id = o.id), 0) AS paid
    FROM orders o
    WHERE o.source <> 'kaarbar'  -- Batch 74: counted in previous balances
  ), per2 AS (
    SELECT per.*, CASE WHEN per.kind = 'open' THEN money_order_goods_cost(per.id) ELSE 0 END AS goods
    FROM per
  )
  SELECT COALESCE(sum(GREATEST(basis - paid, 0)), 0),
         COALESCE(sum(GREATEST(paid - basis, 0)), 0),
         COALESCE(sum(total) FILTER (WHERE status IN ('pending', 'confirmed', 'shipped') AND kind NOT IN ('sold', 'closed')), 0),
         COALESCE(sum(goods) FILTER (WHERE status IN ('pending', 'confirmed', 'shipped')), 0),
         -- A sale inside the opening that changed later (e.g. returned).
         COALESCE(sum(basis - total) FILTER (WHERE kind = 'sold'), 0)
         -- Goods of an "open" order that never came back to a lot.
         - COALESCE(sum(goods) FILTER (WHERE status IN ('cancelled', 'returned')), 0)
  INTO v_recv, v_adv, v_open_val, v_goods_old, v_out_orders
  FROM per2;

  SELECT COALESCE(sum(amount), 0) INTO v_prev FROM customer_opening_dues;
  v_prev := v_prev - COALESCE((SELECT sum(amount) FROM customer_due_payments), 0);
  -- Batch 50: previous balances corrected later (no money moved).
  v_corr := COALESCE((SELECT sum(amount_change) FROM customer_previous_corrections), 0);
  v_prev := v_prev + v_corr;
  -- Batch 74: old Kaarbar orders are part of the previous balances: an edit
  -- of one (a sale inside the opening that changed) and money received on
  -- one since the start date change them. Both are 0 when converted.
  SELECT * INTO v_k FROM kaarbar_cash_parts();
  v_prev := v_prev + v_k.changed - v_k.paid_since;
  v_out_orders := v_out_orders + v_k.changed;

  SELECT COALESCE(round(sum(qty_remaining * landed_unit_cost_bdt), 2), 0) INTO v_stock FROM lot_items;

  -- Goods on orders not delivered yet, at the lot row's landed cost (the
  -- same value the stock had before they were taken).
  SELECT COALESCE(round(sum((x.units - x.units_back) * li.landed_unit_cost_bdt), 2), 0) INTO v_goods
  FROM order_item_lots x
  JOIN lot_items li ON li.id = x.lot_item_id
  JOIN orders o ON o.id = x.order_id
  WHERE o.status IN ('pending', 'confirmed', 'shipped');
  v_goods := v_goods + v_goods_old;

  -- Sold without stock: the same cost profit uses for those units.
  SELECT COALESCE(sum(round(s.units * COALESCE(c.unit_cost_bdt, 0) / GREATEST(inventory_item_factor(oi), 1), 2)), 0)
  INTO v_short
  FROM (SELECT order_item_id, sum(units) AS units FROM stock_shortfalls WHERE status = 'open' GROUP BY order_item_id) s
  JOIN order_items oi ON oi.id = s.order_item_id
  JOIN orders o ON o.id = oi.order_id
  LEFT JOIN order_item_costs c ON c.order_item_id = oi.id
  WHERE o.status = 'delivered';

  SELECT COALESCE(sum(owed) FILTER (WHERE kind = 'investor'), 0),
         COALESCE(sum(owed) FILTER (WHERE kind = 'supplier'), 0),
         COALESCE(sum(owed) FILTER (WHERE kind = 'other'), 0),
         COALESCE(sum(owed) FILTER (WHERE kind = 'courier'), 0),
         COALESCE(sum(owed) FILTER (WHERE kind = 'wallet'), 0)
  INTO v_give_inv, v_give_sup, v_give_oth, v_give_cour, v_give_wal
  FROM money_to_give_rows();
  v_give := v_give_inv + v_give_sup + v_give_oth + v_give_cour + v_give_wal;

  v_have := v_acc_sum + v_sf + v_recv + v_prev + v_stock + v_goods;
  v_owe := v_give + v_adv + v_open_val + v_short;

  SELECT current_balance, balance_at INTO v_sf_reported, v_sf_at FROM steadfast_sync_state WHERE id = 1;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('payout_id', p.id, 'paid_at', p.paid_at, 'amount', p.total_amount,
                    'parcels', p.parcel_count) ORDER BY p.paid_at), '[]'::jsonb)
  INTO v_unplaced
  FROM steadfast_payouts p
  WHERE p.total_amount > 0
    AND NOT EXISTS (SELECT 1 FROM money_movements m WHERE m.payout_id = p.id)
    AND (v_start IS NULL OR p.paid_at >= v_ts);

  IF v_start IS NOT NULL THEN
    v_open := money_opening_net_worth();
    v_parts := money_profit_parts_cash(v_start, v_today);
    -- Outside profit: sales inside the opening that changed later, and
    -- Steadfast parcels that match no order.
    SELECT COALESCE(sum(l.amount), 0) INTO v_out_unm
    FROM money_ledger l WHERE l.type IN ('steadfast_unmatched', 'steadfast_courier_only');
    v_outside := v_out_orders + v_out_unm;
    -- Batch 60: wallet corrections (Super Admin) change what is owed with
    -- no money moving, like Batch 50's previous-balance corrections.
    v_wal_corr := COALESCE((SELECT sum(amount) FROM store_wallet_entries
                            WHERE kind = 'correction' AND entry_date >= v_start), 0);

    v_rhs := (v_open ->> 'total')::numeric + (v_parts ->> 'net_profit')::numeric
             - (v_parts ->> 'profit_share')::numeric - (v_parts ->> 'withdrawals')::numeric
             + (v_parts ->> 'owner_money_in')::numeric + (v_parts ->> 'not_shop_money')::numeric
             + (v_parts ->> 'count_differences')::numeric + v_outside + v_corr - v_wal_corr;
    v_diff := round((v_have - v_owe) - v_rhs, 2);

    INSERT INTO money_check_log (check_date, difference, checked_at) VALUES (v_today, v_diff, now())
    ON CONFLICT (check_date) DO UPDATE SET difference = EXCLUDED.difference, checked_at = now();
    -- Batch 58: to the paisa (was ±৳1).
    IF abs(v_diff) >= 0.01 THEN
      SELECT max(check_date) INTO v_last_ok FROM money_check_log WHERE abs(difference) < 0.01 AND check_date < v_today;
      SELECT min(check_date) INTO v_first FROM money_check_log
      WHERE abs(difference) >= 0.01 AND (v_last_ok IS NULL OR check_date > v_last_ok);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'start_date', v_start,
    'accounts', v_accounts,
    'accounts_total', v_acc_sum,
    'with_steadfast', v_sf,
    'steadfast_reported', v_sf_reported,
    'steadfast_reported_at', v_sf_at,
    'unplaced_payouts', v_unplaced,
    'to_receive', v_recv,
    'previous_balances', v_prev,
    'previous_corrections', v_corr,
    'customer_advances', v_adv,
    'stock_value', v_stock,
    'goods_on_open_orders', v_goods,
    'open_orders_value', v_open_val,
    'sold_without_stock', v_short,
    'to_give', v_give,
    'to_give_investors', v_give_inv,
    'to_give_suppliers', v_give_sup,
    'to_give_others', v_give_oth,
    'to_give_courier', v_give_cour,
    'to_give_wallets', v_give_wal,
    'wallet_corrections', v_wal_corr,
    'have', v_have,
    'owe', v_owe,
    'net_worth', v_have - v_owe,
    'opening', v_open,
    'since_start', v_parts,
    'outside_orders', v_out_orders,
    'outside_fees', 0,
    'outside_unmatched', v_out_unm,
    'outside', v_outside,
    'expected', v_rhs,
    'difference', v_diff,
    'balanced', CASE WHEN v_start IS NULL THEN NULL ELSE abs(v_diff) < 0.01 END,
    'first_wrong', v_first);
END;
$function$;

-- money_customer_dues
CREATE OR REPLACE FUNCTION public.money_customer_dues()
 RETURNS TABLE(customer_key text, phone_key text, order_due numeric, previous_left numeric, latest_unpaid_order_id uuid, latest_unpaid_order_number text, last_reminder_at timestamp with time zone, last_reminder_amount numeric, reminders bigint, credit numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
BEGIN
  IF NOT money_can_view() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  RETURN QUERY
  WITH k AS (
    SELECT k.customer_key, k.order_id, k.due, o.created_at, o.order_number, bd_phone_key(o.customer_phone) AS pk,
           o.source AS src,
           -- Paid above what the order asks (a Cancelled / Returned order asks nothing).
           GREATEST(COALESCE((SELECT sum(CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END)
                              FROM order_payments p WHERE p.order_id = o.id), 0)
                    - CASE WHEN o.status IN ('cancelled', 'returned') THEN 0 ELSE o.total END, 0) AS over
    FROM order_customer_keys() k JOIN orders o ON o.id = k.order_id
  ), by_order AS (
    SELECT k.customer_key,
           sum(k.due) AS due,
           sum(k.over) AS over,
           (array_agg(k.pk ORDER BY k.created_at DESC) FILTER (WHERE k.pk IS NOT NULL))[1] AS pk,
           (array_agg(k.order_id ORDER BY k.created_at DESC) FILTER (WHERE k.due > 0 AND k.src <> 'kaarbar'))[1] AS last_id,
           (array_agg(k.order_number ORDER BY k.created_at DESC) FILTER (WHERE k.due > 0 AND k.src <> 'kaarbar'))[1] AS last_no
    FROM k GROUP BY k.customer_key
  ), prev_rows AS (
    SELECT d.phone_key, money_customer_key_for_phone(d.phone_key) AS customer_key, money_previous_left(d.phone_key) AS left_amount
    FROM (SELECT phone_key FROM customer_opening_dues
          UNION SELECT phone_key FROM customer_previous_corrections) d
  ), prev AS (
    -- Batch 55: one row per customer (a customer can now have more than one number).
    SELECT x.customer_key, sum(x.left_amount) AS left_amount,
           (array_agg(x.phone_key ORDER BY EXISTS (SELECT 1 FROM customer_phones cp WHERE cp.phone_key = x.phone_key), x.phone_key))[1] AS phone_key
    FROM prev_rows x GROUP BY x.customer_key
  ), cov AS (
    -- Batch 74: the part of the previous balance now on old Kaarbar orders.
    SELECT c.customer_key, c.covered FROM kaarbar_covered_by_customer() c WHERE c.covered <> 0
  ), keys AS (
    SELECT b.customer_key FROM by_order b
    UNION
    SELECT p.customer_key FROM prev p
    UNION
    SELECT c.customer_key FROM cov c
  )
  SELECT ks.customer_key,
         COALESCE(CASE WHEN EXISTS (SELECT 1 FROM customer_phones cp WHERE cp.customer_key = ks.customer_key)
                       THEN customer_main_phone_key(ks.customer_key) END,
                  b.pk, p.phone_key, CASE WHEN ks.customer_key LIKE 'ph:%' THEN substr(ks.customer_key, 4) END),
         COALESCE(b.due, 0)::numeric,
         (COALESCE(p.left_amount, 0) - COALESCE(cv.covered, 0))::numeric,
         b.last_id, b.last_no,
         r.at, r.amount, COALESCE(r.n, 0),
         (COALESCE(b.over, 0) + GREATEST(-(COALESCE(p.left_amount, 0) - COALESCE(cv.covered, 0)), 0))::numeric
  FROM keys ks
  LEFT JOIN by_order b ON b.customer_key = ks.customer_key
  LEFT JOIN prev p ON p.customer_key = ks.customer_key
  LEFT JOIN cov cv ON cv.customer_key = ks.customer_key
  LEFT JOIN LATERAL (
    SELECT max(x.created_at) AS at,
           (array_agg(x.amount ORDER BY x.created_at DESC))[1] AS amount,
           count(*) AS n
    FROM customer_due_reminders x WHERE x.customer_key = ks.customer_key
  ) r ON true
  WHERE COALESCE(b.due, 0) <> 0 OR (COALESCE(p.left_amount, 0) - COALESCE(cv.covered, 0)) <> 0 OR r.n > 0 OR COALESCE(b.over, 0) <> 0;
END;
$function$;

-- customer_money_totals
CREATE OR REPLACE FUNCTION public.customer_money_totals()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH mp AS (SELECT money_position() AS j)
  SELECT jsonb_build_object(
    -- Batch 74: old Kaarbar orders are inside the previous balances here,
    -- as in money_position().
    'order_due', (SELECT COALESCE(sum(k.due), 0) FROM order_customer_keys() k JOIN orders o ON o.id = k.order_id
                  WHERE o.source <> 'kaarbar'),
    'order_due_by_customer', (SELECT COALESCE(sum(d), 0) FROM (SELECT k.customer_key, sum(k.due) AS d FROM order_customer_keys() k
                                JOIN orders o ON o.id = k.order_id WHERE o.source <> 'kaarbar' GROUP BY k.customer_key) g),
    'previous', COALESCE((SELECT sum(amount) FROM customer_opening_dues), 0)
                - COALESCE((SELECT sum(amount) FROM customer_due_payments), 0)
                + COALESCE((SELECT sum(amount_change) FROM customer_previous_corrections), 0)
                + (SELECT changed - paid_since FROM kaarbar_cash_parts()),
    'previous_by_customer', (SELECT COALESCE(sum(money_previous_left(x.phone_key)), 0) FROM (
        SELECT phone_key FROM customer_opening_dues UNION SELECT phone_key FROM customer_due_payments
        UNION SELECT phone_key FROM customer_previous_corrections) x)
        + (SELECT changed - paid_since FROM kaarbar_cash_parts()),
    'net_worth', (mp.j ->> 'net_worth')::numeric,
    'to_receive', (mp.j ->> 'to_receive')::numeric,
    'previous_balances', (mp.j ->> 'previous_balances')::numeric)
  FROM mp;
$function$;

-- money_lock_order_payments
CREATE OR REPLACE FUNCTION public.money_lock_order_payments()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT money_any_month_locked() THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  -- Batch 74: a share of a previous-balance payment on an old Kaarbar order.
  IF TG_OP = 'DELETE' THEN
    IF OLD.due_payment_id IS NOT NULL THEN
      RETURN OLD;
    END IF;
  ELSIF NEW.due_payment_id IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.order_id IS NOT DISTINCT FROM OLD.order_id
     AND NEW.kind IS NOT DISTINCT FROM OLD.kind
     AND NEW.amount IS NOT DISTINCT FROM OLD.amount
     AND NEW.method IS NOT DISTINCT FROM OLD.method
     AND NEW.paid_at IS NOT DISTINCT FROM OLD.paid_at THEN
    RETURN NEW;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    PERFORM money_lock_refuse(money_dhaka_date(OLD.paid_at), 'a payment');
  END IF;
  IF TG_OP <> 'DELETE' THEN
    PERFORM money_lock_refuse(money_dhaka_date(NEW.paid_at), 'a payment');
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$function$;

-- money_customer_history
CREATE OR REPLACE FUNCTION public.money_customer_history(p_customer_key text, p_phone text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_pk text := bd_phone_key(p_phone);
BEGIN
  IF NOT money_can_view() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  RETURN jsonb_build_object(
    'phone_key', v_pk,
    'previous', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'amount', d.amount, 'at', d.created_at,
                    'choice', d.choice, 'kaarbar_amount', d.kaarbar_amount, 'site_due_then', d.site_due_then) ORDER BY d.created_at)
                  FROM customer_opening_dues d WHERE d.phone_key = v_pk), '[]'::jsonb),
    -- Batch 74: less the part now on old Kaarbar orders.
    'previous_left', CASE WHEN v_pk IS NULL THEN 0 ELSE money_previous_left(v_pk) END
                     - COALESCE((SELECT c.covered FROM kaarbar_covered_by_customer() c WHERE c.customer_key = p_customer_key), 0),
    'previous_on_old_orders', COALESCE((SELECT c.covered FROM kaarbar_covered_by_customer() c WHERE c.customer_key = p_customer_key), 0),
    'corrections', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'at', c.created_at, 'old_amount', c.old_amount,
                    'new_amount', c.new_amount, 'note', c.note, 'by', c.created_by_username) ORDER BY c.created_at DESC)
                  FROM customer_previous_corrections c WHERE c.phone_key = v_pk), '[]'::jsonb),
    'payments', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'amount', p.amount, 'date', p.paid_date,
                    'account', a.name, 'note', p.note, 'by', p.created_by_username) ORDER BY p.paid_date, p.created_at)
                  FROM customer_due_payments p JOIN money_accounts a ON a.id = p.account_id WHERE p.phone_key = v_pk), '[]'::jsonb),
    'reminders', COALESCE((SELECT jsonb_agg(jsonb_build_object('at', r.created_at, 'amount', r.amount, 'how', r.how,
                    'by', r.created_by_username) ORDER BY r.created_at DESC)
                  FROM customer_due_reminders r WHERE r.customer_key = p_customer_key
                     OR (v_pk IS NOT NULL AND r.phone_key = v_pk)), '[]'::jsonb));
END;
$function$;

-- kaarbar_customer_old_bills
CREATE OR REPLACE FUNCTION public.kaarbar_customer_old_bills(p_customer_key text, p_phone text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_pk text := bd_phone_key(p_phone);
BEGIN
  IF NOT money_can_view() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'id', b.id, 'kind', b.kind, 'bill_no', b.bill_no, 'date', b.bill_date,
             'items_total', b.items_total, 'bill_discount', b.bill_discount, 'delivery', b.delivery,
             'bill_total', b.bill_total,
             'paid_amount', b.paid_amount, 'due_amount', b.due_amount, 'note', b.note,
             'merged_at', imp.created_at, 'from_merge', imp.kind = 'merge',
             -- Batch 74: the order this bill became (null = not yet).
             'order_id', b.order_id, 'order_number', (SELECT o.order_number FROM orders o WHERE o.id = b.order_id),
             'lines', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                'name', l.kaarbar_name, 'quantity', l.quantity, 'unit', l.unit, 'rate', l.rate,
                                'line_discount', l.line_discount, 'line_total', l.line_total,
                                'item_id', l.item_id, 'name_key', i.name_key, 'match_how', i.match_how,
                                'product_id', i.product_id, 'variant_id', i.variant_id,
                                'product_name', p.name,
                                'option', NULLIF(concat_ws(' · ', NULLIF(btrim(v.region), ''), NULLIF(btrim(v.size), '')), ''))
                              ORDER BY l.line_no), '[]'::jsonb)
                       FROM kaarbar_bill_lines l
                       JOIN kaarbar_items i ON i.id = l.item_id
                       LEFT JOIN products p ON p.id = i.product_id
                       LEFT JOIN product_variants v ON v.id = i.variant_id
                       WHERE l.bill_id = b.id))
           ORDER BY b.bill_date DESC, b.bill_no DESC)
    FROM kaarbar_bills b
    LEFT JOIN kaarbar_imports imp ON imp.id = b.import_id
    WHERE (v_pk IS NOT NULL AND b.phone_key = v_pk)
       OR b.phone_key IN (SELECT cp.phone_key FROM customer_phones cp WHERE cp.customer_key = p_customer_key)
       OR (p_customer_key IS NOT NULL AND b.customer_key = p_customer_key)), '[]'::jsonb);
END;
$function$;

-- kaarbar_merge_customer
CREATE OR REPLACE FUNCTION public.kaarbar_merge_customer(p_customer_key text, p_items jsonb, p_bills jsonb, p_phone text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_ckey    text := NULLIF(btrim(COALESCE(p_customer_key, '')), '');
  v_pk      text;
  v_import  uuid;
  v_row     jsonb;
  v_r       jsonb;
  v_conv    jsonb;
  v_b       jsonb;
  v_l       jsonb;
  v_kind    text;
  v_no      text;
  v_date    date;
  v_bill    uuid;
  v_item    kaarbar_items%ROWTYPE;
  v_unit    text;
  v_qty     numeric;
  v_items   numeric;
  v_disc    numeric;
  v_del     numeric;
  v_total   numeric;
  v_sum     numeric;
  v_n       integer;
  v_i_added   integer := 0;
  v_i_updated integer := 0;
  v_i_made    integer := 0;
  v_added   integer := 0;
  v_skipped integer := 0;
  v_amount  numeric := 0;
BEGIN
  PERFORM kaarbar_require(true);
  IF v_ckey IS NULL THEN
    RAISE EXCEPTION 'Open the customer again.';
  END IF;
  IF jsonb_typeof(p_bills) IS DISTINCT FROM 'array' OR jsonb_array_length(p_bills) = 0 THEN
    RAISE EXCEPTION 'There is nothing to merge.';
  END IF;
  IF p_items IS NOT NULL AND jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'The items are not readable. Upload the PDF again.';
  END IF;
  v_pk := COALESCE(bd_phone_key(p_phone), CASE WHEN v_ckey LIKE 'ph:%' THEN NULLIF(substr(v_ckey, 4), '') END);

  INSERT INTO kaarbar_imports (kind, customer_key, created_by, created_by_username)
  VALUES ('merge', v_ckey, auth.uid(), current_actor_username())
  RETURNING id INTO v_import;

  -- 1) The items made or changed on the page.
  PERFORM set_config('app.activity_quiet', 'on', true);
  FOR v_row IN SELECT * FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) LOOP
    v_r := kaarbar_save_item_row(v_row, v_import);
    v_i_added := v_i_added + (v_r ->> 'added')::integer;
    v_i_updated := v_i_updated + (v_r ->> 'updated')::integer;
    v_i_made := v_i_made + (v_r ->> 'created')::integer;
  END LOOP;
  PERFORM set_config('app.activity_quiet', 'off', true);

  -- 2) The bills.
  FOR v_b IN SELECT * FROM jsonb_array_elements(p_bills) LOOP
    v_kind := COALESCE(v_b ->> 'kind', 'sale');
    v_no := btrim(COALESCE(v_b ->> 'bill_no', ''));
    v_date := NULLIF(v_b ->> 'date', '')::date;
    v_items := round(NULLIF(v_b ->> 'items_total', '')::numeric, 2);
    v_disc := round(COALESCE(NULLIF(v_b ->> 'bill_discount', '')::numeric, 0), 2);
    v_del := round(COALESCE(NULLIF(v_b ->> 'delivery', '')::numeric, 0), 2);
    v_total := round(NULLIF(v_b ->> 'bill_total', '')::numeric, 2);
    IF v_kind NOT IN ('sale', 'return') OR v_no = '' THEN
      RAISE EXCEPTION 'A bill has no bill number. Upload the PDF again.';
    END IF;
    IF v_date IS NULL OR v_date > kaarbar_old_sales_cutoff() THEN
      RAISE EXCEPTION 'Bill % is after %: those sales are already on the site.', v_no, to_char(kaarbar_old_sales_cutoff(), 'DD Mon YYYY');
    END IF;
    IF money_month_locked(v_date) THEN
      RAISE EXCEPTION '% is locked: bill % can''t be added.', to_char(v_date, 'FMMonth YYYY'), v_no;
    END IF;
    IF v_items IS NULL OR v_total IS NULL OR v_total < 0 OR v_del < 0 THEN
      RAISE EXCEPTION 'Bill % has no total.', v_no;
    END IF;
    IF v_disc < -1 OR abs(v_items + v_del - v_disc - v_total) > 1 THEN
      RAISE EXCEPTION 'Bill %: the lines, delivery and discount do not add up to the bill total.', v_no;
    END IF;
    IF jsonb_typeof(v_b -> 'lines') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Bill % has no items.', v_no;
    END IF;
    IF EXISTS (SELECT 1 FROM kaarbar_bills WHERE kind = v_kind AND bill_no = v_no) THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    INSERT INTO kaarbar_bills (kind, bill_no, bill_date, customer_key, phone_key, party_name, party_phone,
                               items_total, bill_discount, delivery, bill_total, paid_amount, due_amount, note, import_id)
    VALUES (v_kind, v_no, v_date, v_ckey, v_pk,
            COALESCE(NULLIF(btrim(COALESCE(v_b ->> 'party_name', '')), ''), 'Kaarbar party'),
            NULLIF(btrim(COALESCE(v_b ->> 'party_phone', '')), ''),
            v_items, v_disc, v_del, v_total,
            round(NULLIF(v_b ->> 'paid_amount', '')::numeric, 2),
            round(NULLIF(v_b ->> 'due_amount', '')::numeric, 2),
            NULLIF(left(btrim(COALESCE(v_b ->> 'note', '')), 1000), ''),
            v_import)
    RETURNING id INTO v_bill;

    v_n := 0;
    v_sum := 0;
    FOR v_l IN SELECT * FROM jsonb_array_elements(v_b -> 'lines') LOOP
      v_n := v_n + 1;
      v_item := NULL;
      IF NULLIF(v_l ->> 'item_id', '') IS NOT NULL THEN
        SELECT * INTO v_item FROM kaarbar_items WHERE id = (v_l ->> 'item_id')::uuid;
      ELSE
        SELECT * INTO v_item FROM kaarbar_items WHERE name_key = btrim(COALESCE(v_l ->> 'name_key', ''));
      END IF;
      IF v_item.id IS NULL THEN
        RAISE EXCEPTION 'Bill %: "%" is not on the site. Pick a product or add it as new.', v_no, v_l ->> 'kaarbar_name';
      END IF;
      IF v_item.product_id IS NULL THEN
        RAISE EXCEPTION '"%" has no site product any more. Match it again.', v_item.kaarbar_name;
      END IF;
      v_unit := NULLIF(lower(btrim(COALESCE(v_l ->> 'unit', ''))), '');
      v_qty := NULLIF(v_l ->> 'quantity', '')::numeric;
      IF v_qty IS NULL OR v_qty <= 0 THEN
        RAISE EXCEPTION 'Bill %: "%" has no quantity.', v_no, v_item.kaarbar_name;
      END IF;
      IF kaarbar_line_unit_cost(v_item, v_unit) IS NULL THEN
        RAISE EXCEPTION 'Type the buying price of 1 % of "%" first.', v_unit, v_item.kaarbar_name;
      END IF;
      INSERT INTO kaarbar_bill_lines (bill_id, line_no, item_id, kaarbar_name, quantity, unit, rate, line_discount, line_total)
      VALUES (v_bill, v_n, v_item.id, COALESCE(NULLIF(btrim(COALESCE(v_l ->> 'kaarbar_name', '')), ''), v_item.kaarbar_name),
              v_qty, v_unit,
              round(COALESCE(NULLIF(v_l ->> 'rate', '')::numeric, 0), 4),
              round(COALESCE(NULLIF(v_l ->> 'line_discount', '')::numeric, 0), 2),
              round(COALESCE(NULLIF(v_l ->> 'line_total', '')::numeric, 0), 2));
      v_sum := v_sum + round(COALESCE(NULLIF(v_l ->> 'line_total', '')::numeric, 0), 2);
    END LOOP;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'Bill % has no items.', v_no;
    END IF;
    IF abs(v_sum - v_items) > 1 THEN
      RAISE EXCEPTION 'Bill %: the item lines do not add up.', v_no;
    END IF;
    v_added := v_added + 1;
    v_amount := v_amount + CASE WHEN v_kind = 'return' THEN -v_total ELSE v_total END;
  END LOOP;

  -- A hidden product the import made with no shop price yet gets the
  -- latest price it was sold for in Kaarbar (by the pack) — as Step 2.
  PERFORM set_config('app.activity_quiet', 'on', true);
  UPDATE products p
  SET retail_price = x.rate, updated_at = now()
  FROM (
    SELECT DISTINCT ON (i.made_product_id) i.made_product_id AS pid, l.rate
    FROM kaarbar_items i
    JOIN kaarbar_bill_lines l ON l.item_id = i.id AND l.unit IS NULL AND l.rate > 0
    JOIN kaarbar_bills b ON b.id = l.bill_id AND b.kind = 'sale'
    WHERE i.made_product_id IS NOT NULL AND i.product_id = i.made_product_id
    ORDER BY i.made_product_id, b.bill_date DESC, b.created_at DESC
  ) x
  WHERE p.id = x.pid AND p.retail_price = 0 AND NOT p.is_active;
  PERFORM set_config('app.activity_quiet', 'off', true);

  -- Batch 74: the merged bills become Kaarbar orders now, and this
  -- customer's previous-balance payments are applied to them again.
  v_conv := kaarbar_convert_bills('2026-10-01', v_ckey);

  UPDATE kaarbar_imports SET row_count = v_added, total_amount = v_amount WHERE id = v_import;
  PERFORM write_activity('kaarbar.customer_merged', 'kaarbar_import', v_import::text, 'Kaarbar old sales',
    format('Merged %s old Kaarbar bills (%s) into customer %s%s', v_added, money_short(v_amount), v_ckey,
           CASE WHEN v_skipped > 0 THEN format(', %s already added skipped', v_skipped) ELSE '' END),
    jsonb_build_object('customer_key', v_ckey, 'added', v_added, 'skipped', v_skipped, 'total', v_amount,
                       'items_added', v_i_added, 'items_updated', v_i_updated, 'hidden_made', v_i_made));
  RETURN jsonb_build_object('import_id', v_import, 'added', v_added, 'skipped', v_skipped, 'total', v_amount,
                            'items_added', v_i_added, 'items_updated', v_i_updated, 'hidden_made', v_i_made,
                            'converted', COALESCE((v_conv ->> 'bills')::integer, 0));
END;
$function$;

-- kaarbar_undo_customer_merge
CREATE OR REPLACE FUNCTION public.kaarbar_undo_customer_merge(p_customer_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_ckey    text := NULLIF(btrim(COALESCE(p_customer_key, '')), '');
  v_imports uuid[];
  v_kept    jsonb;
  v_removed integer;
  v_total   numeric;
  v_paid_on text;
BEGIN
  PERFORM kaarbar_require(true);
  SELECT array_agg(id) INTO v_imports FROM (
    SELECT id FROM kaarbar_imports
    WHERE kind = 'merge' AND customer_key = v_ckey AND undone_at IS NULL
    FOR UPDATE
  ) x;
  IF v_ckey IS NULL OR v_imports IS NULL THEN
    RAISE EXCEPTION 'There is no merge to undo.';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('bill_no', b.bill_no, 'date', b.bill_date, 'amount', b.bill_total,
                                               'reason', 'month is locked') ORDER BY b.bill_date), '[]'::jsonb)
  INTO v_kept
  FROM kaarbar_bills b WHERE b.import_id = ANY (v_imports) AND money_month_locked(b.bill_date);

  SELECT count(*), COALESCE(sum(CASE WHEN kind = 'return' THEN -bill_total ELSE bill_total END), 0)
  INTO v_removed, v_total
  FROM kaarbar_bills WHERE import_id = ANY (v_imports) AND NOT money_month_locked(bill_date);
  -- Batch 74: the Kaarbar orders made from these bills go first (lines,
  -- costs, payments, previous-balance shares and notes go with them).
  -- Money recorded on one of them since is real money: it must be moved
  -- or deleted by hand first.
  SELECT string_agg(DISTINCT o.order_number, ', ') INTO v_paid_on
  FROM kaarbar_bills b JOIN orders o ON o.id = b.order_id JOIN order_payments p ON p.order_id = o.id
  WHERE b.import_id = ANY (v_imports) AND NOT money_month_locked(b.bill_date)
    AND p.source NOT IN ('kaarbar_bill', 'previous_payment');
  IF v_paid_on IS NOT NULL THEN
    RAISE EXCEPTION 'A payment was recorded on % after it became an order. Delete that payment first, then Undo merge.', v_paid_on;
  END IF;
  PERFORM set_config('app.kaarbar_remove', 'on', true);
  PERFORM set_config('app.activity_quiet', 'on', true);
  DELETE FROM orders WHERE id IN (SELECT b.order_id FROM kaarbar_bills b
                                  WHERE b.import_id = ANY (v_imports) AND NOT money_month_locked(b.bill_date)
                                    AND b.order_id IS NOT NULL);
  PERFORM set_config('app.activity_quiet', '', true);
  PERFORM set_config('app.kaarbar_remove', '', true);
  DELETE FROM kaarbar_bills WHERE import_id = ANY (v_imports) AND NOT money_month_locked(bill_date);
  PERFORM kaarbar_apply_due_payments(v_ckey);

  UPDATE kaarbar_imports SET undone_at = now(), undone_by_username = current_actor_username(), undo_kept = v_kept
  WHERE id = ANY (v_imports);
  PERFORM write_activity('kaarbar.customer_merge_undone', 'kaarbar_import', v_ckey, 'Kaarbar old sales',
    format('Undid the merge of customer %s: removed %s old bills (%s)%s', v_ckey, v_removed, money_short(v_total),
           CASE WHEN jsonb_array_length(v_kept) > 0 THEN format(', kept %s in locked months', jsonb_array_length(v_kept)) ELSE '' END),
    jsonb_build_object('customer_key', v_ckey, 'removed', v_removed, 'total', v_total, 'kept', v_kept));
  RETURN jsonb_build_object('removed', v_removed, 'total', v_total, 'kept', v_kept);
END;
$function$;

-- money_ledger (view)
CREATE OR REPLACE VIEW money_ledger AS
SELECT source,
    source_id,
    entry_date,
    account_id,
    amount,
    type,
    category_id,
    party_id,
    supplier_id,
    lot_id,
    order_id,
    payout_id,
    note,
    reference,
    created_by_username,
    created_at
   FROM ( SELECT 'movement'::text AS source,
            m.id::text AS source_id,
            m.entry_date,
            m.account_id,
            m.amount,
            m.type,
            m.category_id,
            m.party_id,
            m.supplier_id,
            m.lot_id,
            m.order_id,
            m.payout_id,
            m.note,
            m.reference,
            m.created_by_username,
            m.created_at
           FROM money_movements m
          WHERE money_start_date() IS NULL OR m.entry_date >= money_start_date()
        UNION ALL
         SELECT 'payout_out'::text AS text,
            m.id::text AS id,
            m.entry_date,
            money_steadfast_account() AS money_steadfast_account,
            - m.amount,
            'steadfast_payout_out'::text AS text,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            m.payout_id,
            m.note,
            m.reference,
            m.created_by_username,
            m.created_at
           FROM money_movements m
          WHERE m.type = 'steadfast_payout_in'::text AND (money_start_date() IS NULL OR m.entry_date >= money_start_date())
        UNION ALL
         SELECT 'payment'::text AS text,
            p.id::text AS id,
            (p.paid_at AT TIME ZONE 'Asia/Dhaka'::text)::date AS timezone,
            money_account_for_method(p.method) AS money_account_for_method,
                CASE
                    WHEN p.kind = 'refund'::text THEN - p.amount
                    ELSE p.amount
                END AS amount,
                CASE
                    WHEN p.kind = 'refund'::text THEN 'customer_refund'::text
                    ELSE 'customer_payment'::text
                END AS "case",
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            p.order_id,
            NULL::uuid AS uuid,
            p.note,
            o.order_number,
            p.created_by_username,
            p.created_at
           FROM order_payments p
             JOIN orders o ON o.id = p.order_id
          WHERE p.method <> 'store_wallet'::text AND (p.source <> ALL (ARRAY['kaarbar_bill'::text, 'previous_payment'::text])) AND (money_start_date() IS NULL OR p.paid_at >= money_start_ts())
        UNION ALL
         SELECT 'due_payment'::text AS text,
            d.id::text AS id,
            d.paid_date,
            d.account_id,
            d.amount,
            'previous_balance_payment'::text AS text,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            d.note,
            d.phone_key,
            d.created_by_username,
            d.created_at
           FROM customer_due_payments d
          WHERE money_start_date() IS NULL OR d.paid_date >= money_start_date()
        UNION ALL
         SELECT 'store_wallet'::text AS text,
            w.id::text AS id,
            w.entry_date,
            w.account_id,
            w.amount,
            'store_wallet_in'::text AS text,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            w.note,
            customer_name_for_key(store_wallet_owner(w.customer_key)) AS reference,
            w.created_by_username,
            w.created_at
           FROM store_wallet_entries w
          WHERE w.kind = 'added'::text AND w.account_id IS NOT NULL AND (money_start_date() IS NULL OR w.entry_date >= money_start_date())
        UNION ALL
         SELECT 'payout_fees'::text AS text,
            i.id::text AS id,
            (sp.paid_at AT TIME ZONE 'Asia/Dhaka'::text)::date AS timezone,
            money_steadfast_account() AS money_steadfast_account,
            - (i.delivery_charge + i.cod_fee + i.other_deduction),
            'courier_fees'::text AS text,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            i.order_id,
            sp.id,
            NULL::text AS text,
            o.order_number,
            'steadfast'::text AS text,
            sp.last_synced_at
           FROM steadfast_payout_items i
             JOIN steadfast_payouts sp ON sp.id = i.payout_id
             JOIN orders o ON o.id = i.order_id
          WHERE (i.delivery_charge + i.cod_fee + i.other_deduction) <> 0::numeric AND (money_start_date() IS NULL OR sp.paid_at >= money_start_ts() AND COALESCE(( SELECT max(h.changed_at) AS max
                   FROM order_status_history h
                  WHERE h.order_id = o.id AND (h.new_status = ANY (ARRAY['delivered'::text, 'returned'::text]))), o.created_at) >= money_start_ts())
        UNION ALL
         SELECT 'payout_unmatched'::text AS text,
            i.id::text AS id,
            (sp.paid_at AT TIME ZONE 'Asia/Dhaka'::text)::date AS timezone,
            money_steadfast_account() AS money_steadfast_account,
            i.net_paid,
            'steadfast_unmatched'::text AS text,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            sp.id,
            COALESCE(i.invoice, i.consignment_id) AS "coalesce",
            NULL::text AS text,
            'steadfast'::text AS text,
            sp.last_synced_at
           FROM steadfast_payout_items i
             JOIN steadfast_payouts sp ON sp.id = i.payout_id
          WHERE i.order_id IS NULL AND i.line_kind = 'order'::text AND i.net_paid <> 0::numeric AND money_start_date() IS NOT NULL AND sp.paid_at >= money_start_ts()
        UNION ALL
         SELECT 'payout_settled'::text AS text,
            i.id::text AS id,
            (sp.paid_at AT TIME ZONE 'Asia/Dhaka'::text)::date AS timezone,
            money_steadfast_account() AS money_steadfast_account,
                CASE
                    WHEN i.line_kind = 'returned'::text THEN - (i.delivery_charge + i.cod_fee + i.other_deduction)
                    ELSE i.net_paid
                END AS amount,
                CASE
                    WHEN i.line_kind = 'returned'::text THEN 'courier_fees'::text
                    ELSE 'steadfast_courier_only'::text
                END AS "case",
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            sp.id,
            i.note,
            COALESCE(i.invoice, i.consignment_id) AS "coalesce",
            'steadfast'::text AS text,
            sp.last_synced_at
           FROM steadfast_payout_items i
             JOIN steadfast_payouts sp ON sp.id = i.payout_id
          WHERE i.order_id IS NULL AND i.line_kind <> 'order'::text AND i.net_paid <> 0::numeric AND money_start_date() IS NOT NULL AND sp.paid_at >= money_start_ts()
        UNION ALL
         SELECT 'return_delivery'::text AS text,
            o.id::text AS id,
            (r.at AT TIME ZONE 'Asia/Dhaka'::text)::date AS timezone,
                CASE
                    WHEN o.steadfast_consignment_id IS NOT NULL THEN money_steadfast_account()
                    ELSE money_account_for_method('cash'::text)
                END AS account_id,
            o.return_delivery_paid,
            'return_delivery_paid'::text AS text,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            NULL::uuid AS uuid,
            o.id,
            NULL::uuid AS uuid,
            NULL::text AS text,
            o.order_number,
            NULL::text AS text,
            r.at
           FROM orders o
             CROSS JOIN LATERAL ( SELECT COALESCE(( SELECT max(h.changed_at) AS max
                           FROM order_status_history h
                          WHERE h.order_id = o.id AND h.new_status = 'returned'::text AND h.old_status IS DISTINCT FROM 'returned'::text), o.updated_at) AS at) r
          WHERE o.status = 'returned'::text AND o.return_delivery_paid > 0::numeric AND (money_start_date() IS NULL OR r.at >= money_start_ts())) ledger
  WHERE money_can_view();

-- ---------------------------------------------------------------------------
-- 3. Old receipts' notes. Kaarbar prints a long note on several lines; the
--    merge kept only the first line. These are the full notes, read from
--    Naeem's Kaarbar statement PDFs (bill number + date -> note). A row is
--    changed only while it still holds the cut note (or none).
-- ---------------------------------------------------------------------------
UPDATE kaarbar_bills b SET note = v.note
FROM (VALUES
  ($kb$SS0859$kb$, DATE '2026-05-28', $kb$Yeasin - (৳10,000/-);$kb$, $kb$Yeasin - (৳10,000/-);
14 December 2025.$kb$),
  ($kb$SS0866$kb$, DATE '2025-11-21', $kb$Yeasin - (৳10,000/-);$kb$, $kb$Yeasin - (৳10,000/-);
14 December 2025.$kb$),
  ($kb$SS0841$kb$, DATE '2025-10-05', $kb$Yeasin - (৳10,000/-);$kb$, $kb$Yeasin - (৳10,000/-);
14 December 2025.$kb$),
  ($kb$SS0821$kb$, DATE '2025-09-02', $kb$Yeasin - (৳10,000/-);$kb$, $kb$Yeasin - (৳10,000/-);
14 December 2025.$kb$),
  ($kb$SS0820$kb$, DATE '2025-08-31', $kb$Yeasin - 12 October$kb$, $kb$Yeasin - 12 October
10,000$kb$),
  ($kb$SS1074$kb$, DATE '2026-08-22', $kb$1000.00 credited to A/C 4002****54309 at 2026-08-26$kb$, $kb$1000.00 credited to A/C 4002****54309 at 2026-08-26
Dear customer, Transfer Misc. Transaction of BDT 1000.00 credited to A/C 4002****54309 at
2026-09-03 15:16. Balance: BDT 7924.81.
Dear customer, Transfer Misc. Transaction of BDT 1000.00 credited to A/C 4002****54309 at
2026-09-03 23:54. Balance: BDT 8924.81.
৳900 Bank transfer$kb$),
  ($kb$SS0991$kb$, DATE '2026-06-09', $kb$Bank Transfer 1000$kb$, $kb$Bank Transfer 1000
Bank Transfer 1450$kb$),
  ($kb$SS0891$kb$, DATE '2026-05-10', $kb$Max 40% Black Friday Sale Offer plus an additional Max 10% off on top of the Combo offer.$kb$, $kb$Max 40% Black Friday Sale Offer plus an additional Max 10% off on top of the Combo offer.
Trx: CLI49DZ9GM$kb$),
  ($kb$SS0924$kb$, DATE '2026-05-10', $kb$Trx: DC28LPMH80; 1000/-$kb$, $kb$Trx: DC28LPMH80; 1000/-
Trx: DD31QPF1K9; 1000/-
Trx: BA0003978692
৳1000 Received$kb$),
  ($kb$SS0865$kb$, DATE '2026-05-10', $kb$40% Black Friday Sale Offer plus an additional 5% off on top of the$kb$, $kb$40% Black Friday Sale Offer plus an additional 5% off on top of the
Combo offer.
Installment 1 : 2000 ;
Trx: CLB123YKMF$kb$),
  ($kb$SS1041$kb$, DATE '2026-07-24', $kb$CASH 1000$kb$, $kb$CASH 1000
Bank 1250
You have received deposit from iBanking of Tk 1,400.00 from Bank Asia Internet Banking. Fee Tk
0.00. Balance Tk 6,970.58. TrxID DHI9KH1HVN at 18/08/2026 15:10$kb$),
  ($kb$SS0935$kb$, DATE '2026-03-30', $kb$2000 Received; CSH.$kb$, $kb$2000 Received; CSH.
2100 Received ; DF762JUD7K$kb$),
  ($kb$SS0897$kb$, DATE '2026-01-03', $kb$৳ 2500: bKash(Trx: DAI491Z9SM)$kb$, $kb$৳ 2500: bKash(Trx: DAI491Z9SM)
৳ 1450: bKash (Trx: DAP2GMZF0O)$kb$),
  ($kb$SS0893$kb$, DATE '2025-12-26', $kb$Winter Sale '25. Max. 20% Discount.$kb$, $kb$Winter Sale '25. Max. 20% Discount.
৳4250 Has Been Received.
৳500 from a previous payment has been adjusted toward this order.
TOTAL = ৳4750$kb$),
  ($kb$SS0889$kb$, DATE '2025-12-15', $kb$Payment Received. TRX: CLH08CEZGU$kb$, $kb$Payment Received. TRX: CLH08CEZGU
(৳500 received will be adjusted in your next purchase.)$kb$),
  ($kb$SS1046$kb$, DATE '2026-07-27', $kb$Dear Sir, your A/C ***7479 credited (Fund Transfer) by Tk2,400.00 on 27-07-2026 11:18:31 PM$kb$, $kb$Dear Sir, your A/C ***7479 credited (Fund Transfer) by Tk2,400.00 on 27-07-2026 11:18:31 PM
C/B Tk19,595.12. NexusPay https://bit.ly/nexuspay$kb$),
  ($kb$SS1028$kb$, DATE '2026-07-17', $kb$Dear Sir, your A/C ***7479 credited (Fund Transfer) by Tk4,500.00 on 17-07-2026 04:43:34 PM$kb$, $kb$Dear Sir, your A/C ***7479 credited (Fund Transfer) by Tk4,500.00 on 17-07-2026 04:43:34 PM
C/B Tk17,195.12. NexusPay https://bit.ly/nexuspay$kb$),
  ($kb$SS1095$kb$, DATE '2026-09-16', $kb$#ThankYou50$kb$, $kb$#ThankYou50
Discount ৳50$kb$),
  ($kb$SS1071$kb$, DATE '2026-08-21', $kb$৳5000 Paid$kb$, $kb$৳5000 Paid
DHP2S9UO2O$kb$),
  ($kb$SS1058$kb$, DATE '2026-08-03', $kb$৳1000$kb$, $kb$৳1000
৳5000 (DHP2S9UO2O)$kb$),
  ($kb$SS0904$kb$, DATE '2026-01-14', $kb$+ 1500 CASH - 11/11/25$kb$, $kb$+ 1500 CASH - 11/11/25
+ 1000 AB Bank ; 16/12; 12:04;
+ 3000 bKSH; TRX: DAF15VTCJP$kb$),
  ($kb$SS0996$kb$, DATE '2026-06-24', $kb$৳3000 Pre paid (Curtain)$kb$, $kb$৳3000 Pre paid (Curtain)
৳3000 from 01799369121.
DFO6NEUBHG$kb$),
  ($kb$SS0936$kb$, DATE '2026-04-01', $kb$Nagad:- ৳1000$kb$, $kb$Nagad:- ৳1000
Nagad:- ৳1210$kb$),
  ($kb$SS1042$kb$, DATE '2026-07-25', $kb$You have received Tk 2,780.00 from 01642110182. Fee Tk 0.00. Balance Tk 30,525.84. TrxID$kb$, $kb$You have received Tk 2,780.00 from 01642110182. Fee Tk 0.00. Balance Tk 30,525.84. TrxID
DHS9VK8CAN at 28/08/2026 23:37$kb$),
  ($kb$SS0919$kb$, DATE '2026-02-05', $kb$Upto 15% Pre Summer Discount$kb$, $kb$Upto 15% Pre Summer Discount
Trx: DB50SE7VB4$kb$),
  ($kb$SS0848$kb$, DATE '2026-05-11', $kb$20 OCTOBER - ৳1500; 15 NOVEMBER - ৳2000;$kb$, $kb$20 OCTOBER - ৳1500; 15 NOVEMBER - ৳2000;
19 NOVEMBER - ৳150;
12 March - ৳2000;
12 May - ৳2000;$kb$),
  ($kb$SS1070$kb$, DATE '2026-08-19', $kb$DHI0KF8S9U ৳1000$kb$, $kb$DHI0KF8S9U ৳1000
DIA5DAY18T ৳500$kb$),
  ($kb$SS0968$kb$, DATE '2026-05-12', $kb$DEQ9MFCT3X$kb$, $kb$DEQ9MFCT3X
৳4800$kb$),
  ($kb$SS0954$kb$, DATE '2026-05-08', $kb$Vitamin C - ৳400 Discount$kb$, $kb$Vitamin C - ৳400 Discount
paid : ৳3500
DEQ9MFCT3X
৳4800$kb$),
  ($kb$SS1059$kb$, DATE '2026-08-08', $kb$৳3,300; TrxID: DH8790PDUZ$kb$, $kb$৳3,300; TrxID: DH8790PDUZ
৳1,030; TrxID: DH92AFMKSC
৳200
Tk 1,900.00 DI698BYO7F
৳100 Return পােব।$kb$),
  ($kb$SS0989$kb$, DATE '2026-06-09', $kb$DELIVERY CHARGE FREE$kb$, $kb$DELIVERY CHARGE FREE
55+13 ডলভাির ী + কড চায$kb$),
  ($kb$SS0803$kb$, DATE '2025-08-14', $kb$18/07 - 1000 Received (bkash); 18/09 - 2100 Received (bkash); 14/11- 2000 Received (Bkash)$kb$, $kb$18/07 - 1000 Received (bkash); 18/09 - 2100 Received (bkash); 14/11- 2000 Received (Bkash)
24/12- 1085 Received (Bkash)$kb$),
  ($kb$SS0906$kb$, DATE '2026-01-19', $kb$50 TK off as 1st Order.$kb$, $kb$50 TK off as 1st Order.
Trx: DAM9D9J1L1$kb$),
  ($kb$SS1031$kb$, DATE '2026-07-17', $kb$You have received Tk 682.40 from 01718006369. Fee Tk 0.00. Balance Tk 13,618.44. TrxID$kb$, $kb$You have received Tk 682.40 from 01718006369. Fee Tk 0.00. Balance Tk 13,618.44. TrxID
DGH1H24ZOT at 17/07/2026 23:20$kb$),
  ($kb$SS1034$kb$, DATE '2026-07-18', $kb$PRE - ORDER$kb$, $kb$PRE - ORDER
FB: Mubasshiratul Moomtahina
Trx: DG806GJI9M$kb$),
  ($kb$1108$kb$, DATE '2026-09-28', $kb$৳49 Discount for first online order$kb$, $kb$৳49 Discount for first online order
You have received payment Tk 2,450.00 from 0170XXXXX0811. Fee Tk 0.00. Balance Tk 2,474.12.
TrxID DJ53G5B781 at 05/10/2026 14:13$kb$),
  ($kb$SS0978$kb$, DATE '2026-05-22', $kb$EID MUBARAK -$kb$, $kb$EID MUBARAK -
CASH$kb$),
  ($kb$SS0890$kb$, DATE '2025-12-15', $kb$Pre-order Trx: CLF95XIAXP$kb$, $kb$Pre-order Trx: CLF95XIAXP
Trx: DCI49GFI24 (৳1250)$kb$),
  ($kb$SS1076$kb$, DATE '2026-08-22', $kb$ORAL B SENSITIVEX GENTLE CLEAN - FREE$kb$, $kb$ORAL B SENSITIVEX GENTLE CLEAN - FREE
DJ70JPH5B8$kb$),
  ($kb$1102$kb$, DATE '2026-09-22', $kb$Hello, Hereʼs a Tk. 350/- coupon for you! 🎁$kb$, $kb$Hello, Hereʼs a Tk. 350/- coupon for you! 🎁
Coupon Code: #THANKYOU350
How to use: You can use the coupon on 3 separate purchases:
• Tk. 150 off on your 1st purchase ✅
• Tk. 100 off on your 2nd purchase
• Tk. 100 off on your 3rd purchase
Valid until: 31 December 2026
Just show this coupon and mention the code #THANKYOU350 when making your purchase.$kb$),
  ($kb$SS0881$kb$, DATE '2025-11-30', $kb$Winter Sale '25$kb$, $kb$Winter Sale '25
TrxID: CLL2C6B6RU$kb$),
  ($kb$SS0817$kb$, DATE '2025-08-31', $kb$PAID 2000 - 26/09 CSH$kb$, $kb$PAID 2000 - 26/09 CSH
PAID 5000 - 26/11 Bkash
PAID 2160 - 21/12 Bkash$kb$),
  ($kb$SS1030$kb$, DATE '2026-07-17', $kb$Dear Sir, your A/C ***7479 credited (NPSB Internet Banking Fund Transfer) by Tk5,000.00 on$kb$, $kb$Dear Sir, your A/C ***7479 credited (NPSB Internet Banking Fund Transfer) by Tk5,000.00 on
06-08-2026 12:38:52 PM C/B Tk5,085.12. NexusPay https://bit.ly/nexus$kb$),
  ($kb$SS1027$kb$, DATE '2026-07-16', $kb$Tk 1,500.00 DGG2G0MTFK$kb$, $kb$Tk 1,500.00 DGG2G0MTFK
Tk 1,000.00 DGI2HMWRJ
Tk 450$kb$),
  ($kb$SS0869$kb$, DATE '2026-05-11', $kb$40% Black Friday Sale Offer plus an additional 5% off on top of the Combo offer.$kb$, $kb$40% Black Friday Sale Offer plus an additional 5% off on top of the Combo offer.
FROM ISLAMI BANK 29 NOV; 12:43
৳6900$kb$),
  ($kb$SS0873$kb$, DATE '2026-05-11', $kb$FROM ISLAMI BANK 29 NOV; 12:43$kb$, $kb$FROM ISLAMI BANK 29 NOV; 12:43
৳6900
125 Delivery Charge$kb$),
  ($kb$SS0879$kb$, DATE '2026-05-11', $kb$MAX 40% Black Friday off plus an additional MAX 5% off on top of the Combo offer with$kb$, $kb$MAX 40% Black Friday off plus an additional MAX 5% off on top of the Combo offer with
Shampoo and Conditioner.$kb$),
  ($kb$SS0876$kb$, DATE '2026-02-04', $kb$Payment (৳11,000/-) Has Been Received.$kb$, $kb$Payment (৳11,000/-) Has Been Received.
*Bank Transfer*
21 January 2025$kb$)
) AS v(bill_no, bill_date, old_note, note)
WHERE b.bill_no = v.bill_no AND b.bill_date = v.bill_date
  AND (NULLIF(btrim(COALESCE(b.note, '')), '') IS NULL OR b.note = v.old_note);

-- ---------------------------------------------------------------------------
-- 4. Convert the old bills (dated before 1 Oct 2026).
-- ---------------------------------------------------------------------------
SELECT kaarbar_convert_bills('2026-10-01');

-- ---------------------------------------------------------------------------
-- 5. Every converted order gets its receipt's note as its private note
--    (staff only), where the order has none yet.
-- ---------------------------------------------------------------------------
INSERT INTO order_private_notes (order_id, admin_note, updated_at)
SELECT b.order_id, b.note, now()
FROM kaarbar_bills b
WHERE b.order_id IS NOT NULL AND NULLIF(btrim(COALESCE(b.note, '')), '') IS NOT NULL
ON CONFLICT (order_id) DO UPDATE SET admin_note = EXCLUDED.admin_note, updated_at = now()
WHERE NULLIF(btrim(COALESCE(order_private_notes.admin_note, '')), '') IS NULL;

-- ---------------------------------------------------------------------------
-- 6. The result, in plain words (read as the Super Admin, inside this run
--    only, because the Money numbers are staff-only).
-- ---------------------------------------------------------------------------
SELECT set_config('request.jwt.claims',
                  json_build_object('sub', (SELECT id FROM profiles WHERE role = 'admin' ORDER BY created_at LIMIT 1),
                                    'role', 'authenticated', 'aal', 'aal2')::text, true);
SELECT concat_ws(' | ',
  'Old bills now orders: ' || (SELECT count(*) FROM kaarbar_bills WHERE order_id IS NOT NULL)
    || ' (not yet: ' || (SELECT count(*) FROM kaarbar_bills WHERE order_id IS NULL AND bill_date < '2026-10-01') || ')',
  'Orders by source: ' || (SELECT string_agg(source || ' ' || n, ', ' ORDER BY n DESC)
                           FROM (SELECT source, count(*) AS n FROM orders GROUP BY source) s),
  'Profit all time: ' || (profit_month(NULL, NULL) ->> 'profit'),
  'Customers owe: ' || (SELECT COALESCE(sum(order_due + previous_left), 0) FROM money_customer_dues()),
  'Money check difference: ' || (money_position() ->> 'difference'),
  'Notes on old orders: ' || (SELECT count(*) FROM order_private_notes n JOIN orders o ON o.id = n.order_id
                              WHERE o.source = 'kaarbar' AND NULLIF(btrim(COALESCE(n.admin_note, '')), '') IS NOT NULL)
) AS result;

COMMIT;

