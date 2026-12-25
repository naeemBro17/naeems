-- Fix 147: deleting or lowering a payment can no longer leave a
-- "Back to the customer's wallet" line behind.
--
-- How it works today: when a payment makes an order paid above its total,
-- store_wallet_sync_order() moves the extra into the customer's wallet (a
-- store_wallet "refund" line on the order + an "overpaid" wallet entry).
-- When that payment is deleted or lowered, the same function takes the
-- extra back from the wallet. But if the wallet no longer holds it (used on
-- another order, or taken out with a wallet correction) it took back only
-- what was there and SILENTLY left the rest of the line on the order. The
-- order then showed "Paid −৳x", a due larger than its total and
-- "Refunded" (Mursalin Alam, NM-3314, 22 Dec 2026).
--
-- Deleting an order and cancel / return already refuse in that situation
-- (store_wallet_order_deleted, store_wallet_sync_order). This makes every
-- payment change do the same: store_wallet_payment_changed() (the trigger
-- after every insert / change / delete of a payment, whichever screen or
-- function did it) works out, before and after the wallet sync, how much of
-- the order's wallet lines is no longer covered by money really paid above
-- the total. If the change makes that larger, it stops with a clear message
-- and the whole change is undone (same transaction), so the order, the
-- payment and the wallet stay exactly as they were.
--
-- Nothing else changes: no data, no profit, no Money figure, no stock. A
-- leftover that already exists does not block other payments on that order
-- (only a change that makes it larger is refused). Edit order and cancel /
-- return keep their current behaviour. CREATE OR REPLACE keeps the grants.
-- Safe to run twice.
--
-- Undo: migration-090-fix147-payment-wallet-leftover-undo.sql.
BEGIN;

CREATE OR REPLACE FUNCTION public.store_wallet_payment_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order_id uuid := COALESCE(NEW.order_id, OLD.order_id);
  v_adjust   numeric := 0;
  v_before   numeric;
  v_after    numeric;
BEGIN
  IF COALESCE(current_setting('app.store_wallet_sync', true), '') = 'on' THEN
    RETURN NULL;
  END IF;
  -- The order's real (not wallet) payments before this change.
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.method <> 'store_wallet' AND OLD.order_id = v_order_id THEN
    v_adjust := v_adjust + CASE WHEN OLD.kind = 'refund' THEN -OLD.amount ELSE OLD.amount END;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.method <> 'store_wallet' THEN
    v_adjust := v_adjust - CASE WHEN NEW.kind = 'refund' THEN -NEW.amount ELSE NEW.amount END;
  END IF;

  -- Wallet money sent out from this order that real over-payment no longer covers.
  SELECT GREATEST(GREATEST(-x.wal, 0) - GREATEST(x.real + v_adjust - x.basis, 0), 0) INTO v_before
  FROM (SELECT CASE WHEN o.status IN ('cancelled', 'returned') THEN 0 ELSE o.total END AS basis,
               COALESCE(sum(CASE WHEN p.method <> 'store_wallet' THEN CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END END), 0) AS real,
               COALESCE(sum(CASE WHEN p.method = 'store_wallet' THEN CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END END), 0) AS wal
        FROM orders o LEFT JOIN order_payments p ON p.order_id = o.id
        WHERE o.id = v_order_id GROUP BY o.id, o.status, o.total) x;

  PERFORM store_wallet_sync_order(v_order_id);

  IF v_before IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT GREATEST(GREATEST(-x.wal, 0) - GREATEST(x.real - x.basis, 0), 0) INTO v_after
  FROM (SELECT CASE WHEN o.status IN ('cancelled', 'returned') THEN 0 ELSE o.total END AS basis,
               COALESCE(sum(CASE WHEN p.method <> 'store_wallet' THEN CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END END), 0) AS real,
               COALESCE(sum(CASE WHEN p.method = 'store_wallet' THEN CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END END), 0) AS wal
        FROM orders o LEFT JOIN order_payments p ON p.order_id = o.id
        WHERE o.id = v_order_id GROUP BY o.id, o.status, o.total) x;
  IF v_after > v_before + 0.005 THEN
    RAISE EXCEPTION '% of this order''s payment went into the customer''s wallet and is no longer there (used or taken out with a wallet correction), so the payment can''t be deleted or lowered. Put % back in the customer''s wallet first.',
      taka_text(round(v_after - v_before, 2)), taka_text(round(v_after - v_before, 2));
  END IF;
  RETURN NULL;
END;
$function$;

COMMIT;
