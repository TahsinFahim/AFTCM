import { createHash } from 'node:crypto';
import type { Prisma } from '../../database/prisma.service.js';

export function instagramReceiptKey(contact: string, mid: string) {
  return 'instagram-read:' + createHash('sha256').update(JSON.stringify([contact, mid])).digest('hex');
}

export function lockInstagramReceipt(transaction: Prisma.TransactionClient, key: string) {
  return transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}
