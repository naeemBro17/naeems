-- Batch 73: profit by ORDER DATE, and the Monthly profit page.
--
-- Until now profit counted an order on the day it was Delivered (or
-- Returned). Now every sale, its product cost and its profit count in the
-- month the order was CREATED (orders.created_at, Bangladesh date; a
-- back-dated order from Fix 72.9 counts on its chosen date):
--   * Pending, confirmed, shipped and delivered orders are sales.
--   * Cancelled and Returned orders are not (sale 0, product cost 0). What
--     Steadfast really kept on them stays a courier cost in the order's own
--     month; on a return, the delivery charge the customer paid stays income.
--   * A later change (cancel, return, edit, Steadfast's final numbers)
--     changes the order's own month. Until Steadfast's real charge is known,
--     a courier order uses the expected charge (the order's Profit card
--     estimate), and that month is shown as "Estimated".
--   * Payment never changes profit; the due is a separate number.
--   * No start date: everything from the first record counts, also old
--     Kaarbar bills (by bill date) and expenses / write-offs / cost
--     corrections dated before the Money start date.
--
-- Home, Money summary, Reports (Profit & loss, Charts, investor report) and
-- Inventory -> Sales profit all read money_profit_parts /
-- inventory_sales_profit_core, so they all switch together.
--
-- NOT changed: the Money balance check ("All figures match"). It is a cash
-- check, so money_position() now reads money_profit_parts_cash, an
-- unchanged copy of the old sum (with unchanged copies of the old sales
-- core and old Kaarbar sum it uses). Its numbers stay exactly the same.
-- Nothing else changes: balances, customer dues, payouts, Steadfast sync,
-- stock, lots, orders, prices, invoices, the shop.
--
-- No data is changed. Safe to run more than once. Runs as one transaction.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. The expected courier charge of an order that is not Delivered yet.
--    The same expected fee order_courier_costs_for gives a Delivered order
--    with no payout yet (Batch 53): the average bill of the zone's last 10
--    delivered parcels (3 or more), else the zone's fee, plus 1% COD fee.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION profit_courier_estimate_for(p_ids uuid[])
RETURNS TABLE(order_id uuid, amount numeric)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH zone_history AS (
    SELECT z.zone, count(*) AS n, avg(z.bill) AS bill
    FROM (
      SELECT o.delivery_zone AS zone, cc.delivery_charge + cc.bill_paid_separately AS bill,
             row_number() OVER (PARTITION BY o.delivery_zone ORDER BY o.created_at DESC, o.order_number DESC) AS rn
      FROM order_courier_costs cc
      JOIN orders o ON o.id = cc.order_id
      WHERE o.status = 'delivered' AND o.delivery_zone IN ('inside_dhaka', 'outside_dhaka')
    ) z
    WHERE z.rn <= 10
    GROUP BY z.zone
  ), expected AS (
    SELECT o.id,
           round(CASE WHEN h.n >= 3 THEN h.bill
                      ELSE COALESCE(courier_zone_fee(o.delivery_zone), o.delivery_fee) END) AS bill,
           COALESCE(o.steadfast_cod_amount, 0) AS cod
    FROM orders o
    LEFT JOIN zone_history h ON h.zone = o.delivery_zone
    WHERE o.id = ANY (p_ids)
  )
  SELECT e.id,
         COALESCE(f.delivery_bill, e.bill, 0) + COALESCE(f.cod_fee, round(0.01 * GREATEST(e.cod - COALESCE(e.bill, 0), 0)), 0)
  FROM expected e
  LEFT JOIN order_courier_expected f ON f.order_id = e.id;
$$;
REVOKE ALL ON FUNCTION profit_courier_estimate_for(uuid[]) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. One row per order: what it adds to profit in the month it was created.
--    sale / product_cost: every status except Cancelled and Returned.
--    delivery_in: delivery_fee (counted statuses), return_delivery_paid
--      (Returned), 0 (Cancelled).
--    courier: Steadfast's real kept charge when known; else the estimate
--      (order_courier_costs_for for a Delivered order, the same expected fee
--      for an open one); 0 for a hand delivery; for Cancelled / Returned
--      only what Steadfast really kept.
--    courier_final: the real numbers are known, or no Steadfast numbers
--      will ever come (hand delivery, never booked).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION profit_order_parts_for(p_ids uuid[])
RETURNS TABLE(order_id uuid, order_number text, status text, created_at timestamptz, created_on date,
              sale numeric, discount numeric, product_cost numeric, provisional numeric, delivery_in numeric,
              courier numeric, courier_kind text, courier_known boolean, courier_estimate boolean,
              courier_final boolean, items_missing_cost integer)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH base AS (
    SELECT o.id, o.order_number, o.status, o.created_at, o.subtotal, o.discount, o.delivery_fee,
           o.return_delivery_paid, o.steadfast_consignment_id,
           o.status NOT IN ('cancelled', 'returned') AS counts,
           cc.order_id IS NOT NULL AS known
    FROM orders o
    LEFT JOIN order_courier_costs cc ON cc.order_id = o.id
    WHERE o.id = ANY (p_ids)
  ), items AS (
    SELECT c.order_id, sum(c.cost) AS cost, sum(c.provisional) AS prov,
           (count(*) FILTER (WHERE NOT c.costed))::integer AS missing
    FROM inventory_item_costs(p_ids) c
    GROUP BY c.order_id
  ), x AS (
    SELECT b.*, k.kind, k.amount AS k_amount, e.amount AS e_amount,
           (b.status IN ('pending', 'confirmed', 'shipped') AND NOT b.known
            AND k.kind IS DISTINCT FROM 'none') AS open_est
    FROM base b
    LEFT JOIN order_courier_costs_for(p_ids) k ON k.order_id = b.id
    LEFT JOIN profit_courier_estimate_for(p_ids) e ON e.order_id = b.id
  )
  SELECT x.id, x.order_number, x.status, x.created_at, (x.created_at AT TIME ZONE 'Asia/Dhaka')::date,
         CASE WHEN x.counts THEN GREATEST(x.subtotal - x.discount, 0) ELSE 0 END,
         x.discount,
         CASE WHEN x.counts THEN COALESCE(i.cost, 0) ELSE 0 END,
         CASE WHEN x.counts THEN COALESCE(i.prov, 0) ELSE 0 END,
         CASE WHEN x.counts THEN x.delivery_fee
              WHEN x.status = 'returned' THEN x.return_delivery_paid
              ELSE 0 END,
         CASE WHEN x.known THEN COALESCE(x.k_amount, 0)
              WHEN x.open_est THEN COALESCE(x.e_amount, 0)
              WHEN x.status = 'delivered' THEN COALESCE(x.k_amount, 0)
              ELSE 0 END,
         x.kind,
         x.known OR x.kind = 'none',
         x.open_est,
         CASE WHEN x.known OR x.kind = 'none' THEN true
              WHEN x.status = 'delivered' THEN x.kind = 'not_booked'
              WHEN x.status IN ('cancelled', 'returned') THEN x.steadfast_consignment_id IS NULL
              ELSE false END,
         CASE WHEN x.counts THEN COALESCE(i.missing, 0) ELSE 0 END
  FROM x
  LEFT JOIN items i ON i.order_id = x.id;
$$;
REVOKE ALL ON FUNCTION profit_order_parts_for(uuid[]) FROM PUBLIC, anon, authenticated;

-- Every website order CREATED in the dates (Bangladesh date), every status.
-- NULL p_from / p_to = no limit on that side.
CREATE OR REPLACE FUNCTION profit_order_parts(p_from date, p_to date)
RETURNS TABLE(order_id uuid, order_number text, status text, created_at timestamptz, created_on date,
              sale numeric, discount numeric, product_cost numeric, provisional numeric, delivery_in numeric,
              courier numeric, courier_kind text, courier_known boolean, courier_estimate boolean,
              courier_final boolean, items_missing_cost integer)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT * FROM profit_order_parts_for(ARRAY(
    SELECT o.id FROM orders o
    WHERE (p_from IS NULL OR o.created_at >= (p_from::timestamp AT TIME ZONE 'Asia/Dhaka'))
      AND (p_to IS NULL OR o.created_at < ((p_to + 1)::timestamp AT TIME ZONE 'Asia/Dhaka'))));
$$;
REVOKE ALL ON FUNCTION profit_order_parts(date, date) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Old Kaarbar bills. Kaarbar had no delivery field for some bills, so a
--    delivery charge was sometimes typed as a product line. Such a line is
--    delivery income with no buying cost (never "no buying price").
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION kaarbar_is_delivery_name(p_name text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT COALESCE(p_name ~* '(deliver|delivary|dilivery|courier|curier|shipping|ডেলিভারি|ডেলিভারী|ডেলিভেরি|কুরিয়ার|কুরিয়ার|শিপিং)', false);
$$;

CREATE OR REPLACE FUNCTION kaarbar_line_is_delivery(p_line_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((SELECT kaarbar_is_delivery_name(l.kaarbar_name) OR kaarbar_is_delivery_name(i.kaarbar_name)
                   FROM kaarbar_bill_lines l JOIN kaarbar_items i ON i.id = l.item_id
                   WHERE l.id = p_line_id), false);
$$;
REVOKE ALL ON FUNCTION kaarbar_line_is_delivery(uuid) FROM PUBLIC, anon, authenticated;

-- The old bills' lines, now with no start-date cut-off (only that line
-- changes).
CREATE OR REPLACE FUNCTION kaarbar_old_lines(p_from date, p_to date)
RETURNS TABLE(bill_id uuid, bill_date date, line_id uuid, item_id uuid, product_id uuid, variant_id uuid, label text,
              quantity numeric, unit text, sign integer, line_total numeric, discount_share numeric, sale numeric, cost numeric)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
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
$$;

-- The old bills' sum for the cash check: the old rule, unchanged (bills on
-- or after the Money start date only).
CREATE OR REPLACE FUNCTION kaarbar_old_parts_cash(p_from date, p_to date)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH b AS (
    SELECT count(*) AS bills,
           COALESCE(sum(CASE WHEN kind = 'return' THEN -items_total ELSE items_total END), 0) AS gross,
           COALESCE(sum(CASE WHEN kind = 'return' THEN -bill_discount ELSE bill_discount END), 0) AS disc,
           COALESCE(sum(CASE WHEN kind = 'return' THEN -delivery ELSE delivery END), 0) AS delivery
    FROM kaarbar_bills
    WHERE bill_date BETWEEN p_from AND p_to
      AND (money_start_date() IS NULL OR bill_date >= money_start_date())
  ), c AS (
    SELECT COALESCE(sum(cost), 0) AS cost FROM kaarbar_old_lines(p_from, p_to)
    WHERE money_start_date() IS NULL OR bill_date >= money_start_date()
  )
  SELECT jsonb_build_object(
    'old_bills', b.bills,
    'old_sales_gross', b.gross,
    'old_bill_discounts', b.disc,
    'old_sales', b.gross - b.disc,
    'old_cost', c.cost,
    'old_delivery', b.delivery,
    'old_profit', b.gross - b.disc - c.cost + b.delivery)
  FROM b, c;
$$;
REVOKE ALL ON FUNCTION kaarbar_old_parts_cash(date, date) FROM PUBLIC, anon, authenticated;

-- The old bills by bill date, no start-date cut-off. A delivery line moves
-- from the products to delivery (its share after the bill discount), with
-- no cost. old_profit is unchanged by that move.
CREATE OR REPLACE FUNCTION kaarbar_old_parts(p_from date, p_to date)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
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
$$;
REVOKE ALL ON FUNCTION kaarbar_old_parts(date, date) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. The Money balance check stays a CASH check, exactly as before.
--    These three are unchanged copies of the live functions before this
--    batch (delivery-date basis, Money start date), renamed *_cash. The only
--    edits: the copy of money_profit_parts calls the *_cash copies, and
--    money_position() calls money_profit_parts_cash. Nothing else in
--    money_position() changes.
-- ---------------------------------------------------------------------------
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
REVOKE ALL ON FUNCTION inventory_sales_profit_core_cash(date, date, boolean) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.money_profit_parts_cash(p_from date, p_to date)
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
  v_sales := inventory_sales_profit_core_cash(p_from, p_to, true) -> 'totals';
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
  v_old := kaarbar_old_parts_cash(p_from, p_to);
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
REVOKE ALL ON FUNCTION money_profit_parts_cash(date, date) FROM PUBLIC, anon, authenticated;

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

-- ---------------------------------------------------------------------------
-- 5. Every piece of profit for the dates, by order date, no start date.
--    money_profit_parts and profit_month both read this, so they agree.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION profit_parts_core(p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_o     record;
  v_m     record;
  v_ret   numeric;
  v_ret_n integer;
  v_adj   numeric;
  v_wo    numeric;
  v_own   numeric;
BEGIN
  SELECT count(*) FILTER (WHERE p.status NOT IN ('cancelled', 'returned')) AS orders,
         count(*) FILTER (WHERE p.status IN ('cancelled', 'returned')) AS cancelled_returned,
         count(*) FILTER (WHERE p.status NOT IN ('cancelled', 'returned') AND p.items_missing_cost > 0) AS uncosted,
         COALESCE(sum(p.items_missing_cost), 0) AS missing,
         COALESCE(sum(p.sale), 0) AS sales,
         COALESCE(sum(p.product_cost), 0) AS cost,
         COALESCE(sum(p.provisional), 0) AS prov,
         COALESCE(sum(p.delivery_in), 0) AS delivery,
         COALESCE(sum(p.courier), 0) AS courier,
         count(*) FILTER (WHERE NOT p.courier_final) AS waiting
  INTO v_o
  FROM profit_order_parts(p_from, p_to) p;

  -- Batch 46: a returned parcel whose order was deleted: Steadfast's charge
  -- is a courier cost on the payout's date (there is no order date).
  SELECT COALESCE(sum(i.delivery_charge + i.cod_fee + i.other_deduction + i.bill_paid_separately), 0), count(*)
  INTO v_ret, v_ret_n
  FROM steadfast_payout_items i JOIN steadfast_payouts sp ON sp.id = i.payout_id
  WHERE i.line_kind = 'returned' AND i.order_id IS NULL
    AND (sp.paid_at AT TIME ZONE 'Asia/Dhaka')::date BETWEEN p_from AND p_to;

  -- Batch 45: a sale's cost is stored on the sale; these old corrections
  -- are already inside it.
  SELECT COALESCE(sum(amount_bdt), 0) INTO v_adj
  FROM cost_adjustments
  WHERE adj_date BETWEEN p_from AND p_to
    AND reason NOT IN ('late_bill', 'shortfall_filled', 'given_back');

  SELECT COALESCE(-sum(amount) FILTER (WHERE type = 'expense'), 0) AS exp,
         COALESCE(-sum(amount) FILTER (WHERE type = 'investor_profit_share'), 0) AS share,
         COALESCE(-sum(amount) FILTER (WHERE type = 'owner_withdrawal'), 0) AS withdrawals,
         COALESCE(sum(amount) FILTER (WHERE type = 'owner_money_in'), 0) AS own_in,
         COALESCE(sum(amount) FILTER (WHERE type IN ('non_business_in', 'non_business_out')), 0) AS nb,
         COALESCE(sum(amount) FILTER (WHERE type = 'adjustment'), 0) AS count_diff
  INTO v_m
  FROM money_movements
  WHERE entry_date BETWEEN p_from AND p_to;

  SELECT COALESCE(sum(cost_bdt), 0), COALESCE(sum(cost_bdt) FILTER (WHERE reason = 'own_use'), 0)
  INTO v_wo, v_own
  FROM stock_write_offs
  WHERE write_date BETWEEN p_from AND p_to;

  RETURN jsonb_build_object(
    'orders', v_o.orders, 'cancelled_returned', v_o.cancelled_returned,
    'uncosted_orders', v_o.uncosted, 'items_missing_cost', v_o.missing,
    'sales', v_o.sales, 'cost', v_o.cost, 'provisional', v_o.prov, 'delivery', v_o.delivery,
    'courier_orders', v_o.courier, 'courier_no_order', v_ret, 'returned_no_order', v_ret_n,
    'waiting_courier', v_o.waiting,
    'adjustments', v_adj,
    'expenses', v_m.exp, 'profit_share', v_m.share, 'withdrawals', v_m.withdrawals,
    'owner_money_in', v_m.own_in, 'not_shop_money', v_m.nb, 'count_differences', v_m.count_diff,
    'write_offs', v_wo, 'own_use', v_own,
    'old', kaarbar_old_parts(p_from, p_to));
END;
$$;
REVOKE ALL ON FUNCTION profit_parts_core(date, date) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. money_profit_parts: the same keys as before, now by order date with no
--    start-date cut-off. locked_adjustments is always 0 (a change shows in
--    the order's own month).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION money_profit_parts(p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c       jsonb;
  v_old     jsonb;
  v_courier numeric;
  v_own     numeric;
  v_net     numeric;
BEGIN
  IF NOT money_can_view() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  v_c := profit_parts_core(p_from, p_to);
  v_old := v_c -> 'old';
  v_courier := (v_c ->> 'courier_orders')::numeric + (v_c ->> 'courier_no_order')::numeric;
  v_own := CASE WHEN staff_can('owner_use') THEN (v_c ->> 'own_use')::numeric ELSE 0 END;
  v_net := (v_c ->> 'sales')::numeric - (v_c ->> 'cost')::numeric + (v_c ->> 'delivery')::numeric
           - v_courier - (v_c ->> 'adjustments')::numeric - (v_c ->> 'expenses')::numeric
           - (v_c ->> 'write_offs')::numeric + (v_old ->> 'old_profit')::numeric;
  RETURN v_old || jsonb_build_object(
    'from', p_from, 'to', p_to, 'start_date', money_start_date(), 'basis', 'order_date',
    'orders', (v_c ->> 'orders')::integer, 'uncosted_orders', (v_c ->> 'uncosted_orders')::integer,
    'items_missing_cost', (v_c ->> 'items_missing_cost')::integer,
    'sales', (v_c ->> 'sales')::numeric, 'cost', (v_c ->> 'cost')::numeric,
    'provisional', (v_c ->> 'provisional')::numeric,
    'delivery', (v_c ->> 'delivery')::numeric, 'courier', v_courier,
    'waiting_courier', (v_c ->> 'waiting_courier')::integer,
    'cost_adjustments', (v_c ->> 'adjustments')::numeric,
    'locked_adjustments', 0,
    'gross_profit', (v_c ->> 'sales')::numeric - (v_c ->> 'cost')::numeric
                    + (v_old ->> 'old_sales')::numeric - (v_old ->> 'old_cost')::numeric,
    'expenses', (v_c ->> 'expenses')::numeric, 'write_offs', (v_c ->> 'write_offs')::numeric,
    'owner_use', v_own, 'net_profit', v_net,
    'profit_share', (v_c ->> 'profit_share')::numeric,
    'your_profit', v_net - (v_c ->> 'profit_share')::numeric,
    'withdrawals', (v_c ->> 'withdrawals')::numeric,
    'left_in_business', v_net - (v_c ->> 'profit_share')::numeric - (v_c ->> 'withdrawals')::numeric,
    'owner_money_in', (v_c ->> 'owner_money_in')::numeric, 'not_shop_money', (v_c ->> 'not_shop_money')::numeric,
    'count_differences', (v_c ->> 'count_differences')::numeric);
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. Inventory -> Sales profit, by order date (agrees with Reports). Same
--    shape as before; counted_at is now the order's created time.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION inventory_sales_profit_core(p_from date, p_to date, p_for_money boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ids      uuid[];
  v_orders   jsonb;
  v_products jsonb;
  v_adjust   jsonb;
  v_totals   jsonb;
  v_adj_sum  numeric;
  v_ret      numeric;
  v_ret_n    integer;
BEGIN
  IF NOT staff_can('view_profit_costs') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RAISE EXCEPTION 'Pick a date range.';
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS _sp73_orders (
    id uuid, order_number text, status text, counted_at timestamptz, sale numeric, discount numeric,
    delivery numeric, courier numeric, courier_known boolean, courier_kind text, cost numeric,
    provisional numeric, items_missing integer
  ) ON COMMIT DROP;
  TRUNCATE _sp73_orders;
  -- Orders created in these dates: every sale, and a Cancelled / Returned
  -- order only when something of it counts (courier charge, delivery paid).
  INSERT INTO _sp73_orders
  SELECT p.order_id, p.order_number, p.status, p.created_at, p.sale, p.discount, p.delivery_in, p.courier,
         p.courier_known, CASE WHEN p.courier_estimate THEN 'expected' ELSE p.courier_kind END,
         p.product_cost, p.provisional, p.items_missing_cost
  FROM profit_order_parts(p_from, p_to) p
  WHERE p.status NOT IN ('cancelled', 'returned') OR p.courier <> 0 OR p.delivery_in <> 0;
  SELECT COALESCE(array_agg(id), '{}') INTO v_ids FROM _sp73_orders WHERE status NOT IN ('cancelled', 'returned');

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'order_id', id, 'order_number', order_number, 'status', status, 'counted_at', counted_at,
           'sale', sale, 'cost', cost, 'provisional', provisional, 'delivery', delivery,
           'courier', courier, 'courier_known', courier_known, 'courier_kind', courier_kind,
           'costed', items_missing = 0, 'items_missing', items_missing,
           'profit', sale - cost + delivery - courier,
           'margin', CASE WHEN sale > 0 THEN round((sale - cost + delivery - courier) / sale * 100, 1) END)
         ORDER BY counted_at DESC, order_number DESC), '[]'::jsonb)
  INTO v_orders FROM _sp73_orders;

  -- Per product: every order that is a sale (a line with no cost counts ৳0).
  WITH lines AS (
    SELECT i.*, o.discount AS order_discount, o.id AS oid
    FROM inventory_item_costs(v_ids) i JOIN _sp73_orders o ON o.id = i.order_id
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
    AND reason NOT IN ('late_bill', 'shortfall_filled', 'given_back');

  SELECT jsonb_build_object(
           'orders', count(*) FILTER (WHERE status NOT IN ('cancelled', 'returned')),
           'uncosted_orders', count(*) FILTER (WHERE status NOT IN ('cancelled', 'returned') AND items_missing > 0),
           'items_missing_cost', COALESCE(sum(items_missing), 0),
           'sales', COALESCE(sum(sale), 0),
           'cost', COALESCE(sum(cost), 0),
           'provisional', COALESCE(sum(provisional), 0),
           'delivery', COALESCE(sum(delivery), 0),
           'courier', COALESCE(sum(courier), 0),
           'adjustments', v_adj_sum,
           'locked_adjustments', 0)
  INTO v_totals FROM _sp73_orders;

  -- Batch 46: a returned parcel whose order was deleted: Steadfast's charge
  -- is a courier cost on the payout's date.
  SELECT COALESCE(sum(i.delivery_charge + i.cod_fee + i.other_deduction + i.bill_paid_separately), 0), count(*)
  INTO v_ret, v_ret_n
  FROM steadfast_payout_items i JOIN steadfast_payouts sp ON sp.id = i.payout_id
  WHERE i.line_kind = 'returned' AND i.order_id IS NULL
    AND (sp.paid_at AT TIME ZONE 'Asia/Dhaka')::date BETWEEN p_from AND p_to;
  v_totals := v_totals || jsonb_build_object(
    'courier', (v_totals ->> 'courier')::numeric + v_ret,
    'courier_no_order', v_ret, 'returned_no_order', v_ret_n);

  v_totals := v_totals || jsonb_build_object(
    'profit', (v_totals ->> 'sales')::numeric - (v_totals ->> 'cost')::numeric + (v_totals ->> 'delivery')::numeric
              - (v_totals ->> 'courier')::numeric - v_adj_sum);
  v_totals := v_totals || jsonb_build_object(
    'margin', CASE WHEN (v_totals ->> 'sales')::numeric > 0
                   THEN round((v_totals ->> 'profit')::numeric / (v_totals ->> 'sales')::numeric * 100, 1) END);

  RETURN jsonb_build_object('from', p_from, 'to', p_to, 'totals', v_totals,
                            'orders', v_orders, 'products', v_products, 'adjustments', v_adjust,
                            'start_date', money_start_date(), 'basis', 'order_date');
END;
$$;
REVOKE ALL ON FUNCTION inventory_sales_profit_core(date, date, boolean) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8. One order's profit. Same as before, plus: an open order's courier is
--    the expected charge (so a pending / shipped order shows its estimated
--    profit), and counted_month, courier_final, courier_estimate,
--    created_at, delivered_at, missing_item_ids (items with no buying price).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION order_profit(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order    orders%ROWTYPE;
  v_courier  order_courier_costs%ROWTYPE;
  v_known    boolean;
  v_sale     numeric;
  v_cost     numeric;
  v_prov     numeric;
  v_costed   boolean;
  v_missing  integer;
  v_delivery numeric;
  v_kept     numeric;
  v_profit   numeric;
  v_filled   numeric;
  v_cc       record;
  v_pp       record;
  v_ret_paid numeric := 0;
BEGIN
  IF NOT staff_can('view_profit_costs') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  SELECT * INTO v_order FROM orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;
  SELECT * INTO v_courier FROM order_courier_costs WHERE order_id = p_order_id;
  v_known := FOUND;
  -- Batch 53: the courier cost and how sure it is (order_courier_costs_for).
  SELECT * INTO v_cc FROM order_courier_costs_for(ARRAY[p_order_id]);
  -- Batch 73: what the order adds to its month (profit_order_parts_for).
  SELECT * INTO v_pp FROM profit_order_parts_for(ARRAY[p_order_id]);

  SELECT COALESCE(sum(c.cost), 0), COALESCE(sum(c.provisional), 0), COALESCE(bool_and(c.costed), false),
         (count(*) FILTER (WHERE NOT c.costed))::integer
  INTO v_cost, v_prov, v_costed, v_missing
  FROM inventory_item_costs(ARRAY[p_order_id]) c;

  SELECT COALESCE(sum(amount_bdt), 0) INTO v_filled
  FROM cost_adjustments WHERE order_id = p_order_id AND reason IN ('shortfall_filled', 'given_back');

  IF v_order.status IN ('cancelled', 'returned') THEN
    v_sale := 0; v_cost := 0; v_prov := 0; v_delivery := 0; v_missing := 0;
    v_kept := CASE WHEN v_known THEN v_courier.total_kept ELSE 0 END;
    IF v_order.status = 'returned' THEN
      v_ret_paid := v_order.return_delivery_paid;
    END IF;
  ELSE
    v_sale := GREATEST(v_order.subtotal - v_order.discount, 0);
    v_delivery := v_order.delivery_fee;
    v_kept := COALESCE(v_pp.courier, v_cc.amount, 0);
  END IF;
  v_profit := v_sale - v_cost + v_delivery + v_ret_paid - v_kept;

  RETURN jsonb_build_object(
    'status', v_order.status,
    'costed', v_costed OR v_order.status IN ('cancelled', 'returned'),
    'items_missing_cost', v_missing,
    'sale', v_sale,
    'cost', v_cost,
    'provisional', v_prov,
    'delivery', v_delivery,
    'return_delivery_paid', v_ret_paid,
    'courier', v_kept,
    'courier_known', v_known OR v_cc.kind = 'none',
    'courier_kind', CASE WHEN v_order.status IN ('cancelled', 'returned') AND NOT v_known
                         THEN CASE WHEN v_cc.kind IN ('none', 'not_booked') THEN v_cc.kind ELSE 'unknown' END
                         ELSE v_cc.kind END,
    'courier_charge', COALESCE(v_cc.delivery_bill, 0),
    'cod_fee', COALESCE(v_cc.cod_fee, 0),
    'bill_paid_separately', CASE WHEN v_known THEN v_courier.bill_paid_separately ELSE 0 END,
    'profit', v_profit,
    'margin', CASE WHEN v_sale > 0 THEN round(v_profit / v_sale * 100, 1) END,
    'counted_at', COALESCE(inventory_order_counted_at(p_order_id, v_order.status),
                           CASE WHEN v_order.status = 'cancelled' AND v_known THEN v_courier.paid_at END),
    'filled_adjustments', v_filled,
    'counted_month', to_char(v_order.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM'),
    'courier_final', COALESCE(v_pp.courier_final, true),
    'courier_estimate', COALESCE(v_pp.courier_estimate, false),
    'created_at', v_order.created_at,
    'delivered_at', inventory_order_counted_at(p_order_id, CASE WHEN v_order.status = 'delivered' THEN 'delivered' END),
    'missing_item_ids', CASE WHEN v_order.status IN ('cancelled', 'returned') THEN '[]'::jsonb
                             ELSE (SELECT COALESCE(jsonb_agg(c.order_item_id), '[]'::jsonb)
                                   FROM inventory_item_costs(ARRAY[p_order_id]) c WHERE NOT c.costed) END
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 9. Expense categories with no start-date cut-off (Profit & loss and the
--    Money summary list them under the profit).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION report_expense_categories(p_from date, p_to date)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('category_id', c.id, 'name', c.name, 'amount', x.amount)
                            ORDER BY x.amount DESC, c.name), '[]'::jsonb)
  FROM (
    SELECT m.category_id, -sum(m.amount) AS amount
    FROM money_movements m
    WHERE m.type = 'expense' AND m.entry_date BETWEEN p_from AND p_to
    GROUP BY m.category_id
  ) x JOIN money_categories c ON c.id = x.category_id;
$$;

-- ---------------------------------------------------------------------------
-- 10. Money summary: expense categories with no start-date cut-off. Its
--     "money in the business" at the start / end of the dates (for the
--     return %) is rebuilt from the opening balances, so it keeps reading
--     the cash sum (money_profit_parts_cash). Nothing else changes.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.money_summary(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_start    date := money_start_date();
  v_today    date := inventory_dhaka_today();
  v_profit   jsonb;
  v_pos      jsonb;
  v_cats     jsonb;
  v_avg      numeric;
  v_begin    numeric;
  v_end      numeric;
  v_to       date;
  v_before   jsonb;
  v_upto     jsonb;
BEGIN
  IF NOT money_can_view() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RAISE EXCEPTION 'Pick a date range.';
  END IF;
  v_profit := money_profit_parts(p_from, p_to);
  v_pos := money_position();

  SELECT COALESCE(jsonb_agg(jsonb_build_object('category_id', c.id, 'name', c.name, 'amount', x.amount) ORDER BY x.amount DESC), '[]'::jsonb)
  INTO v_cats
  FROM (
    SELECT m.category_id, -sum(m.amount) AS amount
    FROM money_movements m
    WHERE m.type = 'expense' AND m.entry_date BETWEEN p_from AND p_to
    GROUP BY m.category_id
  ) x JOIN money_categories c ON c.id = x.category_id;

  -- Return on money in the business: net profit ÷ the average of the money
  -- in the business at the start and at the end of the period (worked out
  -- from the opening and everything since; equal to "has − owes" when the
  -- books balance).
  IF v_start IS NOT NULL THEN
    v_to := LEAST(p_to, v_today);
    IF p_from <= v_start THEN
      v_begin := (v_pos -> 'opening' ->> 'total')::numeric;
    ELSE
      v_before := money_profit_parts_cash(v_start, p_from - 1);
      v_begin := (v_pos -> 'opening' ->> 'total')::numeric + (v_before ->> 'net_profit')::numeric
                 - (v_before ->> 'profit_share')::numeric - (v_before ->> 'withdrawals')::numeric
                 + (v_before ->> 'owner_money_in')::numeric + (v_before ->> 'not_shop_money')::numeric
                 + (v_before ->> 'count_differences')::numeric;
    END IF;
    IF v_to >= v_today THEN
      v_end := (v_pos ->> 'net_worth')::numeric;
    ELSE
      v_upto := money_profit_parts_cash(v_start, v_to);
      v_end := (v_pos -> 'opening' ->> 'total')::numeric + (v_upto ->> 'net_profit')::numeric
               - (v_upto ->> 'profit_share')::numeric - (v_upto ->> 'withdrawals')::numeric
               + (v_upto ->> 'owner_money_in')::numeric + (v_upto ->> 'not_shop_money')::numeric
               + (v_upto ->> 'count_differences')::numeric;
    END IF;
    v_avg := round((v_begin + v_end) / 2, 2);
  END IF;

  RETURN jsonb_build_object(
    'profit', v_profit,
    'expenses_by_category', v_cats,
    'position', v_pos,
    'roi', jsonb_build_object('average_money', v_avg, 'begin', v_begin, 'end', v_end,
                              'percent', CASE WHEN v_avg > 0 THEN round((v_profit ->> 'net_profit')::numeric / v_avg * 100, 1) END),
    'last_payout_account_id', (SELECT last_payout_account_id FROM money_books WHERE id = 1),
    'confirmed', v_start IS NOT NULL,
    'inventory_mode', inventory_mode_on());
END;
$function$;

-- ---------------------------------------------------------------------------
-- 11. The Monthly profit page: sales, expenses, profit and due for a month
--     (or All time when p_from is NULL). Same pieces as money_profit_parts:
--     profit here = its net_profit for the same dates.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION profit_month(p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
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
$$;
REVOKE ALL ON FUNCTION profit_month(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION profit_month(date, date) TO authenticated;

COMMIT;
