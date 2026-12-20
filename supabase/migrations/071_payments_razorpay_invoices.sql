-- ============================================================
-- 071_payments_razorpay_invoices.sql — Payments, Phase 2.
--
--  * payment_installments: Razorpay payment-link bookkeeping, how it
--    was paid, and the invoice number issued when it was paid.
--  * payment_settings: seller details printed on the PDF invoice and
--    the per-account invoice counter.
--  * next_payment_invoice_number(): atomic, gap-free-per-account
--    counter (INV-YYMM-00001). Service role only.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE payment_installments
  ADD COLUMN IF NOT EXISTS razorpay_link_id    text,
  ADD COLUMN IF NOT EXISTS razorpay_link_url   text,
  ADD COLUMN IF NOT EXISTS razorpay_payment_id text,
  ADD COLUMN IF NOT EXISTS paid_via            text
    CHECK (paid_via IN ('manual', 'razorpay')),
  ADD COLUMN IF NOT EXISTS invoice_number      text;

CREATE UNIQUE INDEX IF NOT EXISTS payment_installments_invoice_uniq
  ON payment_installments (account_id, invoice_number)
  WHERE invoice_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS payment_installments_rzp_link_idx
  ON payment_installments (razorpay_link_id)
  WHERE razorpay_link_id IS NOT NULL;

ALTER TABLE payment_settings
  ADD COLUMN IF NOT EXISTS invoice_seq      integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS business_name    text,
  ADD COLUMN IF NOT EXISTS business_address text,
  ADD COLUMN IF NOT EXISTS business_tax_id  text;

CREATE OR REPLACE FUNCTION public.next_payment_invoice_number(p_account_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seq integer;
BEGIN
  INSERT INTO payment_settings (account_id, invoice_seq)
  VALUES (p_account_id, 1)
  ON CONFLICT (account_id)
  DO UPDATE SET invoice_seq = payment_settings.invoice_seq + 1
  RETURNING invoice_seq INTO v_seq;

  RETURN 'INV-' || to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYMM')
         || '-' || lpad(v_seq::text, 5, '0');
END;
$$;

REVOKE ALL ON FUNCTION public.next_payment_invoice_number(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.next_payment_invoice_number(uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.next_payment_invoice_number(uuid) TO service_role;
