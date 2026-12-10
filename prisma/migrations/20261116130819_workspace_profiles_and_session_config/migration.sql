-- CreateTable
CREATE TABLE "Workspace" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "avatarUrl" TEXT NOT NULL DEFAULT '/agents/nexus-logo.jpg',
    "systemPrompt" TEXT NOT NULL DEFAULT '',
    "defaultProviderId" TEXT NOT NULL DEFAULT 'provider-openrouter',
    "defaultMode" TEXT NOT NULL DEFAULT 'parallel',
    "createdAt" REAL NOT NULL,
    "updatedAt" REAL NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isDefault" BOOLEAN NOT NULL DEFAULT false
);

-- Preserve the existing single workspace as the Personal workspace before
-- adding its foreign key to existing sessions.
INSERT INTO "Workspace" ("id", "name", "description", "avatarUrl", "systemPrompt", "defaultProviderId", "defaultMode", "createdAt", "updatedAt", "sortOrder", "isDefault")
VALUES (
    'workspace-personal',
    'Personal workspace',
    'A private workspace on this device.',
    '/agents/nexus-logo.jpg',
    '',
    COALESCE((SELECT "activeProviderId" FROM "WorkspaceSettings" WHERE "id" = 'default'), 'provider-openrouter'),
    COALESCE((SELECT "mode" FROM "WorkspaceSettings" WHERE "id" = 'default'), 'parallel'),
    CAST(strftime('%s', 'now') AS REAL) * 1000,
    CAST(strftime('%s', 'now') AS REAL) * 1000,
    0,
    true
);

-- CreateTable
CREATE TABLE "WorkspaceAgent" (
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY ("workspaceId", "agentId"),
    CONSTRAINT "WorkspaceAgent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WorkspaceAgent_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SessionAgent" (
    "sessionId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY ("sessionId", "agentId"),
    CONSTRAINT "SessionAgent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ChatSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SessionAgent_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_ChatSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "title" TEXT NOT NULL,
    "createdAt" REAL NOT NULL,
    "updatedAt" REAL NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'workspace-personal',
    "mode" TEXT NOT NULL DEFAULT 'parallel',
    "providerId" TEXT,
    "model" TEXT NOT NULL DEFAULT '',
    "systemPrompt" TEXT NOT NULL DEFAULT '',
    "toolsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "draft" TEXT NOT NULL DEFAULT '',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "ChatSession_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ChatSession_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderConfig" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_ChatSession" ("createdAt", "id", "sortOrder", "title", "updatedAt") SELECT "createdAt", "id", "sortOrder", "title", "updatedAt" FROM "ChatSession";
DROP TABLE "ChatSession";
ALTER TABLE "new_ChatSession" RENAME TO "ChatSession";
CREATE INDEX "ChatSession_updatedAt_idx" ON "ChatSession"("updatedAt");
CREATE INDEX "ChatSession_sortOrder_idx" ON "ChatSession"("sortOrder");
CREATE INDEX "ChatSession_workspaceId_updatedAt_idx" ON "ChatSession"("workspaceId", "updatedAt");
CREATE INDEX "ChatSession_providerId_idx" ON "ChatSession"("providerId");
UPDATE "ChatSession"
SET "mode" = COALESCE((SELECT "mode" FROM "WorkspaceSettings" WHERE "id" = 'default'), "mode"),
    "providerId" = CASE
      WHEN EXISTS (SELECT 1 FROM "ProviderConfig" WHERE "id" = (SELECT "activeProviderId" FROM "WorkspaceSettings" WHERE "id" = 'default'))
      THEN (SELECT "activeProviderId" FROM "WorkspaceSettings" WHERE "id" = 'default')
      ELSE NULL
    END;
INSERT INTO "WorkspaceAgent" ("workspaceId", "agentId", "sortOrder")
SELECT 'workspace-personal', "id", "sortOrder" FROM "Agent" WHERE "active" = true;
INSERT INTO "SessionAgent" ("sessionId", "agentId", "sortOrder")
SELECT session."id", agent."id", agent."sortOrder"
FROM "ChatSession" AS session CROSS JOIN "Agent" AS agent
WHERE agent."active" = true;
CREATE TABLE "new_WorkspaceSettings" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'default',
    "activeProviderId" TEXT NOT NULL,
    "activeSessionId" TEXT NOT NULL,
    "activeWorkspaceId" TEXT NOT NULL DEFAULT 'workspace-personal',
    "selectedAgentId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "activeView" TEXT NOT NULL,
    "inspectorTab" TEXT NOT NULL,
    "theme" TEXT NOT NULL,
    "sidebarWidth" INTEGER NOT NULL,
    "inspectorWidth" INTEGER NOT NULL,
    "sidebarCollapsed" BOOLEAN NOT NULL,
    "inspectorCollapsed" BOOLEAN NOT NULL,
    "initialized" BOOLEAN NOT NULL DEFAULT false,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_WorkspaceSettings" ("activeProviderId", "activeSessionId", "activeView", "id", "initialized", "inspectorCollapsed", "inspectorTab", "inspectorWidth", "mode", "revision", "selectedAgentId", "sidebarCollapsed", "sidebarWidth", "theme", "updatedAt") SELECT "activeProviderId", "activeSessionId", "activeView", "id", "initialized", "inspectorCollapsed", "inspectorTab", "inspectorWidth", "mode", "revision", "selectedAgentId", "sidebarCollapsed", "sidebarWidth", "theme", "updatedAt" FROM "WorkspaceSettings";
DROP TABLE "WorkspaceSettings";
ALTER TABLE "new_WorkspaceSettings" RENAME TO "WorkspaceSettings";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "Workspace_sortOrder_idx" ON "Workspace"("sortOrder");

-- CreateIndex
CREATE INDEX "Workspace_updatedAt_idx" ON "Workspace"("updatedAt");

-- CreateIndex
CREATE INDEX "WorkspaceAgent_agentId_idx" ON "WorkspaceAgent"("agentId");

-- CreateIndex
CREATE INDEX "SessionAgent_agentId_idx" ON "SessionAgent"("agentId");
