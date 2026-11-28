-- Fix 72.5: Steadfast payouts of 20 and 25 Nov 2026 saved with no order
-- lines. The payout sync (service role) could not read the delivery fees
-- in app_settings ("permission denied for table app_settings"), so it
-- stopped after saving the payout and before saving its lines, and the
-- payout was left marked "synced" with nothing in it.
-- Safe to run more than once. Runs as one transaction.

BEGIN;

-- A. The payout sync may read the settings again (read only).
GRANT SELECT ON public.app_settings TO service_role;

-- B. Every payout with fewer saved lines than parcels is read again by the
--    next Refresh (or the 3-hourly sync). Lines already saved are updated
--    in place, never doubled (one line per payout and parcel).
UPDATE steadfast_payouts p
SET items_synced = false
WHERE p.items_synced
  AND (SELECT count(*) FROM steadfast_payout_items i WHERE i.payout_id = p.id) < p.parcel_count;

DO $$
BEGIN
  IF NOT has_table_privilege('service_role', 'public.app_settings', 'SELECT') THEN
    RAISE EXCEPTION 'Fix 72.5 check failed: service_role still cannot read app_settings';
  END IF;
END
$$;

COMMIT;
