-- Match TEST_KEY in the E2E health hook for databases seeded before the fix.
BEGIN;

UPDATE public.licenses
SET license_key = 'satus_test_e2e0e2e0e2e0e2e0e2e0e2e0e2e0e2e0'
WHERE license_key = 'satus_test_e2e0000000000000000000000000000'
  AND environment = 'test'
  AND plan = 'monitor'
  AND stripe_customer_id = 'cus_e2e_monitor'
  AND stripe_subscription_id = 'sub_e2e_monitor';

COMMIT;
