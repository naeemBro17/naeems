-- Undo the Fix 147 repair of Mursalin Alam (01706-055727), order NM-3314.
-- Puts back, exactly as they were on 25 Dec 2026 before the repair, the
-- three rows the repair removed:
--   order_payments a84f522d…  "Back to the customer's wallet" −৳3,510 on NM-3314
--   store_wallet_entries 880a15e4…  +৳3,510 "overpaid" (that line's wallet entry)
--   store_wallet_entries e38fdbd5…  −৳3,510 wallet correction "Gg"
-- Run only if the repair has to be taken back. Safe to run twice (a row
-- that is already there is skipped).
BEGIN;
SELECT set_config('app.store_wallet_sync', 'on', true);
INSERT INTO order_payments
SELECT * FROM jsonb_populate_record(NULL::order_payments, '{"id": "a84f522d-6886-4597-8f51-7f4f4f6d469e", "kind": "refund", "note": "৳3510 paid above the total went to the customer''s wallet", "amount": 3510.00, "method": "store_wallet", "source": "store_wallet", "trx_id": null, "paid_at": "2026-12-22T10:05:47.63406+00:00", "order_id": "b7a23e6d-3ff1-4242-bc42-88c62859e6f6", "created_at": "2026-12-22T10:05:47.63406+00:00", "created_by": "13393250-4483-481d-9d50-46786d1b6771", "updated_at": "2026-12-22T10:05:47.63406+00:00", "due_payment_id": null, "created_by_username": "naeem", "updated_by_username": null}'::jsonb)
ON CONFLICT (id) DO NOTHING;
INSERT INTO store_wallet_entries
SELECT * FROM jsonb_populate_record(NULL::store_wallet_entries, '{"id": "880a15e4-3b1b-484f-9e77-139682bc2b0a", "kind": "overpaid", "note": "৳3510 paid above the total went to the customer''s wallet", "amount": 3510.00, "order_id": "b7a23e6d-3ff1-4242-bc42-88c62859e6f6", "account_id": null, "created_at": "2026-12-22T10:05:47.63406+00:00", "created_by": "13393250-4483-481d-9d50-46786d1b6771", "entry_date": "2026-12-22", "payment_id": "a84f522d-6886-4597-8f51-7f4f4f6d469e", "request_id": null, "customer_key": "p:a52556ae-0201-44da-9ca2-b90f5382834a", "order_number": "NM-3314", "created_by_username": "naeem"}'::jsonb)
ON CONFLICT (id) DO NOTHING;
INSERT INTO store_wallet_entries
SELECT * FROM jsonb_populate_record(NULL::store_wallet_entries, '{"id": "e38fdbd5-4792-4d76-81d3-e5984521f661", "kind": "correction", "note": "Gg", "amount": -3510.00, "order_id": null, "account_id": null, "created_at": "2026-12-22T10:16:54.448974+00:00", "created_by": "13393250-4483-481d-9d50-46786d1b6771", "entry_date": "2026-12-22", "payment_id": null, "request_id": null, "customer_key": "p:a52556ae-0201-44da-9ca2-b90f5382834a", "order_number": null, "created_by_username": "naeem"}'::jsonb)
ON CONFLICT (id) DO NOTHING;
SELECT set_config('app.store_wallet_sync', 'off', true);
COMMIT;
