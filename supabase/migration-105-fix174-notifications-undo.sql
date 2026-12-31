-- Undo of migration-105 (Fix 174). Removes the notifications only; orders,
-- products and customers are not touched. Phones that said yes must say it
-- again if it is ever switched back on.
BEGIN;
DO $$
BEGIN
  PERFORM cron.unschedule('push-tick');
EXCEPTION WHEN OTHERS THEN
  NULL;
END
$$;
DROP TRIGGER IF EXISTS push_order_change ON public.orders;
DROP TRIGGER IF EXISTS push_tracking_event ON public.order_tracking_events;
DO $$
DECLARE
  f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND (p.proname LIKE 'push\_%' OR p.proname LIKE 'admin\_push\_%' OR p.proname = 'my_notices') LOOP
    EXECUTE format('DROP FUNCTION %s', f.sig);
  END LOOP;
END
$$;
DROP TABLE IF EXISTS public.push_sends, public.push_notices, public.push_follow_codes, public.push_waits,
  public.push_device_orders, public.push_switches, public.push_devices, public.push_config;
DELETE FROM vault.secrets WHERE name = 'push_send_secret';
COMMIT;
NOTIFY pgrst, 'reload schema';
SELECT 'Fix 174 removed' AS result;
