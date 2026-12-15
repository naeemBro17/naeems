-- Undo Fix 95: removes the Rename supplier function. Names already changed
-- stay as they are (rename them back first if needed).
BEGIN;
DROP FUNCTION IF EXISTS supplier_rename(uuid, text);
COMMIT;
SELECT 'Fix 95 supplier rename removed' AS result;
