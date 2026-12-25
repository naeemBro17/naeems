-- Fix 149: several saved delivery addresses per signed-in customer.
-- Only the owner can read or change their own rows. Nothing here touches
-- orders, prices, stock, profit or money.
BEGIN;

CREATE TABLE IF NOT EXISTS public.customer_addresses (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  label        text NOT NULL DEFAULT 'home' CHECK (label IN ('home','office','other')),
  full_name    text NOT NULL,
  phone        text NOT NULL,
  division     text NOT NULL,
  district     text NOT NULL,
  thana        text NOT NULL,
  address_line text NOT NULL,
  last_used_at timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS customer_addresses_user_idx
  ON public.customer_addresses (user_id, last_used_at DESC);

ALTER TABLE public.customer_addresses ENABLE ROW LEVEL SECURITY;

-- New tables on this project get no table rights for signed-in users by
-- default (checked on the live database, 25 Dec 2026), so the shop could
-- not read or save addresses without this. The policies below still limit
-- every row to its owner. Anonymous visitors get nothing.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.customer_addresses TO authenticated;
GRANT ALL ON public.customer_addresses TO service_role;

DROP POLICY IF EXISTS customer_addresses_select_own ON public.customer_addresses;
CREATE POLICY customer_addresses_select_own ON public.customer_addresses
  FOR SELECT TO authenticated USING (user_id = auth.uid());

DROP POLICY IF EXISTS customer_addresses_insert_own ON public.customer_addresses;
CREATE POLICY customer_addresses_insert_own ON public.customer_addresses
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS customer_addresses_update_own ON public.customer_addresses;
CREATE POLICY customer_addresses_update_own ON public.customer_addresses
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS customer_addresses_delete_own ON public.customer_addresses;
CREATE POLICY customer_addresses_delete_own ON public.customer_addresses
  FOR DELETE TO authenticated USING (user_id = auth.uid());

-- At most 5 saved addresses per customer (the app hides "Add another address"
-- at 5; this is the safety net).
CREATE OR REPLACE FUNCTION public.customer_addresses_limit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF (SELECT count(*) FROM public.customer_addresses WHERE user_id = NEW.user_id) >= 5 THEN
    RAISE EXCEPTION 'You can save up to 5 addresses.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS customer_addresses_limit_trg ON public.customer_addresses;
CREATE TRIGGER customer_addresses_limit_trg
  BEFORE INSERT ON public.customer_addresses
  FOR EACH ROW EXECUTE FUNCTION public.customer_addresses_limit();

-- One-time copy: every customer who already has a saved profile address gets
-- it as their first "Home" address. Safe to run twice (skips users that
-- already have any row).
INSERT INTO public.customer_addresses
  (user_id, label, full_name, phone, division, district, thana, address_line)
SELECT p.id, 'home',
       COALESCE(NULLIF(trim(p.full_name), ''), 'Customer'),
       COALESCE(NULLIF(trim(p.phone), ''), '-'),
       p.division, p.district, p.thana, p.address_line
FROM public.profiles p
WHERE p.role = 'customer'
  AND COALESCE(trim(p.division), '') <> ''
  AND COALESCE(trim(p.district), '') <> ''
  AND COALESCE(trim(p.thana), '') <> ''
  AND COALESCE(trim(p.address_line), '') <> ''
  AND NOT EXISTS (SELECT 1 FROM public.customer_addresses a WHERE a.user_id = p.id);

COMMIT;
