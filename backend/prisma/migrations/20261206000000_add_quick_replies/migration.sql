CREATE TABLE "QuickReply" (
    "shortcut" VARCHAR(32) NOT NULL,
    "label" VARCHAR(80) NOT NULL,
    "body" TEXT NOT NULL,
    CONSTRAINT "QuickReply_pkey" PRIMARY KEY ("shortcut")
);

INSERT INTO "QuickReply" ("shortcut", "label", "body") VALUES
('/order', 'Order details', 'Could you share your order number so I can look it up?'),
('/delivery', 'Delivery info', 'Could you share your delivery area so I can check the available options?'),
('/return', 'Return help', 'Could you share your order number and tell me what you’d like to return?');
