import type { NextRequest } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import type { ActivityLog, ChatMessage, WorkspaceState } from "@/lib/types";
import { createDefaultWorkspace } from "@/lib/seed";
import { prisma } from "@/lib/prisma";
import { normalizeActivityLogs, normalizeWorkspace } from "@/lib/workspace-data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SETTINGS_ID = "default";
const MAX_BODY_BYTES = 64 * 1024 * 1024;

function sameOrigin(request: NextRequest) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function jsonNoStore(value: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return Response.json(value, { ...init, headers });
}

function equalRecord(left: object, right: object) {
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  return Object.keys(rightRecord).every((key) => leftRecord[key] === rightRecord[key]);
}

async function deleteInChunks(ids: string[], remove: (batch: string[]) => Promise<unknown>) {
  for (let offset = 0; offset < ids.length; offset += 400) {
    await remove(ids.slice(offset, offset + 400));
  }
}

function parseAttachments(message: { attachmentsJson: string }) {
  try {
    const parsed = JSON.parse(message.attachmentsJson) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function loadSnapshot() {
  const settings = await prisma.workspaceSettings.findUnique({ where: { id: SETTINGS_ID } });
  if (!settings?.initialized) {
    return {
      initialized: false,
      revision: settings?.revision ?? 0,
      workspace: createDefaultWorkspace(),
      logs: [],
    };
  }

  const [providers, agents, workspaces, sessions, logs] = await Promise.all([
    prisma.providerConfig.findMany({ orderBy: { sortOrder: "asc" } }),
    prisma.agent.findMany({ orderBy: { sortOrder: "asc" } }),
    prisma.workspace.findMany({
      orderBy: { sortOrder: "asc" },
      include: { agents: { orderBy: { sortOrder: "asc" } } },
    }),
    prisma.chatSession.findMany({
      orderBy: { sortOrder: "asc" },
      include: {
        messages: { orderBy: { createdAt: "asc" } },
        agents: { orderBy: { sortOrder: "asc" } },
      },
    }),
    prisma.activityLog.findMany({ orderBy: { createdAt: "desc" }, take: 250 }),
  ]);

  const workspace = normalizeWorkspace({
    activeProviderId: settings.activeProviderId,
    activeWorkspaceId: settings.activeWorkspaceId,
    activeSessionId: settings.activeSessionId,
    selectedAgentId: settings.selectedAgentId,
    mode: settings.mode,
    activeView: settings.activeView,
    inspectorTab: settings.inspectorTab,
    theme: settings.theme,
    sidebarWidth: settings.sidebarWidth,
    inspectorWidth: settings.inspectorWidth,
    sidebarCollapsed: settings.sidebarCollapsed,
    inspectorCollapsed: settings.inspectorCollapsed,
    workspaces: workspaces.map((workspace) => ({
      id: workspace.id,
      name: workspace.name,
      description: workspace.description,
      avatarUrl: workspace.avatarUrl,
      systemPrompt: workspace.systemPrompt,
      defaultProviderId: workspace.defaultProviderId,
      defaultMode: workspace.defaultMode,
      agentIds: workspace.agents.map((assignment) => assignment.agentId),
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt,
      isDefault: workspace.isDefault,
    })),
    providers,
    agents,
    sessions: sessions.map((session) => ({
      id: session.id,
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      workspaceId: session.workspaceId,
      mode: session.mode,
      providerId: session.providerId ?? undefined,
      model: session.model,
      systemPrompt: session.systemPrompt,
      agentIds: session.agents.map((assignment) => assignment.agentId),
      toolsEnabled: session.toolsEnabled,
      draft: session.draft,
      messages: session.messages.map((message) => ({
        id: message.id,
        role: message.role,
        content: message.content,
        createdAt: message.createdAt,
        agentId: message.agentId ?? undefined,
        status: message.status ?? undefined,
        attachments: parseAttachments(message),
      })),
    })),
  });
  const normalizedLogs = normalizeActivityLogs(logs);

  return {
    initialized: true,
    revision: settings.revision,
    workspace,
    logs: normalizedLogs,
  };
}

async function persistSnapshot(
  workspace: WorkspaceState,
  logs: ActivityLog[],
  initializeIfEmpty: boolean,
) {
  return prisma.$transaction(async (tx) => {
    const currentSettings = await tx.workspaceSettings.findUnique({ where: { id: SETTINGS_ID } });
    if (initializeIfEmpty && currentSettings?.initialized) {
      return { revision: currentSettings.revision, skipped: true };
    }

    const currentProviders = await tx.providerConfig.findMany();
    const providerMap = new Map(currentProviders.map((provider) => [provider.id, provider]));
    for (const [sortOrder, provider] of workspace.providers.entries()) {
      const data = {
        name: provider.name,
        preset: provider.preset,
        baseUrl: provider.baseUrl,
        model: provider.model,
        sortOrder,
      };
      const existing = providerMap.get(provider.id);
      if (!existing) {
        await tx.providerConfig.create({ data: { id: provider.id, ...data } });
      } else if (!equalRecord(existing, data)) {
        await tx.providerConfig.update({ where: { id: provider.id }, data });
      }
    }

    const currentAgents = await tx.agent.findMany();
    const agentMap = new Map(currentAgents.map((agent) => [agent.id, agent]));
    for (const [sortOrder, agent] of workspace.agents.entries()) {
      const data = {
        name: agent.name,
        role: agent.role,
        color: agent.color,
        avatar: agent.avatar,
        avatarUrl: agent.avatarUrl ?? null,
        model: agent.model,
        providerId: workspace.providers.some((provider) => provider.id === agent.providerId) ? agent.providerId : null,
        prompt: agent.prompt,
        active: agent.active,
        muted: agent.muted,
        solo: agent.solo,
        status: agent.status,
        progress: agent.progress,
        sortOrder,
      };
      const existing = agentMap.get(agent.id);
      if (!existing) {
        await tx.agent.create({ data: { id: agent.id, ...data } });
      } else if (!equalRecord(existing, data)) {
        await tx.agent.update({ where: { id: agent.id }, data });
      }
    }

    const currentWorkspaces = await tx.workspace.findMany();
    const workspaceMap = new Map(currentWorkspaces.map((item) => [item.id, item]));
    for (const [sortOrder, profile] of workspace.workspaces.entries()) {
      const data = {
        name: profile.name,
        description: profile.description,
        avatarUrl: profile.avatarUrl,
        systemPrompt: profile.systemPrompt,
        defaultProviderId: profile.defaultProviderId,
        defaultMode: profile.defaultMode,
        createdAt: profile.createdAt,
        updatedAt: profile.updatedAt,
        sortOrder,
        isDefault: profile.isDefault,
      };
      const existing = workspaceMap.get(profile.id);
      if (!existing) {
        await tx.workspace.create({ data: { id: profile.id, ...data } });
      } else if (!equalRecord(existing, data)) {
        await tx.workspace.update({ where: { id: profile.id }, data });
      }
    }
    await tx.workspaceAgent.deleteMany();
    const workspaceAssignments: Prisma.WorkspaceAgentCreateManyInput[] = workspace.workspaces.flatMap((profile) =>
      profile.agentIds
        .filter((agentId) => workspace.agents.some((agent) => agent.id === agentId))
        .map((agentId, sortOrder) => ({ workspaceId: profile.id, agentId, sortOrder })),
    );
    if (workspaceAssignments.length) await tx.workspaceAgent.createMany({ data: workspaceAssignments });

    const currentSessions = await tx.chatSession.findMany();
    const sessionMap = new Map(currentSessions.map((session) => [session.id, session]));
    for (const [sortOrder, session] of workspace.sessions.entries()) {
      const data = {
        title: session.title,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        workspaceId: session.workspaceId,
        mode: session.mode,
        providerId: workspace.providers.some((provider) => provider.id === session.providerId) ? session.providerId : null,
        model: session.model,
        systemPrompt: session.systemPrompt,
        toolsEnabled: session.toolsEnabled,
        draft: session.draft,
        sortOrder,
      };
      const existing = sessionMap.get(session.id);
      if (!existing) {
        await tx.chatSession.create({ data: { id: session.id, ...data } });
      } else if (!equalRecord(existing, data)) {
        await tx.chatSession.update({ where: { id: session.id }, data });
      }
    }

    await tx.sessionAgent.deleteMany();
    const sessionAssignments: Prisma.SessionAgentCreateManyInput[] = workspace.sessions.flatMap((session) =>
      session.agentIds
        .filter((agentId) => workspace.agents.some((agent) => agent.id === agentId))
        .map((agentId, sortOrder) => ({ sessionId: session.id, agentId, sortOrder })),
    );
    if (sessionAssignments.length) await tx.sessionAgent.createMany({ data: sessionAssignments });

    const messages = workspace.sessions.flatMap((session) => session.messages.map((message: ChatMessage) => ({
      ...message,
      sessionId: session.id,
      agentId: message.agentId && workspace.agents.some((agent) => agent.id === message.agentId) ? message.agentId : null,
      attachmentsJson: JSON.stringify(message.attachments ?? []),
    })));
    const currentMessages = await tx.chatMessage.findMany();
    const messageMap = new Map(currentMessages.map((message) => [message.id, message]));
    const newMessages: Prisma.ChatMessageCreateManyInput[] = [];
    const changedMessages: Array<{ id: string; data: Prisma.ChatMessageUpdateInput }> = [];
    for (const message of messages) {
      const data = {
        sessionId: message.sessionId,
        role: message.role,
        content: message.content,
        createdAt: message.createdAt,
        agentId: message.agentId,
        status: message.status ?? null,
        attachmentsJson: message.attachmentsJson,
      };
      const existing = messageMap.get(message.id);
      if (!existing) {
        newMessages.push({ id: message.id, ...data });
      } else if (!equalRecord(existing, data)) {
        changedMessages.push({ id: message.id, data });
      }
    }
    if (newMessages.length) await tx.chatMessage.createMany({ data: newMessages });
    for (const message of changedMessages) {
      await tx.chatMessage.update({ where: { id: message.id }, data: message.data });
    }

    const currentLogs = await tx.activityLog.findMany();
    const logMap = new Map(currentLogs.map((log) => [log.id, log]));
    const newLogs: Prisma.ActivityLogCreateManyInput[] = [];
    const changedLogs: Array<{ id: string; data: Prisma.ActivityLogUpdateInput }> = [];
    for (const log of logs) {
      const data = {
        sessionId: null,
        createdAt: log.createdAt,
        level: log.level,
        source: log.source,
        message: log.message,
      };
      const existing = logMap.get(log.id);
      if (!existing) {
        newLogs.push({ id: log.id, ...data });
      } else if (!equalRecord(existing, data)) {
        changedLogs.push({ id: log.id, data });
      }
    }
    if (newLogs.length) await tx.activityLog.createMany({ data: newLogs });
    for (const log of changedLogs) {
      await tx.activityLog.update({ where: { id: log.id }, data: log.data });
    }

    const messageIds = new Set(messages.map((message) => message.id));
    const logIds = new Set(logs.map((log) => log.id));
    const sessionIds = new Set(workspace.sessions.map((session) => session.id));
    const agentIds = new Set(workspace.agents.map((agent) => agent.id));
    const providerIds = new Set(workspace.providers.map((provider) => provider.id));
    const workspaceIds = new Set(workspace.workspaces.map((profile) => profile.id));

    await deleteInChunks(
      [...messageMap.keys()].filter((id) => !messageIds.has(id)),
      (batch) => tx.chatMessage.deleteMany({ where: { id: { in: batch } } }),
    );
    await deleteInChunks(
      [...logMap.keys()].filter((id) => !logIds.has(id)),
      (batch) => tx.activityLog.deleteMany({ where: { id: { in: batch } } }),
    );
    await deleteInChunks(
      [...sessionMap.keys()].filter((id) => !sessionIds.has(id)),
      (batch) => tx.chatSession.deleteMany({ where: { id: { in: batch } } }),
    );
    await deleteInChunks(
      [...agentMap.keys()].filter((id) => !agentIds.has(id)),
      (batch) => tx.agent.deleteMany({ where: { id: { in: batch } } }),
    );
    await deleteInChunks(
      [...providerMap.keys()].filter((id) => !providerIds.has(id)),
      (batch) => tx.providerConfig.deleteMany({ where: { id: { in: batch } } }),
    );
    await deleteInChunks(
      [...workspaceMap.keys()].filter((id) => !workspaceIds.has(id)),
      (batch) => tx.workspace.deleteMany({ where: { id: { in: batch } } }),
    );

    const settingsData = {
      activeProviderId: workspace.activeProviderId,
      activeSessionId: workspace.activeSessionId,
      activeWorkspaceId: workspace.activeWorkspaceId,
      selectedAgentId: workspace.selectedAgentId,
      mode: workspace.mode,
      activeView: workspace.activeView,
      inspectorTab: workspace.inspectorTab,
      theme: workspace.theme,
      sidebarWidth: workspace.sidebarWidth,
      inspectorWidth: workspace.inspectorWidth,
      sidebarCollapsed: workspace.sidebarCollapsed,
      inspectorCollapsed: workspace.inspectorCollapsed,
      initialized: true,
      revision: (currentSettings?.revision ?? 0) + 1,
    };
    const settings = await tx.workspaceSettings.upsert({
      where: { id: SETTINGS_ID },
      create: { id: SETTINGS_ID, ...settingsData },
      update: settingsData,
    });

    return { revision: settings.revision, skipped: false };
  });
}

export async function GET(request: NextRequest) {
  if (!sameOrigin(request)) return jsonNoStore({ error: "Cross-origin requests are not accepted." }, { status: 403 });
  try {
    return jsonNoStore(await loadSnapshot());
  } catch (error) {
    console.error("Workspace database read failed.", error);
    return jsonNoStore({ error: "Workspace data could not be loaded from SQLite." }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  if (!sameOrigin(request)) return jsonNoStore({ error: "Cross-origin requests are not accepted." }, { status: 403 });

  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MAX_BODY_BYTES) {
    return jsonNoStore({ error: "The workspace payload is too large to persist." }, { status: 413 });
  }

  let body: { workspace?: unknown; logs?: unknown; initializeIfEmpty?: unknown };
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
      return jsonNoStore({ error: "The workspace payload is too large to persist." }, { status: 413 });
    }
    body = JSON.parse(raw) as typeof body;
  } catch {
    return jsonNoStore({ error: "The request body must be valid JSON." }, { status: 400 });
  }

  if (!body || typeof body !== "object" || !body.workspace || typeof body.workspace !== "object") {
    return jsonNoStore({ error: "A workspace snapshot is required." }, { status: 400 });
  }

  try {
    const workspace = normalizeWorkspace(body.workspace);
    const logs = normalizeActivityLogs(body.logs);
    const result = await persistSnapshot(workspace, logs, body.initializeIfEmpty === true);
    return jsonNoStore({
      initialized: true,
      revision: result.revision,
      skipped: result.skipped,
    });
  } catch (error) {
    console.error("Workspace database write failed.", error);
    return jsonNoStore({ error: "Workspace changes could not be committed to SQLite." }, { status: 500 });
  }
}
