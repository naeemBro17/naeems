-- Undo Fix 94 (migration-088): removes the balance-page links and the two
-- functions. Reminder links already sent stop working ("link not valid").
-- The reminder wording stays as it is (change it in Settings → Due
-- reminder message).

BEGIN;

DROP FUNCTION IF EXISTS public.customer_balance(text);
DROP FUNCTION IF EXISTS public.money_due_link(text);
DROP TABLE IF EXISTS public.customer_due_links;

COMMIT;
