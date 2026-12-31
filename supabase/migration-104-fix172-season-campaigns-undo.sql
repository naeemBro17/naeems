-- Fix 172 UNDO: takes the 'ramadan' and 'summer' styles away again.
-- Campaigns that use them become Plain (their products and prices stay).

BEGIN;

UPDATE public.campaigns SET style = 'plain' WHERE style IN ('ramadan', 'summer');
ALTER TABLE public.campaigns DROP CONSTRAINT IF EXISTS campaigns_style_check;
ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_style_check
  CHECK (style IN ('plain', 'glitter', 'winter'));

DO $patch$
BEGIN
  EXECUTE replace(
    pg_get_functiondef('public.admin_save_campaign(jsonb)'::regprocedure),
    '(''plain'', ''glitter'', ''winter'', ''ramadan'', ''summer'')',
    '(''plain'', ''glitter'', ''winter'')'
  );
END;
$patch$;

COMMIT;

SELECT 'Fix 172 removed' AS result;
