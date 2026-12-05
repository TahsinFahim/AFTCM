import type { AttachmentKind } from '../../../integrations/whatsapp/interfaces/whatsapp-api.interface.js';

export interface MediaStream { id: string; kind: AttachmentKind | "audio"; storedMime: string | null; filename?: string | null }
