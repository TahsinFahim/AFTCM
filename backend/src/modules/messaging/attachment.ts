import { BadRequestException } from '@nestjs/common';
import type { Upload } from './interfaces/outbound-message.interface.js';

export const maxAttachmentBytes = 4_000_000;
const attachmentTypes = {
  'image/jpeg': 'image',
  'image/png': 'image',
  'application/pdf': 'document',
  'audio/mpeg': 'audio',
  'audio/ogg': 'audio',
  'audio/mp4': 'audio',
  'video/mp4': 'video'
} as const;

type AttachmentMime = keyof typeof attachmentTypes;

export function validateAttachment(file: Upload | undefined) {
  if (!file?.size || file.size > maxAttachmentBytes || !Object.hasOwn(attachmentTypes, file.mimetype)) {
    throw new BadRequestException('Choose a supported file up to 4 MB.');
  }
  const mime = file.mimetype as AttachmentMime;
  const bytes = file.buffer;
  const isMp4 = bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp';
  const valid = {
    'image/jpeg': bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])),
    'image/png': bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    'application/pdf': bytes.toString('ascii', 0, 5) === '%PDF-',
    'audio/mpeg': bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 224) === 224),
    'audio/ogg': bytes.toString('ascii', 0, 4) === 'OggS' && bytes.subarray(0, 512).includes('OpusHead'),
    'audio/mp4': isMp4,
    'video/mp4': isMp4
  };
  if (!valid[mime]) throw new BadRequestException('The file contents do not match a supported format.');
  const filename = Buffer.from(file.originalname, 'latin1').toString('utf8')
    .replace(/[\u0000-\u001f\u007f/\\]/g, '').trim().slice(0, 180) || 'Attachment';
  return { file, filename, mime, type: attachmentTypes[mime] };
}
