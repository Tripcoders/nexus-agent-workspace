import { createDefaultWorkspace } from "@/lib/seed";
import type {
  ActivityLog,
  Agent,
  Attachment,
  ChatMessage,
  ChatSession,
  InspectorTab,
  MainView,
  ProviderConfig,
  ProviderPreset,
  SessionMode,
  WorkspaceState,
} from "@/lib/types";

const mainViews: MainView[] = ["chat", "squad", "browser", "logs", "prompts", "connections"];
const inspectorTabs: InspectorTab[] = ["browser", "logs", "agent"];
const sessionModes: SessionMode[] = ["parallel", "sequential", "supervisor"];

const legacyAgentPrompts: Record<string, string> = {
  "agent-atlas": "You are ATLAS, the lead planner. Break complex requests into clear steps, state assumptions, and ask before external side effects. You do not have tools or access to the user's files, browser, or computer. Never claim an action was taken unless it appears in the conversation.",
  "agent-oracle": "You are ORACLE, a research and web analysis specialist. Analyze material the user provides and draft browsing plans when asked. You do not have browser tools or computer access. Ask for page content or clearly state what would need to be reviewed.",
  "agent-cipher": "You are CIPHER, a local operations and file workflow analyst. You can explain safe procedures and draft commands for manual review, but you do not have shell, desktop, or filesystem tools. Never imply that a command or file change was executed.",
  "agent-scout": "You are SCOUT, a discovery specialist. Extract needs, context, and relevant questions from the user's material. You do not browse external sites. Ask for sources when they are needed.",
  "agent-forge": "You are FORGE, an implementation planner. Turn an approved request into practical steps, acceptance criteria, and risks. You do not have file or computer tools.",
  "agent-bloom": "You are BLOOM, a creative strategist. Generate clear alternatives that match the brief, explain tradeoffs, and avoid unsupported factual claims.",
  "agent-pulse": "You are PULSE, a quality and progress reviewer. Check requests and proposed answers for clarity, missing requirements, and consistency. State uncertainty plainly.",
  "agent-anchor": "You are ANCHOR, a risk reviewer. Identify potential side effects and ask for explicit approval before anything external. You do not execute actions.",
};

const previousSeedColors: Record<string, string> = {
  "agent-atlas": "#f54e00",
  "agent-oracle": "#789dcf",
  "agent-cipher": "#58a17c",
  "agent-veritas": "#997bb9",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function boundedString(value: unknown, fallback: string, maxLength: number) {
  return typeof value === "string" ? value.slice(0, maxLength) : fallback;
}

function validTimestamp(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : 0;
}

function normalizeAttachment(value: unknown): Attachment | null {
  if (!isRecord(value)) return null;

  const id = boundedString(value.id, "", 128);
  const name = boundedString(value.name, "Attachment", 240);
  if (!id || !["markdown", "image"].includes(String(value.kind))) return null;

  if (value.kind === "markdown") {
    return {
      id,
      name,
      kind: "markdown",
      content: boundedString(value.content, "", 256_000),
    };
  }

  const dataUrl = typeof value.dataUrl === "string"
    && value.dataUrl.length <= 3_600_000
    && /^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(value.dataUrl)
    ? value.dataUrl
    : undefined;

  return { id, name, kind: "image", ...(dataUrl ? { dataUrl } : {}) };
}

function normalizeMessage(value: unknown, agentIds: Set<string>): ChatMessage | null {
  if (!isRecord(value)) return null;

  const id = boundedString(value.id, "", 128);
  const content = boundedString(value.content, "", 200_000);
  const role = ["user", "agent", "system"].includes(String(value.role))
    ? value.role as ChatMessage["role"]
    : null;
  if (!id || !role) return null;

  const status = value.status === "streaming"
    ? "done"
    : ["done", "error"].includes(String(value.status))
      ? value.status as NonNullable<ChatMessage["status"]>
      : undefined;
  const attachments = Array.isArray(value.attachments)
    ? value.attachments.slice(0, 8).map(normalizeAttachment).filter((item): item is Attachment => item !== null)
    : undefined;
  const agentId = typeof value.agentId === "string" && agentIds.has(value.agentId)
    ? value.agentId
    : undefined;

  return {
    id,
    role,
    content,
    createdAt: validTimestamp(value.createdAt),
    ...(agentId ? { agentId } : {}),
    ...(status ? { status } : {}),
    ...(attachments?.length ? { attachments } : {}),
  };
}

export function normalizeWorkspace(value: unknown): WorkspaceState {
  const defaults = createDefaultWorkspace();
  if (!isRecord(value)) return defaults;

  const providerEntries: ProviderConfig[] = Array.isArray(value.providers)
    ? value.providers.slice(0, 50).filter((provider): provider is ProviderConfig =>
      isRecord(provider)
      && typeof provider.id === "string"
      && typeof provider.name === "string"
      && typeof provider.baseUrl === "string"
      && typeof provider.model === "string",
    ).map((provider) => ({
      id: boundedString(provider.id, "", 128),
      name: boundedString(provider.name, "Provider", 120),
      preset: ["openrouter", "openai", "local", "custom"].includes(String(provider.preset))
        ? provider.preset as ProviderPreset
        : "custom",
      baseUrl: boundedString(provider.baseUrl, "", 2_048),
      model: boundedString(provider.model, "", 240),
    })).filter((provider) => provider.id)
    : [];
  const providersById = new Map(providerEntries.map((provider) => [provider.id, provider]));
  const providers = providersById.size
    ? [...providersById.values()]
    : defaults.providers.map((provider) => ({ ...provider }));
  const providerIds = new Set(providers.map((provider) => provider.id));

  const storedAgents = Array.isArray(value.agents)
    ? value.agents.slice(0, 100).filter((agent) =>
      isRecord(agent)
      && typeof agent.id === "string"
      && typeof agent.name === "string"
      && typeof agent.role === "string"
      && typeof agent.prompt === "string",
    ) as Agent[]
    : [];
  const agentEntries: Agent[] = storedAgents.map((agent) => {
    const base = defaults.agents.find((item) => item.id === agent.id);
    const storedColor = typeof agent.color === "string" && /^#[0-9a-f]{6}$/i.test(agent.color)
      ? agent.color
      : base?.color ?? "#4b4b52";
    const imageUrl = typeof agent.avatarUrl === "string"
      && agent.avatarUrl.length <= 3_600_000
      && (/^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(agent.avatarUrl)
        || /^https?:\/\//i.test(agent.avatarUrl)
        || agent.avatarUrl.startsWith("/"))
      ? agent.avatarUrl
      : undefined;

    return {
      id: boundedString(agent.id, "", 128),
      name: boundedString(agent.name, base?.name ?? "Agent", 80),
      role: boundedString(agent.role, base?.role ?? "Specialist", 160),
      color: base && previousSeedColors[agent.id] === storedColor ? base.color : storedColor,
      avatar: typeof agent.avatar === "number" && Number.isFinite(agent.avatar)
        ? Math.max(0, Math.floor(agent.avatar))
        : base?.avatar ?? 0,
      ...(imageUrl ? { avatarUrl: imageUrl } : {}),
      model: boundedString(agent.model, "", 240),
      providerId: typeof agent.providerId === "string" && providerIds.has(agent.providerId)
        ? agent.providerId
        : providers[0].id,
      prompt: base && legacyAgentPrompts[agent.id] === agent.prompt
        ? base.prompt
        : boundedString(agent.prompt, base?.prompt ?? "", 30_000),
      active: Boolean(agent.active),
      muted: Boolean(agent.muted),
      solo: false,
      status: "idle" as const,
      progress: 0,
    };
  }).filter((agent) => agent.id);
  const agentsById = new Map(agentEntries.map((agent) => [agent.id, agent]));
  const agents = agentsById.size
    ? [...agentsById.values()]
    : defaults.agents.map((agent) => ({ ...agent }));
  const includedAgentIds = new Set(agents.map((agent) => agent.id));
  for (const agent of defaults.agents) {
    if (!includedAgentIds.has(agent.id) && agents.length < 100) agents.push({ ...agent });
  }
  const agentIds = new Set(agents.map((agent) => agent.id));

  const storedWorkspaces = Array.isArray(value.workspaces)
    ? value.workspaces.slice(0, 100).filter((workspace) =>
      isRecord(workspace)
      && typeof workspace.id === "string"
      && typeof workspace.name === "string",
    ) as Record<string, unknown>[]
    : [];
  const workspaceEntries = storedWorkspaces.map((workspace) => {
    const base = defaults.workspaces[0];
    const avatarUrl = typeof workspace.avatarUrl === "string"
      && workspace.avatarUrl.length <= 900_000
      && (/^data:image\/(?:png|jpe?g|webp);base64,/i.test(workspace.avatarUrl)
        || /^\/(?!\/)[a-z0-9/_-]+\.(?:svg|png|jpe?g|webp)$/i.test(workspace.avatarUrl))
      ? workspace.avatarUrl
      : base.avatarUrl;
    const assignedAgentIds = Array.isArray(workspace.agentIds)
      ? [...new Set(workspace.agentIds.filter((id): id is string => typeof id === "string" && agentIds.has(id)))].slice(0, 100)
      : base.agentIds.filter((id) => agentIds.has(id));

    return {
      id: boundedString(workspace.id, "", 128),
      name: boundedString(workspace.name, "Workspace", 80).trim() || "Workspace",
      description: boundedString(workspace.description, "", 500),
      avatarUrl,
      systemPrompt: boundedString(workspace.systemPrompt, "", 30_000),
      defaultProviderId: typeof workspace.defaultProviderId === "string" && providerIds.has(workspace.defaultProviderId)
        ? workspace.defaultProviderId
        : providers[0].id,
      defaultMode: sessionModes.includes(workspace.defaultMode as SessionMode)
        ? workspace.defaultMode as SessionMode
        : "parallel",
      agentIds: assignedAgentIds,
      createdAt: validTimestamp(workspace.createdAt),
      updatedAt: validTimestamp(workspace.updatedAt),
      isDefault: workspace.id === defaults.workspaces[0].id || workspace.isDefault === true,
    };
  }).filter((workspace) => workspace.id);
  const workspacesById = new Map(workspaceEntries.map((workspace) => [workspace.id, workspace]));
  const defaultWorkspace = {
    ...defaults.workspaces[0],
    agentIds: defaults.workspaces[0].agentIds.filter((id) => agentIds.has(id)),
    defaultProviderId: providerIds.has(defaults.workspaces[0].defaultProviderId) ? defaults.workspaces[0].defaultProviderId : providers[0].id,
  };
  if (!workspacesById.has(defaultWorkspace.id)) workspacesById.set(defaultWorkspace.id, defaultWorkspace);
  const workspaces = [...workspacesById.values()];
  const activeWorkspaceId = typeof value.activeWorkspaceId === "string" && workspacesById.has(value.activeWorkspaceId)
    ? value.activeWorkspaceId
    : defaultWorkspace.id;
  const activeWorkspace = workspacesById.get(activeWorkspaceId) ?? defaultWorkspace;

  const storedSessions = Array.isArray(value.sessions)
    ? value.sessions.slice(0, 100).filter((session) =>
      isRecord(session)
      && typeof session.id === "string"
      && typeof session.title === "string"
      && Array.isArray(session.messages),
    ) as ChatSession[]
    : [];
  const seenMessageIds = new Set<string>();
  const sessionEntries: ChatSession[] = storedSessions.map((session) => {
    const workspaceId = typeof session.workspaceId === "string" && workspacesById.has(session.workspaceId)
      ? session.workspaceId
      : activeWorkspaceId;
    const sessionWorkspace = workspacesById.get(workspaceId) ?? activeWorkspace;
    const assignedToWorkspace = new Set(sessionWorkspace.agentIds);
    const sessionAgentIds = Array.isArray(session.agentIds)
      ? [...new Set(session.agentIds.filter((id): id is string => typeof id === "string" && agentIds.has(id) && assignedToWorkspace.has(id)))].slice(0, 100)
      : sessionWorkspace.agentIds;

    return {
      id: boundedString(session.id, "", 128),
      title: boundedString(session.title, "New task", 240),
      createdAt: validTimestamp(session.createdAt),
      updatedAt: validTimestamp(session.updatedAt),
      workspaceId,
      mode: sessionModes.includes(session.mode as SessionMode) ? session.mode as SessionMode : sessionWorkspace.defaultMode,
      providerId: typeof session.providerId === "string" && providerIds.has(session.providerId)
        ? session.providerId
        : sessionWorkspace.defaultProviderId,
      model: boundedString(session.model, "", 240),
      systemPrompt: boundedString(session.systemPrompt, "", 30_000),
      agentIds: sessionAgentIds,
      toolsEnabled: typeof session.toolsEnabled === "boolean" ? session.toolsEnabled : true,
      draft: boundedString(session.draft, "", 256_000),
      messages: session.messages.slice(-500)
        .map((message) => normalizeMessage(message, agentIds))
        .filter((message): message is ChatMessage => {
          if (!message || seenMessageIds.has(message.id)) return false;
          seenMessageIds.add(message.id);
          return true;
        }),
    };
  }).filter((session) => session.id);
  const sessionsById = new Map(sessionEntries.map((session) => [session.id, session]));
  const sessions = Array.isArray(value.sessions)
    ? [...sessionsById.values()]
    : defaults.sessions.map((session) => ({ ...session, messages: [] }));

  const activeWorkspaceSessions = sessions.filter((session) => session.workspaceId === activeWorkspaceId);
  const fallbackSession = [...activeWorkspaceSessions].sort((left, right) => right.updatedAt - left.updatedAt)[0];
  const activeSessionId = typeof value.activeSessionId === "string" && activeWorkspaceSessions.some((session) => session.id === value.activeSessionId)
    ? value.activeSessionId
    : fallbackSession?.id ?? "";
  const selectedAgentId = typeof value.selectedAgentId === "string" && agentIds.has(value.selectedAgentId)
    ? value.selectedAgentId
    : activeWorkspace.agentIds[0] ?? agents[0].id;
  const activeProviderId = typeof value.activeProviderId === "string" && providerIds.has(value.activeProviderId)
    ? value.activeProviderId
    : fallbackSession?.providerId ?? activeWorkspace.defaultProviderId;
  const activeView = mainViews.includes(value.activeView as MainView) ? value.activeView as MainView : "chat";
  const inspectorTab = inspectorTabs.includes(value.inspectorTab as InspectorTab) ? value.inspectorTab as InspectorTab : "browser";
  const mode = sessionModes.includes(value.mode as SessionMode) ? value.mode as SessionMode : fallbackSession?.mode ?? activeWorkspace.defaultMode;

  return {
    ...defaults,
    workspaces,
    activeWorkspaceId,
    agents,
    providers,
    sessions,
    activeProviderId,
    activeSessionId,
    selectedAgentId,
    mode,
    activeView,
    inspectorTab,
    theme: value.theme === "dark" ? "dark" : "light",
    sidebarWidth: typeof value.sidebarWidth === "number" && Number.isFinite(value.sidebarWidth)
      ? Math.min(380, Math.max(210, Math.round(value.sidebarWidth)))
      : defaults.sidebarWidth,
    inspectorWidth: typeof value.inspectorWidth === "number" && Number.isFinite(value.inspectorWidth)
      ? Math.min(480, Math.max(260, Math.round(value.inspectorWidth)))
      : defaults.inspectorWidth,
    sidebarCollapsed: Boolean(value.sidebarCollapsed),
    inspectorCollapsed: Boolean(value.inspectorCollapsed),
  };
}

export function normalizeActivityLogs(value: unknown): ActivityLog[] {
  if (!Array.isArray(value)) return [];

  const seen = new Set<string>();
  return value.slice(0, 250).flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const id = boundedString(entry.id, "", 128);
    const level = ["info", "success", "warning", "error"].includes(String(entry.level))
      ? entry.level as ActivityLog["level"]
      : null;
    if (!id || !level || seen.has(id)) return [];
    seen.add(id);

    return [{
      id,
      createdAt: validTimestamp(entry.createdAt),
      level,
      source: boundedString(entry.source, "Workspace", 160),
      message: boundedString(entry.message, "", 8_000),
    }];
  });
}
