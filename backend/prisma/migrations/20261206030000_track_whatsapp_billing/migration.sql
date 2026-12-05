CREATE TABLE "WhatsAppBillingDelivery" (
    "phoneNumberId" TEXT NOT NULL,
    "messageKey" TEXT NOT NULL,
    "deliveredAt" TIMESTAMPTZ(3) NOT NULL,
    "classification" TEXT NOT NULL,
    CONSTRAINT "WhatsAppBillingDelivery_pkey" PRIMARY KEY ("phoneNumberId", "messageKey")
);

CREATE INDEX "WhatsAppBillingDelivery_phoneNumberId_deliveredAt_idx"
    ON "WhatsAppBillingDelivery" ("phoneNumberId", "deliveredAt");
CREATE INDEX "WhatsAppBillingDelivery_deliveredAt_idx"
    ON "WhatsAppBillingDelivery" ("deliveredAt");
