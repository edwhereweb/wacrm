// ============================================================
// WhatsApp sends for the payments module. Everything here goes out
// as an approved TEMPLATE: reminders are sent outside the 24h
// customer-service window, where Meta rejects free-form text.
//
// Template bodies (create + approve in Meta, then "Sync from Meta"):
//   payment_reminder_2d / payment_reminder_1d / payment_due_today /
//   payment_overdue:
//     Hi {{1}}, your {{2}} installment of {{3}} is due on {{4}}.
//     Pay by scanning the QR below.        (IMAGE header = your UPI QR)
//   payment_received:
//     Hi {{1}}, we received your payment of {{2}} for {{3}}. Thank you!
//   class_start_reminder:
//     Hi {{1}}, your {{2}} class starts on {{3}}. See you there!
// payment_card_link:  Hi {{1}}, pay your {{2}} installment of {{3}} by card/UPI here: {{4}}
// payment_invoice:    same body as payment_received, DOCUMENT header (invoice PDF).
// The QR is a static IMAGE header on the template, so the same QR rides
// along on every reminder. See docs/payments.md.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation';
import { sendMessageToConversation } from '@/lib/whatsapp/send-message';

export const PAYMENT_TEMPLATES = {
  reminder_d2: 'payment_reminder_2d',
  reminder_d1: 'payment_reminder_1d',
  reminder_due: 'payment_due_today',
  overdue: 'payment_overdue',
  paid_confirmation: 'payment_received',
  class_start: 'class_start_reminder',
  card_link: 'payment_card_link',
  paid_invoice: 'payment_invoice',
} as const;

export type PaymentTemplateKey = keyof typeof PAYMENT_TEMPLATES;

export function paymentTemplateLanguage(): string {
  return process.env.PAYMENTS_TEMPLATE_LANGUAGE?.trim() || 'en_US';
}

/** contacts.phone may be stored without the '+' the resolver requires. */
export function toInternationalPhone(phone: string): string {
  const trimmed = phone.trim();
  return trimmed.startsWith('+') ? trimmed : `+${trimmed.replace(/\D/g, '')}`;
}

export interface PaymentSendInput {
  accountId: string;
  phone: string;
  contactName: string | null;
  template: PaymentTemplateKey;
  bodyParams: string[];
  /** Per-send media URL for templates with an IMAGE/DOCUMENT header. */
  headerMediaUrl?: string;
}

export interface PaymentSendResult {
  messageId: string;
  conversationId: string;
}

export async function sendPaymentTemplate(
  db: SupabaseClient,
  input: PaymentSendInput
): Promise<PaymentSendResult> {
  const resolved = await resolveConversationByPhone(
    db,
    input.accountId,
    toInternationalPhone(input.phone),
    input.contactName
  );
  const result = await sendMessageToConversation(db, input.accountId, {
    conversationId: resolved.conversationId,
    messageType: 'template',
    templateName: PAYMENT_TEMPLATES[input.template],
    templateLanguage: paymentTemplateLanguage(),
    templateMessageParams: {
      body: input.bodyParams,
      ...(input.headerMediaUrl && { headerMediaUrl: input.headerMediaUrl }),
    },
  });
  return {
    messageId: result.messageId,
    conversationId: resolved.conversationId,
  };
}
