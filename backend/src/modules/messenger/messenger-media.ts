import { safeFilename } from '../../integrations/whatsapp/media-format.js';
import type { MessengerAttachment } from './interfaces/messenger-event.interface.js';

export function messengerMediaUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > 8192) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        (/(^|\.)(fbsbx\.com|fbcdn\.net)$/.test(url.hostname) || url.hostname === 'lookaside.facebook.com')) return url;
  } catch {
    return;
  }
}

export async function fetchMessengerMedia(url: URL, headers: HeadersInit | undefined, signal: AbortSignal) {
  for (let redirects = 0; redirects <= 3; redirects++) {
    const response = await fetch(url, { headers, redirect: 'manual', signal });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location) return;
    const next = messengerMediaUrl(URL.parse(location, url)?.href);
    if (!next) return;
    url = next;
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
