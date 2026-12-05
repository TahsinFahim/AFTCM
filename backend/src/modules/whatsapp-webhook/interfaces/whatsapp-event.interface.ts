import type { WhatsAppPricing } from '../../billing/interfaces/pricing.interface.js';

export type WhatsAppEvent = {
  object?: string;
  entry?: { changes?: { field?: string; value?: {
    metadata?: { phone_number_id?: string };
    contacts?: { wa_id?: string; user_id?: string; profile?: { name?: string } }[];
    messages?: {
      id: string; from?: string; from_user_id?: string; timestamp: string; type: string;
      text?: { body?: string }; audio?: { id?: string; mime_type?: string };
      image?: IncomingAttachment; document?: IncomingAttachment; video?: IncomingAttachment; context?: { id?: string };
    }[];
    statuses?: { id: string; status: string; timestamp?: string; pricing?: WhatsAppPricing; errors?: { code?: number }[] }[];
  } }[] }[];
};
type IncomingAttachment = { id?: string; mime_type?: string; filename?: string; caption?: string };
