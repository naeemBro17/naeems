-- Fix 168: remembers which chat and phone orders Facebook was told about,
-- so none is ever counted twice. Changes no order, stock, cost or profit.
CREATE TABLE IF NOT EXISTS public.meta_purchase_events (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('sent', 'failed', 'before')),
  attempts integer NOT NULL DEFAULT 0,
  detail text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.meta_purchase_events ENABLE ROW LEVEL SECURITY;
-- No policy on purpose: only the server function (service role) may use it.
REVOKE ALL ON public.meta_purchase_events FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.meta_purchase_events TO service_role;

-- Orders from before today are never sent: those customers were not told.
INSERT INTO public.meta_purchase_events (order_id, state)
SELECT id, 'before' FROM public.orders
WHERE NOT EXISTS (SELECT 1 FROM public.meta_purchase_events)
ON CONFLICT (order_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
SELECT 'Fix 168 update done' AS result;
