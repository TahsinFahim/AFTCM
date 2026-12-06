export const instagramContactPrefix = 'instagram:';

export function instagramRecipient(contact: string) {
  const match = /^instagram:(\d{1,40}):(\d{1,40})$/.exec(contact);
  return match ? { accountId: match[1], recipientId: match[2] } : undefined;
}
