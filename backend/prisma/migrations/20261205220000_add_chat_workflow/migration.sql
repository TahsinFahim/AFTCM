CREATE TABLE "ChatWorkflow" (
    "contact" TEXT NOT NULL,
    "assignedToId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    CONSTRAINT "ChatWorkflow_pkey" PRIMARY KEY ("contact"),
    CONSTRAINT "ChatWorkflow_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "ChatWorkflow_assignedToId_idx" ON "ChatWorkflow"("assignedToId");
