-- ============================================================
-- 073_payments_phase4.sql — Payments, Phase 4.
--
--  * gst_rate / gst_split: GST breakdown on invoices. Prices are
--    treated as GST-INCLUSIVE; rate 0 = plain receipt, no tax lines.
--  * whatsapp_dial_codes: country calling codes that get WhatsApp
--    reminders (default India, 91). Every other region is notified by
--    email instead.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE payment_settings
  ADD COLUMN IF NOT EXISTS gst_rate numeric(5,2) NOT NULL DEFAULT 0
    CHECK (gst_rate >= 0 AND gst_rate <= 28),
  ADD COLUMN IF NOT EXISTS gst_split text NOT NULL DEFAULT 'igst'
    CHECK (gst_split IN ('igst', 'cgst_sgst')),
  ADD COLUMN IF NOT EXISTS whatsapp_dial_codes text[] NOT NULL DEFAULT '{91}';
