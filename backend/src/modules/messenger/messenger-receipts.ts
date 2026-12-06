import { createHash } from 'node:crypto';
import type { Prisma } from '../../database/prisma.service.js';

export function messengerReceiptKey(contact: string, mid: string) {
  return 'messenger-delivery:' + createHash('sha256').update(JSON.stringify([contact, mid])).digest('hex');
}

export function messengerReadKey(contact: string) {
  return 'messenger-read:' + contact;
}

export function lockMessengerReceipts(transaction: Prisma.TransactionClient, contact: string) {
  return transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${contact}, 0))`;
}

export async function recordMessengerRead(transaction: Prisma.TransactionClient, contact: string, watermark: Date) {
  await transaction.$executeRaw`INSERT INTO "DeliveryStatus" ("whatsappId", status, rank, "updatedAt")
    VALUES (${messengerReadKey(contact)}, 'read', 4, ${watermark})
    ON CONFLICT ("whatsappId") DO UPDATE SET "updatedAt" = EXCLUDED."updatedAt"
    WHERE "DeliveryStatus"."updatedAt" < EXCLUDED."updatedAt"`;
  await transaction.message.updateMany({
    where: { contact, incoming: false, status: { in: ['sent', 'delivered'] }, createdAt: { lte: watermark } },
    data: { status: 'read' }
  });
}
