export interface MessengerAttachment {
  type?: string;
  payload?: { url?: string; name?: string };
}

export interface MessengerEvent {
  object?: string;
  entry?: {
    id: string;
    messaging?: {
      sender?: { id?: string };
      recipient?: { id?: string };
      timestamp?: number;
      delivery?: { mids?: unknown[] };
      read?: { watermark?: number };
      message?: { mid?: string; text?: string; is_echo?: boolean; reply_to?: { mid?: string }; attachments?: MessengerAttachment[] };
    }[];
  }[];
}
