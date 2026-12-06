export interface MessengerAttachment {
  type?: string;
  payload?: { url?: string; name?: string };
}

export interface MessengerItem {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  delivery?: { mids?: unknown[] };
  read?: { watermark?: number | string };
  message_edit?: { mid?: string; text?: string; num_edit?: number };
  reaction?: { mid?: string; action?: string; emoji?: string };
  message?: { mid?: string; text?: string; is_echo?: boolean; reply_to?: { mid?: string }; attachments?: MessengerAttachment[] };
}

export interface MessengerEvent {
  object?: string;
  entry?: {
    id: string;
    messaging?: MessengerItem[];
    changes?: { field?: string; value?: MessengerItem }[];
  }[];
}
