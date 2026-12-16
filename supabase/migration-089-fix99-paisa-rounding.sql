-- Fix 99: the Balance check counts paisa rounding as its own line.
--
-- money_position() (the Money page's Balance check) showed a ৳0.02
-- difference that is not a wrong record but rounding (audit: Fix 98,
-- reports/fix-98.txt): unit costs are kept to 6 decimals in stock while
-- profit books each sold line's cost rounded to the paisa, and the Money
-- page rounded the two stock totals before adding them.
--
-- What changes (this function only; no data, no profit figure, no stock):
--   1. Stock in lots and goods on open orders are no longer rounded inside
--      the sums; they are rounded to the paisa only in the values shown
--      (stock_value, goods_on_open_orders, have, net_worth, expected).
--   2. "Paisa rounding" (sold-line crumbs + lot crumbs) is added to what
--      the books should be ("expected"), and returned as 'rounding'.
-- Everything else (keys, the ৳0.01 green rule, the daily money_check_log
-- row, SECURITY DEFINER, search_path, who may run it) stays the same.
-- CREATE OR REPLACE keeps the function's grants.
--
-- Undo: migration-089-fix99-paisa-rounding-undo.sql.
BEGIN;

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
  v_round_sold numeric := 0;
  v_round_lots numeric := 0;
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

  -- Fix 99: the two stock totals stay unrounded inside the sums; they are
  -- rounded to the paisa only where they are shown (the return below).
  SELECT COALESCE(sum(qty_remaining * landed_unit_cost_bdt), 0) INTO v_stock FROM lot_items;

  -- Goods on orders not delivered yet, at the lot row's landed cost (the
  -- same value the stock had before they were taken).
  SELECT COALESCE(sum((x.units - x.units_back) * li.landed_unit_cost_bdt), 0) INTO v_goods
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

    -- Fix 99: paisa rounding. Unit costs are kept to 6 decimals in stock,
    -- but profit books each sold line's cost rounded to the paisa
    -- (inventory_item_costs), and a lot's other costs are shared in whole
    -- paisa. The sub-paisa leftovers are counted here, like an accountant's
    -- rounding account. Only rows whose stored cost agrees with the lots to
    -- within a paisa count, so a real cost mismatch still shows as a
    -- difference.
    -- Sold lines: cost booked in profit minus (what left the lots + the
    -- sold-without-stock part, both as profit and "to give" count them).
    SELECT COALESCE(sum(t.crumb) FILTER (WHERE abs(t.gap) < 0.01), 0) INTO v_round_sold
    FROM (
      SELECT round(COALESCE(c.unit_cost_bdt, 0) * oi.quantity, 2)
             - round(COALESCE(sf.units, 0) * COALESCE(c.unit_cost_bdt, 0) / GREATEST(inventory_item_factor(oi), 1), 2)
             - lx.cost AS crumb,
             COALESCE(c.unit_cost_bdt, 0) * oi.quantity
             - COALESCE(sf.units, 0) * COALESCE(c.unit_cost_bdt, 0) / GREATEST(inventory_item_factor(oi), 1)
             - lx.cost AS gap
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN order_item_costs c ON c.order_item_id = oi.id
      JOIN (SELECT x.order_item_id, sum((x.units - x.units_back) * li.landed_unit_cost_bdt) AS cost
            FROM order_item_lots x JOIN lot_items li ON li.id = x.lot_item_id
            GROUP BY x.order_item_id) lx ON lx.order_item_id = oi.id
      LEFT JOIN (SELECT order_item_id, sum(units) AS units FROM stock_shortfalls
                 WHERE status = 'open' GROUP BY order_item_id) sf ON sf.order_item_id = oi.id
      WHERE o.status = 'delivered' AND o.source <> 'kaarbar'
        AND inventory_order_counted_at(o.id, o.status) >= v_ts
    ) t;
    -- Lots: units x stored unit cost minus what the lot row really cost.
    SELECT COALESCE(sum(t.crumb) FILTER (WHERE abs(t.crumb) < 0.01), 0) INTO v_round_lots
    FROM (
      SELECT li.qty * li.landed_unit_cost_bdt
             - CASE WHEN li.buy_value_bdt > 0 THEN li.buy_value_bdt ELSE li.qty * li.unit_price_bdt END
             - (li.alloc_other_paisa + li.alloc_weight_paisa)::numeric / 100 AS crumb
      FROM lot_items li
    ) t;

    v_rhs := (v_open ->> 'total')::numeric + (v_parts ->> 'net_profit')::numeric
             - (v_parts ->> 'profit_share')::numeric - (v_parts ->> 'withdrawals')::numeric
             + (v_parts ->> 'owner_money_in')::numeric + (v_parts ->> 'not_shop_money')::numeric
             + (v_parts ->> 'count_differences')::numeric + v_outside + v_corr - v_wal_corr
             + v_round_sold + v_round_lots;
    v_diff := round((v_have - v_owe) - v_rhs, 2);

    INSERT INTO money_check_log (check_date, difference, checked_at) VALUES (v_today, v_diff, now())
    ON CONFLICT (check_date) DO UPDATE SET difference = EXCLUDED.difference, checked_at = now();
    -- Batch 58: to the paisa (was ±৳1).
    IF abs(v_diff) > 0.01 THEN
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
    'stock_value', round(v_stock, 2),
    'goods_on_open_orders', round(v_goods, 2),
    'open_orders_value', v_open_val,
    'sold_without_stock', v_short,
    'to_give', v_give,
    'to_give_investors', v_give_inv,
    'to_give_suppliers', v_give_sup,
    'to_give_others', v_give_oth,
    'to_give_courier', v_give_cour,
    'to_give_wallets', v_give_wal,
    'wallet_corrections', v_wal_corr,
    'have', round(v_have, 2),
    'owe', v_owe,
    'net_worth', round(v_have - v_owe, 2),
    'opening', v_open,
    'since_start', v_parts,
    'outside_orders', v_out_orders,
    'outside_fees', 0,
    'outside_unmatched', v_out_unm,
    'outside', v_outside,
    'expected', round(v_rhs, 2),
    -- Fix 99: paisa rounding inside 'expected' (the Money page shows it).
    'rounding', round(v_round_sold + v_round_lots, 4),
    'difference', v_diff,
    'balanced', CASE WHEN v_start IS NULL THEN NULL ELSE abs(v_diff) <= 0.01 END,
    'first_wrong', v_first);
END;
$function$;

COMMIT;
