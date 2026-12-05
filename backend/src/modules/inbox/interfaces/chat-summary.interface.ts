export interface ChatSummary {
  contact: string;
  contactName: string | null;
  body: string;
  createdAt: Date;
  latestIncomingId: string | null;
  latestIncomingAt: Date | null;
  unreadCount: number;
  assignedToId: string | null;
  assignedToName: string | null;
  resolvedAt: Date | null;
}
