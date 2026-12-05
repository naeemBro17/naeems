-- Batch 75 Part 2: the Home dashboard (and Money -> Reports) showed "Pick a
-- date range." for any period that ends before the Money books start date
-- (13 Nov 2026). money_summary asked for profit from the start date to the
-- end of the period, which runs backwards for such a period. Now the money
-- at the end of that period is simply the opening balance.
-- One function changed; no table or data changes.
-- Paste all of this in the Supabase SQL Editor and Run.
BEGIN;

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
    ELSIF v_to < v_start THEN
      -- Batch 75.2: the period ends before the books start, so nothing has
      -- happened since the opening: the money at the end is the opening.
      v_end := (v_pos -> 'opening' ->> 'total')::numeric;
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

COMMIT;
SELECT 'Batch 75.2 old months ready' AS result;
