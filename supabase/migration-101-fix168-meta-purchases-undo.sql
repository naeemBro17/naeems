-- Undo Fix 168. The function then sends nothing.
DROP TABLE IF EXISTS public.meta_purchase_events;
NOTIFY pgrst, 'reload schema';
