-- Undo of Fix 170: visitors must log in again before ordering.
-- Orders already placed stay. The guest_orders list is kept.
BEGIN;
UPDATE app_settings SET value = 'off' WHERE key = 'guest_checkout';
DROP FUNCTION IF EXISTS place_guest_order(jsonb, text, text, text, text, text, text, text, text, text, text, text, text);
DROP FUNCTION IF EXISTS claim_guest_orders(jsonb);
COMMIT;
NOTIFY pgrst, 'reload schema';
SELECT 'Fix 170 undone' AS result;
