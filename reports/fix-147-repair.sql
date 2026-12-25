-- Fix 147 Part B4: repair of Mursalin Alam (01706-055727), order NM-3314.
-- Removes ONLY the three rows left by the deleted ৳5,000 payment of
-- 22 Dec 2026 (see reports/fix-147.txt). Every check below must hold, or
-- the whole repair is cancelled (RAISE inside the transaction).
-- Undo: reports/fix-147-undo.sql.
BEGIN;
DO $repair$
DECLARE
  c_order  constant uuid := 'b7a23e6d-3ff1-4242-bc42-88c62859e6f6';
  c_key    constant text := 'p:a52556ae-0201-44da-9ca2-b90f5382834a';
  c_pay    constant uuid := 'a84f522d-6886-4597-8f51-7f4f4f6d469e';
  c_over   constant uuid := '880a15e4-3b1b-484f-9e77-139682bc2b0a';
  c_corr   constant uuid := 'e38fdbd5-4792-4d76-81d3-e5984521f661';
  v_shop0  numeric; v_shop1 numeric;
  v_cust0  numeric; v_cust1 numeric;
  v_other0 text;    v_other1 text;
  v_wal    numeric; v_net numeric; v_due numeric; v_n integer;
BEGIN
  -- What every customer owes on orders (due per order, never below 0).
  CREATE TEMP TABLE _due ON COMMIT DROP AS
  SELECT o.id, regexp_replace(o.customer_phone, '\D', '', 'g') AS ph,
         GREATEST(CASE WHEN o.status IN ('cancelled', 'returned') THEN 0 ELSE o.total END
                  - COALESCE((SELECT sum(CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END)
                              FROM order_payments p WHERE p.order_id = o.id), 0), 0) AS due
  FROM orders o;
  SELECT sum(due) INTO v_shop0 FROM _due;
  SELECT sum(due) INTO v_cust0 FROM _due WHERE ph LIKE '%1706055727';
  SELECT md5(string_agg(id::text || ':' || due::text, ',' ORDER BY id)) INTO v_other0 FROM _due WHERE ph NOT LIKE '%1706055727';

  -- The three rows must be exactly as read before the repair.
  SELECT count(*) INTO v_n FROM order_payments
  WHERE id = c_pay AND order_id = c_order AND kind = 'refund' AND method = 'store_wallet' AND amount = 3510;
  IF v_n <> 1 THEN RAISE EXCEPTION 'STOP: the wallet line on NM-3314 is not as expected'; END IF;
  SELECT count(*) INTO v_n FROM store_wallet_entries
  WHERE (id = c_over AND customer_key = c_key AND kind = 'overpaid' AND amount = 3510 AND payment_id = c_pay)
     OR (id = c_corr AND customer_key = c_key AND kind = 'correction' AND amount = -3510 AND order_id IS NULL);
  IF v_n <> 2 THEN RAISE EXCEPTION 'STOP: the two wallet entries are not as expected'; END IF;
  -- No other wallet entry for this customer may exist.
  SELECT count(*) INTO v_n FROM store_wallet_entries
  WHERE store_wallet_owner(customer_key) = store_wallet_owner(c_key) AND id NOT IN (c_over, c_corr);
  IF v_n <> 0 THEN RAISE EXCEPTION 'STOP: this customer has other wallet entries (%)', v_n; END IF;

  -- The repair: wallet sync and payment guards are told this is a wallet move.
  PERFORM set_config('app.store_wallet_sync', 'on', true);
  DELETE FROM store_wallet_entries WHERE id IN (c_over, c_corr);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 2 THEN RAISE EXCEPTION 'STOP: % wallet entries removed, expected 2', v_n; END IF;
  DELETE FROM order_payments WHERE id = c_pay;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN RAISE EXCEPTION 'STOP: % payment lines removed, expected 1', v_n; END IF;
  PERFORM set_config('app.store_wallet_sync', 'off', true);
  PERFORM order_payments_sync(c_order);

  -- Checks after.
  SELECT COALESCE(sum(CASE WHEN kind = 'refund' THEN -amount ELSE amount END), 0) INTO v_net FROM order_payments WHERE order_id = c_order;
  SELECT total - v_net INTO v_due FROM orders WHERE id = c_order;
  IF v_net <> 0 OR v_due <> 1490 THEN RAISE EXCEPTION 'STOP: NM-3314 paid % due %, expected 0 and 1490', v_net, v_due; END IF;
  IF (SELECT payment_status FROM orders WHERE id = c_order) <> 'unpaid' THEN RAISE EXCEPTION 'STOP: NM-3314 is not unpaid'; END IF;
  v_wal := store_wallet_balance(c_key);
  IF v_wal <> 0 THEN RAISE EXCEPTION 'STOP: wallet is %, expected 0', v_wal; END IF;

  TRUNCATE _due;
  INSERT INTO _due
  SELECT o.id, regexp_replace(o.customer_phone, '\D', '', 'g'),
         GREATEST(CASE WHEN o.status IN ('cancelled', 'returned') THEN 0 ELSE o.total END
                  - COALESCE((SELECT sum(CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END)
                              FROM order_payments p WHERE p.order_id = o.id), 0), 0)
  FROM orders o;
  SELECT sum(due) INTO v_shop1 FROM _due;
  SELECT sum(due) INTO v_cust1 FROM _due WHERE ph LIKE '%1706055727';
  SELECT md5(string_agg(id::text || ':' || due::text, ',' ORDER BY id)) INTO v_other1 FROM _due WHERE ph NOT LIKE '%1706055727';
  IF v_cust0 <> 17035 OR v_cust1 <> 13525 THEN RAISE EXCEPTION 'STOP: To receive % → %, expected 17035 → 13525', v_cust0, v_cust1; END IF;
  IF v_other0 <> v_other1 THEN RAISE EXCEPTION 'STOP: another customer''s dues changed'; END IF;
  IF v_shop1 - v_shop0 <> v_cust1 - v_cust0 THEN RAISE EXCEPTION 'STOP: shop-wide change % is not the customer''s change %', v_shop1 - v_shop0, v_cust1 - v_cust0; END IF;
  RAISE NOTICE 'REPAIR OK: To receive % → %, shop-wide owed % → %, wallet %', v_cust0, v_cust1, v_shop0, v_shop1, v_wal;
  CREATE TEMP TABLE _repair_result ON COMMIT DROP AS
  SELECT v_cust0 AS cust_before, v_cust1 AS cust_after, v_shop0 AS shop_before, v_shop1 AS shop_after, v_wal AS wallet_after;
END
$repair$;
SELECT 'REPAIR_RESULT' AS tag, row_to_json(r)::text AS result FROM _repair_result r;
COMMIT;
