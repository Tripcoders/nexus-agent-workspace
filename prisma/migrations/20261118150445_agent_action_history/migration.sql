-- CreateTable
CREATE TABLE "AgentAction" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "actionType" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "workspaceId" TEXT,
    "workspaceName" TEXT NOT NULL DEFAULT '',
    "sessionId" TEXT,
    "sessionTitle" TEXT NOT NULL DEFAULT '',
    "agentId" TEXT,
    "agentName" TEXT NOT NULL DEFAULT '',
    "providerId" TEXT,
    "providerName" TEXT NOT NULL DEFAULT '',
    "model" TEXT NOT NULL DEFAULT '',
    "input" TEXT NOT NULL DEFAULT '',
    "systemPrompt" TEXT NOT NULL DEFAULT '',
    "result" TEXT NOT NULL DEFAULT '',
    "error" TEXT NOT NULL DEFAULT '',
    "createdAt" REAL NOT NULL,
    "updatedAt" REAL NOT NULL,
    "completedAt" REAL,
    CONSTRAINT "AgentAction_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "AgentAction_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ChatSession" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "AgentAction_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "AgentAction_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderConfig" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "AgentAction_createdAt_idx" ON "AgentAction"("createdAt");

-- CreateIndex
CREATE INDEX "AgentAction_workspaceId_createdAt_idx" ON "AgentAction"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentAction_sessionId_createdAt_idx" ON "AgentAction"("sessionId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentAction_agentId_createdAt_idx" ON "AgentAction"("agentId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentAction_status_createdAt_idx" ON "AgentAction"("status", "createdAt");
