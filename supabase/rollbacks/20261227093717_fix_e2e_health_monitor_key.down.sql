-- Restore the original monitor seed key, which fails license verification.
BEGIN;

UPDATE public.licenses
SET license_key = 'satus_test_e2e0000000000000000000000000000'
WHERE license_key = 'satus_test_e2e0e2e0e2e0e2e0e2e0e2e0e2e0e2e0'
  AND environment = 'test'
  AND plan = 'monitor'
  AND stripe_customer_id = 'cus_e2e_monitor'
  AND stripe_subscription_id = 'sub_e2e_monitor';

COMMIT;
