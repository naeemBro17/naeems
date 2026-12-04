-- =====================================================================
-- Batch 74 — UNDO: old Kaarbar bills go back to being history only.
--
-- Paste the whole file into the Supabase SQL Editor and press Run.
-- One transaction (all or nothing). Safe to run more than once.
--
-- It removes every order with source "kaarbar" (their lines, costs,
-- payments and the previous-balance shares go with them), puts every
-- function back exactly as it was before Batch 74, and removes the
-- Batch 74 columns and rules. The Kaarbar bills and lines were never
-- changed apart from the "order_id" mark, so the old state comes back
-- exactly: profit, the Money check and customer dues as before.
--
-- It refuses (changes nothing) if money was recorded on an old Kaarbar
-- order after the conversion: move that payment first.
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Remove the orders made from old Kaarbar bills.
-- ---------------------------------------------------------------------------
DO $undo$
BEGIN
  IF to_regclass('public.kaarbar_bills') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'order_payments' AND column_name = 'due_payment_id')
     AND EXISTS (SELECT 1 FROM order_payments p JOIN orders o ON o.id = p.order_id
                 WHERE o.source = 'kaarbar' AND p.source NOT IN ('kaarbar_bill', 'previous_payment')) THEN
    RAISE EXCEPTION 'Money was recorded on an old Kaarbar order after it was converted. Move or delete that payment first.';
  END IF;
END;
$undo$;

SELECT set_config('app.activity_quiet', 'on', true),
       set_config('app.payments_sync', 'on', true),
       set_config('app.store_wallet_sync', 'on', true);

DROP TRIGGER IF EXISTS kaarbar_due_payment_changed ON customer_due_payments;
DELETE FROM orders WHERE source = 'kaarbar';

-- ---------------------------------------------------------------------------
-- 2. The functions exactly as they were before Batch 74.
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
  SELECT count(*) INTO v_bills FROM kaarbar_bills WHERE kind <> 'return' AND bill_date BETWEEN v_from AND v_to;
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
             + COALESCE((SELECT sum(amount_change) FROM customer_previous_corrections), 0);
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
  WHERE (o.status IN ('delivered', 'returned') OR (o.status = 'cancelled' AND cc.order_id IS NOT NULL))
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
  WHERE o.created_at < v_ts;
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
           (array_agg(k.order_id ORDER BY k.created_at DESC) FILTER (WHERE k.due > 0))[1] AS last_id,
           (array_agg(k.order_number ORDER BY k.created_at DESC) FILTER (WHERE k.due > 0))[1] AS last_no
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
  ), keys AS (
    SELECT b.customer_key FROM by_order b
    UNION
    SELECT p.customer_key FROM prev p
  )
  SELECT ks.customer_key,
         COALESCE(CASE WHEN EXISTS (SELECT 1 FROM customer_phones cp WHERE cp.customer_key = ks.customer_key)
                       THEN customer_main_phone_key(ks.customer_key) END,
                  b.pk, p.phone_key, CASE WHEN ks.customer_key LIKE 'ph:%' THEN substr(ks.customer_key, 4) END),
         COALESCE(b.due, 0)::numeric,
         COALESCE(p.left_amount, 0)::numeric,
         b.last_id, b.last_no,
         r.at, r.amount, COALESCE(r.n, 0),
         (COALESCE(b.over, 0) + GREATEST(-COALESCE(p.left_amount, 0), 0))::numeric
  FROM keys ks
  LEFT JOIN by_order b ON b.customer_key = ks.customer_key
  LEFT JOIN prev p ON p.customer_key = ks.customer_key
  LEFT JOIN LATERAL (
    SELECT max(x.created_at) AS at,
           (array_agg(x.amount ORDER BY x.created_at DESC))[1] AS amount,
           count(*) AS n
    FROM customer_due_reminders x WHERE x.customer_key = ks.customer_key
  ) r ON true
  WHERE COALESCE(b.due, 0) <> 0 OR COALESCE(p.left_amount, 0) <> 0 OR r.n > 0 OR COALESCE(b.over, 0) <> 0;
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
    'order_due', (SELECT COALESCE(sum(due), 0) FROM order_customer_keys()),
    'order_due_by_customer', (SELECT COALESCE(sum(d), 0) FROM (SELECT customer_key, sum(due) AS d FROM order_customer_keys() GROUP BY customer_key) g),
    'previous', COALESCE((SELECT sum(amount) FROM customer_opening_dues), 0)
                - COALESCE((SELECT sum(amount) FROM customer_due_payments), 0)
                + COALESCE((SELECT sum(amount_change) FROM customer_previous_corrections), 0),
    'previous_by_customer', (SELECT COALESCE(sum(money_previous_left(x.phone_key)), 0) FROM (
        SELECT phone_key FROM customer_opening_dues UNION SELECT phone_key FROM customer_due_payments
        UNION SELECT phone_key FROM customer_previous_corrections) x),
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
          WHERE p.method <> 'store_wallet'::text AND (money_start_date() IS NULL OR p.paid_at >= money_start_ts())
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
-- 3. The Batch 74 helpers, columns and rules go.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS kaarbar_convert_bills(date);
DROP FUNCTION IF EXISTS kaarbar_due_payment_changed();
DROP FUNCTION IF EXISTS kaarbar_apply_due_payments(text);
DROP FUNCTION IF EXISTS kaarbar_set_payment_status(uuid[]);
DROP FUNCTION IF EXISTS kaarbar_covered_by_customer();
DROP FUNCTION IF EXISTS kaarbar_cash_parts();

DROP INDEX IF EXISTS idx_kaarbar_bills_order;
ALTER TABLE kaarbar_bills DROP COLUMN IF EXISTS order_id;
ALTER TABLE kaarbar_bills DROP COLUMN IF EXISTS converted_at;
ALTER TABLE kaarbar_bill_lines DROP COLUMN IF EXISTS order_item_id;
ALTER TABLE order_payments DROP COLUMN IF EXISTS due_payment_id;

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_kaarbar_no_customer;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_source_check;
ALTER TABLE orders ADD CONSTRAINT orders_source_check
  CHECK (source = ANY (ARRAY['web', 'facebook', 'whatsapp', 'phone', 'shop', 'family', 'other']));
ALTER TABLE order_item_costs DROP CONSTRAINT IF EXISTS order_item_costs_source_check;
ALTER TABLE order_item_costs ADD CONSTRAINT order_item_costs_source_check
  CHECK (source = ANY (ARRAY['lots', 'buying_price', 'missing']));
ALTER TABLE order_payments DROP CONSTRAINT IF EXISTS order_payments_source_check;
ALTER TABLE order_payments ADD CONSTRAINT order_payments_source_check
  CHECK (source = ANY (ARRAY['manual', 'mark_paid', 'status_paid', 'steadfast_cod', 'store_wallet']));

COMMIT;

