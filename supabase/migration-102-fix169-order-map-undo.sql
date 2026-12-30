-- Takes Fix 169's map out of the database again. Orders were never changed.
DROP FUNCTION IF EXISTS public.admin_set_order_map_place(text, text);
DROP FUNCTION IF EXISTS public.admin_order_map_missing();
DROP FUNCTION IF EXISTS public.admin_order_map();
DROP FUNCTION IF EXISTS public.order_map_key(text, uuid, uuid, text);
DROP TABLE IF EXISTS public.order_map_places;
NOTIFY pgrst, 'reload schema';
SELECT 'Fix 169 undone' AS result;
