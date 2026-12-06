-- Undo Batch 77 (Suppliers tab). Removes the new functions and the lot
-- country trigger. Supplier payments already saved stay: they are ordinary
-- "Paid what I owe" money entries and keep showing on the Money page.
-- The phone column is kept so no typed phone number is lost; to remove it
-- as well, also run: ALTER TABLE suppliers DROP COLUMN phone;
BEGIN;

DROP TRIGGER IF EXISTS lots_country_from_supplier ON lots;
DROP FUNCTION IF EXISTS lots_country_from_supplier();
DROP FUNCTION IF EXISTS delete_supplier_payment(uuid, numeric);
DROP FUNCTION IF EXISTS pay_supplier(uuid, numeric, uuid, date, text);
DROP FUNCTION IF EXISTS supplier_set_details(uuid, text, text);
DROP FUNCTION IF EXISTS supplier_add(text, text, text);
DROP FUNCTION IF EXISTS suppliers_overview();
DROP FUNCTION IF EXISTS supplier_lot_country(text);
DROP FUNCTION IF EXISTS supplier_country_ok(text);

COMMIT;
SELECT 'Batch 77 undone' AS result;
