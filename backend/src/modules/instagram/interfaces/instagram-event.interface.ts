export interface InstagramMessageEvent {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  read?: { mid?: string };
  message?: {
    mid?: string; text?: string; is_echo?: boolean; is_self?: boolean; is_deleted?: boolean; attachments?: unknown[];
  };
}

export interface InstagramEntry {
  id?: string;
  messaging?: InstagramMessageEvent[];
  changes?: { field?: string; value?: InstagramMessageEvent }[];
}

export interface InstagramEvent {
  object?: string;
  entry?: InstagramEntry[];
}
