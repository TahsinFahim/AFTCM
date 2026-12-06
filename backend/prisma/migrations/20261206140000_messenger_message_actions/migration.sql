ALTER TABLE "Message"
  ADD COLUMN "messengerEditVersion" INTEGER,
  ADD COLUMN "messengerPageReaction" TEXT,
  ADD COLUMN "messengerPageReactionAt" TIMESTAMP(3),
  ADD COLUMN "messengerCustomerReaction" TEXT,
  ADD COLUMN "messengerCustomerReactionAt" TIMESTAMP(3);
