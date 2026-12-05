CREATE TABLE "ConversationRead" (
    "userId" TEXT NOT NULL,
    "contact" TEXT NOT NULL,
    "messageAt" TIMESTAMP(3) NOT NULL,
    "messageId" TEXT NOT NULL,
    CONSTRAINT "ConversationRead_pkey" PRIMARY KEY ("userId", "contact"),
    CONSTRAINT "ConversationRead_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ConversationRead_messageAt_idx" ON "ConversationRead"("messageAt");

ALTER TABLE "Message" ADD COLUMN "replyToId" TEXT;
CREATE INDEX "Message_replyToId_idx" ON "Message"("replyToId");
ALTER TABLE "Message" ADD CONSTRAINT "Message_replyToId_fkey"
    FOREIGN KEY ("replyToId") REFERENCES "Message"("id") ON DELETE SET NULL ON UPDATE CASCADE;
