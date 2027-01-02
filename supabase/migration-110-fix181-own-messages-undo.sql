-- Undo of migration-110 (Fix 181). His messages, the lines and who turned
-- the reminder on stay in the database, so running Fix 181 again goes on
-- from there; nothing is sent any more.
BEGIN;

DROP FUNCTION IF EXISTS push_own_tick(timestamptz);
DROP FUNCTION IF EXISTS push_message_go(uuid);
DROP FUNCTION IF EXISTS push_daily_url();
DROP FUNCTION IF EXISTS push_sunscreen(text, boolean);
DROP FUNCTION IF EXISTS admin_push_own();
DROP FUNCTION IF EXISTS admin_push_message_save(uuid, text, text, jsonb, text, timestamptz);
DROP FUNCTION IF EXISTS admin_push_message_delete(uuid);
DROP FUNCTION IF EXISTS admin_push_try(text, text, text, text);
DROP FUNCTION IF EXISTS admin_push_daily_set(boolean, integer);
DROP FUNCTION IF EXISTS admin_push_line(uuid, text, text);

CREATE OR REPLACE FUNCTION public.push_offer_room(p_device uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(*) < 2 FROM push_sends s
  WHERE s.device_id = p_device AND s.kind IN ('cart', 'campaign', 'away')
    AND s.state <> 'expired' AND s.created_at > now() - interval '7 days';
$$;

COMMIT;

SELECT cron.schedule('push-tick', '*/15 * * * *', 'SELECT public.push_tick()');

NOTIFY pgrst, 'reload schema';

SELECT 'Fix 181 is undone.' AS result;
