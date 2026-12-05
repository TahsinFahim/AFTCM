import type { AttachmentKind } from './interfaces/whatsapp-api.interface.js';

const audioTypes = new Set(['audio/aac', 'audio/amr', 'audio/mpeg', 'audio/mp4', 'audio/ogg']);

export function audioType(value: string | null | undefined) {
  const type = value?.split(';', 1)[0].trim().toLowerCase();
  return type && audioTypes.has(type) ? type : undefined;
}

export function isAttachmentKind(type: string | null): type is AttachmentKind {
  return type === 'image' || type === 'document' || type === 'video';
}

export function safeFilename(value: string | null | undefined, fallback: string) {
  const name = Array.from(value?.replace(/[\u0000-\u001f\u007f/\\]/g, '').trim() ?? '').slice(0, 180).join('');
  return name ? Buffer.from(name).toString() : fallback;
}

export function mediaId(value: unknown) {
  return typeof value === 'string' && /^\d{1,40}$/.test(value) ? value : undefined;
}
