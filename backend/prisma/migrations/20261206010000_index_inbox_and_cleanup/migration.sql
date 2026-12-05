-- Keep the incoming-message index small and match the inbox sort and read cursor.
CREATE INDEX "Message_incoming_contact_createdAt_id_idx"
ON "Message" ("contact", "createdAt" DESC, "id" DESC)
WHERE "incoming";

CREATE INDEX "Session_expiresAt_idx" ON "Session" ("expiresAt");
CREATE INDEX "DeliveryStatus_updatedAt_idx" ON "DeliveryStatus" ("updatedAt");
