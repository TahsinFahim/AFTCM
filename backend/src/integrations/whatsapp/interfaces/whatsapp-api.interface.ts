export type AttachmentKind = 'image' | 'document' | 'video';
export interface WhatsAppUpload { id?: unknown }
export interface WhatsAppSendResult { messages?: { id: string }[] }
export interface WhatsAppMediaMetadata { url: string; mime_type?: string }
