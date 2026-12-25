BEGIN;
DROP TRIGGER IF EXISTS customer_addresses_limit_trg ON public.customer_addresses;
DROP FUNCTION IF EXISTS public.customer_addresses_limit();
DROP TABLE IF EXISTS public.customer_addresses;
COMMIT;
