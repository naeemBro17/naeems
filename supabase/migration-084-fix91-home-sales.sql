-- Fix 91 Part 2: Home "Sales" shows the same number as the Orders tab.
--
-- Before: the Home Sales card showed products after discount WITHOUT the
-- delivery charge (the profit "sales" figure), while the Orders tab month
-- bar and Reports -> Sales show what customers were billed, delivery
-- included. December 2026 showed two different "Sales" for the same orders.
--
-- 1. sales_billed(from, to): the ONE database rule for "Sales" (the same
--    rule as the Orders tab month bar, src/lib/orderMonth.ts):
--    every order placed in those days (Bangladesh date), cancelled orders
--    left out; a returned order counts as an order but as ৳0; the amount is
--    the order total (products - discount + delivery charge).
-- 2. money_dashboard() also returns 'sales' = { sales, orders } for the
--    period, and the same two numbers for the earlier period it compares
--    with. Nothing else in it changes.
--
-- The profit math is NOT touched: money_profit_parts, profit_parts_core and
-- profit_order_parts_for stay exactly as they are, so "Your profit" is the
-- same to the paisa.
--
-- Safe to run more than once. Undo: migration-084-fix91-home-sales-undo.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.sales_billed(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT jsonb_build_object(
    'sales', COALESCE(sum(CASE WHEN o.status = 'returned' THEN 0 ELSE o.total END), 0),
    'orders', count(*)::integer)
  FROM orders o
  WHERE o.status <> 'cancelled'
    AND money_dhaka_date(o.created_at) BETWEEN p_from AND p_to;
$function$;

-- Only money_dashboard() (which checks money_can_view()) runs it.
REVOKE ALL ON FUNCTION public.sales_billed(date, date) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.money_dashboard(p_from date, p_to date, p_prev_from date, p_prev_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_today   date := inventory_dhaka_today();
  v_month   date := date_trunc('month', inventory_dhaka_today())::date;
  v_summary jsonb;
  v_prev    jsonb;
  v_expiring integer;
  v_short   integer;
  v_dues30  integer;
  v_dues30_amt numeric;
  v_no_cost integer;
  v_no_weight integer;
  v_plan    integer;
  v_counted integer;
  v_has_stock boolean;
  v_sales   jsonb;
  v_prev_sales jsonb;
BEGIN
  IF NOT money_can_view() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  v_summary := money_summary(p_from, p_to);
  IF p_prev_from IS NOT NULL AND p_prev_to IS NOT NULL AND p_prev_to >= p_prev_from THEN
    v_prev := money_profit_parts(p_prev_from, p_prev_to);
    v_prev_sales := sales_billed(p_prev_from, p_prev_to);
  END IF;
  -- Fix 91: Home's Sales card, the same rule as the Orders tab month bar.
  v_sales := sales_billed(p_from, p_to);

  -- Expiring before they sell: within 90 days and not selling fast enough.
  SELECT count(DISTINCT (product_id, variant_id)) INTO v_expiring
  FROM report_stock_rows()
  WHERE expiry_date IS NOT NULL AND expiry_date <= v_today + 90 AND sells_in_time IS FALSE;

  SELECT count(*) INTO v_short FROM stock_shortfalls WHERE status = 'open';

  SELECT count(*), COALESCE(sum(due), 0) INTO v_dues30, v_dues30_amt
  FROM (SELECT k.customer_key, sum(k.due) AS due
        FROM order_customer_keys() k JOIN orders o ON o.id = k.order_id
        WHERE k.due > 0 AND money_dhaka_date(o.created_at) < v_today - 30
        GROUP BY k.customer_key) x;

  SELECT count(*) FILTER (WHERE is_active AND lot_rows = 0), count(*) FILTER (WHERE is_active AND weight_grams IS NULL)
  INTO v_no_cost, v_no_weight
  FROM inventory_stock_units();

  SELECT count(*), count(*) FILTER (WHERE EXISTS (SELECT 1 FROM stock_counts c WHERE c.plan_id = p.id))
  INTO v_plan, v_counted
  FROM stock_count_plans p WHERE p.month = v_month;
  v_has_stock := EXISTS (SELECT 1 FROM lot_items WHERE qty_remaining > 0);

  RETURN jsonb_build_object(
    'summary', v_summary,
    'sales', v_sales,
    'previous', CASE WHEN v_prev IS NULL THEN NULL ELSE jsonb_build_object(
      'from', p_prev_from, 'to', p_prev_to, 'your_profit', (v_prev ->> 'your_profit')::numeric,
      'net_profit', (v_prev ->> 'net_profit')::numeric,
      'sales', (v_prev_sales ->> 'sales')::numeric, 'orders', (v_prev_sales ->> 'orders')::integer) END,
    'attention', jsonb_build_object(
      'expiring', v_expiring,
      'sold_without_stock', v_short,
      'dues_over_30', v_dues30,
      'dues_over_30_amount', v_dues30_amt,
      'no_buy_price', v_no_cost,
      'no_weight', v_no_weight,
      'count_planned', v_plan,
      'count_done', v_counted,
      'count_due', v_has_stock AND inventory_mode_on() AND (v_plan = 0 OR v_counted < v_plan),
      'last_month_locked', money_month_locked((v_month - interval '1 month')::date),
      'last_month', (v_month - interval '1 month')::date));
END;
$function$;

COMMIT;
