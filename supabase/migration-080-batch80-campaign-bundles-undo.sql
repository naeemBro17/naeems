-- Undo Batch 80: removes campaign bundles (the three functions, then the two
-- tables with every bundle in them). Nothing else changed in Batch 80.

BEGIN;

DROP FUNCTION IF EXISTS admin_save_campaign_bundles(uuid, jsonb);
DROP FUNCTION IF EXISTS admin_campaign_bundles(uuid);
DROP FUNCTION IF EXISTS live_campaign_bundles();

DROP TABLE IF EXISTS campaign_bundle_items;
DROP TABLE IF EXISTS campaign_bundles;

COMMIT;
