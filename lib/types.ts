export type MainView = "chat" | "squad" | "browser" | "logs" | "prompts" | "connections";
export type InspectorTab = "browser" | "logs" | "agent";
export type SessionMode = "parallel" | "sequential" | "supervisor";
export type AgentStatus = "idle" | "thinking" | "working" | "done" | "error";
export type LogLevel = "info" | "success" | "warning" | "error";
export type ProviderPreset = "openrouter" | "openai" | "local" | "custom";
export type WorkspaceTheme = "light" | "dark";

export type Agent = {
  id: string;
  name: string;
  role: string;
  color: string;
  avatar: number;
  avatarUrl?: string;
  model: string;
  providerId: string;
  prompt: string;
  active: boolean;
  muted: boolean;
  solo: boolean;
  status: AgentStatus;
  progress: number;
};

export type ProviderConfig = {
  id: string;
  name: string;
  preset: ProviderPreset;
  baseUrl: string;
  model: string;
};

export type Attachment = {
  id: string;
  name: string;
  kind: "markdown" | "image";
  content?: string;
  dataUrl?: string;
};

export type ChatMessage = {
  id: string;
  role: "user" | "agent" | "system";
  content: string;
  createdAt: number;
  agentId?: string;
  status?: "streaming" | "done" | "error";
  attachments?: Attachment[];
};

export type WorkspaceProfile = {
  id: string;
  name: string;
  description: string;
  avatarUrl: string;
  systemPrompt: string;
  defaultProviderId: string;
  defaultMode: SessionMode;
  agentIds: string[];
  createdAt: number;
  updatedAt: number;
  isDefault: boolean;
};

export type ChatSession = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  workspaceId: string;
  mode: SessionMode;
  providerId: string;
  model: string;
  systemPrompt: string;
  agentIds: string[];
  toolsEnabled: boolean;
  draft: string;
  messages: ChatMessage[];
};

export type WorkspaceState = {
  workspaces: WorkspaceProfile[];
  activeWorkspaceId: string;
  agents: Agent[];
  providers: ProviderConfig[];
  activeProviderId: string;
  sessions: ChatSession[];
  activeSessionId: string;
  selectedAgentId: string;
  mode: SessionMode;
  activeView: MainView;
  inspectorTab: InspectorTab;
  theme: WorkspaceTheme;
  sidebarWidth: number;
  inspectorWidth: number;
  sidebarCollapsed: boolean;
  inspectorCollapsed: boolean;
};

export type ActivityLog = {
  id: string;
  createdAt: number;
  level: LogLevel;
  source: string;
  message: string;
};

export type AgentActionStatus = "awaiting_approval" | "running" | "succeeded" | "failed" | "cancelled" | "denied";
export type AgentActionType = "model_call" | "tool_action" | "provider_test";

export type AgentActionRecord = {
  id: string;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  actionType: AgentActionType;
  status: AgentActionStatus;
  workspaceId: string | null;
  workspaceName: string;
  sessionId: string | null;
  sessionTitle: string;
  agentId: string | null;
  agentName: string;
  providerId: string | null;
  providerName: string;
  model: string;
  inputPreview: string;
  resultPreview: string;
  errorPreview: string;
  input?: string;
  systemPrompt?: string;
  result?: string;
  error?: string;
};

export type SavedTaskFile = {
  name: string;
  path: string;
  size: number;
  modifiedAt: string;
};
