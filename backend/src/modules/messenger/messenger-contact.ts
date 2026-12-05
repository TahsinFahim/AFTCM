export const messengerContactPrefix = 'messenger:';

export function messengerContact(pageId: string, senderId: string) {
  return `${messengerContactPrefix}${pageId}:${senderId}`;
}

export function messengerRecipient(contact: string) {
  const match = /^messenger:(\d{1,40}):(\d{1,40})$/.exec(contact);
  return match ? { pageId: match[1], recipientId: match[2] } : undefined;
}
