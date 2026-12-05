import { safeFilename } from '../../integrations/whatsapp/media-format.js';
import type { MessengerAttachment } from './interfaces/messenger-event.interface.js';

export function messengerMediaUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > 8192) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        /(^|\.)(fbsbx\.com|fbcdn\.net)$/.test(url.hostname)) return url;
  } catch {
    return;
  }
}

export function incomingMessengerMedia(attachment: MessengerAttachment, mid: string, index: number) {
  const { type, payload } = attachment;
  const url = messengerMediaUrl(payload?.url);
  const reference = JSON.stringify({ mid, index, url: url?.href });
  if (type === 'audio') return { audioMediaId: reference };
  if (type !== 'file' && type !== 'image' && type !== 'video') return;
  let filename = typeof payload?.name === 'string' ? payload.name : undefined;
  if (!filename && url) {
    try { filename = decodeURIComponent(url.pathname.split('/').at(-1) || ''); }
    catch { /* The name will be available from attachment metadata when provided. */ }
  }
  return {
    attachmentId: reference,
    attachmentType: type === 'file' ? 'document' : type,
    attachmentFilename: type === 'file' ? safeFilename(filename, 'Attachment') : undefined,
    attachmentMimeType: type === 'file' && /\.pdf$/i.test(filename ?? '') ? 'application/pdf' : undefined
  };
}
