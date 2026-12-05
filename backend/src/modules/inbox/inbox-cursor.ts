import { BadRequestException } from '@nestjs/common';

export function encodeCursor(createdAt: Date, key: string) {
  return Buffer.from(JSON.stringify([createdAt.toISOString(), key])).toString('base64url');
}

export function decodeCursor(value: unknown) {
  if (value === undefined) return undefined;
  try {
    if (typeof value === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(value)) {
      const decoded: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
      if (Array.isArray(decoded) && decoded.length === 2 && typeof decoded[0] === 'string' &&
        typeof decoded[1] === 'string' && decoded[1].length > 0 && decoded[1].length <= 128) {
        const createdAt = new Date(decoded[0]);
        if (Number.isFinite(+createdAt)) return { createdAt, key: decoded[1] };
      }
    }
  } catch { /* Invalid cursor. */ }
  throw new BadRequestException('Invalid pagination cursor.');
}
