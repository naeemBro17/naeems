-- Undo Fix 147: puts store_wallet_payment_changed() back exactly as it was on
-- the live database before migration-090-fix147-payment-wallet-leftover.sql
-- (text taken with pg_get_functiondef on 25 Dec 2026).
BEGIN;

CREATE OR REPLACE FUNCTION public.store_wallet_payment_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF COALESCE(current_setting('app.store_wallet_sync', true), '') = 'on' THEN
    RETURN NULL;
  END IF;
  PERFORM store_wallet_sync_order(COALESCE(NEW.order_id, OLD.order_id));
  RETURN NULL;
END;
$function$;

COMMIT;
