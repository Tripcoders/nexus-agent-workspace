"use client";

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import Image from "next/image";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Button as ShadcnButton } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import OpenRouterModelCatalog from "@/components/OpenRouterModelCatalog";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import AgentAvatar from "@/components/AgentAvatar";
import Icon, { type IconName } from "@/components/Icon";
import { createDefaultWorkspace, defaultProvider } from "@/lib/seed";
import { normalizeActivityLogs, normalizeWorkspace } from "@/lib/workspace-data";
import { agentToolLabels, agentToolNames, type AgentToolCall, type AgentToolName } from "@/lib/agent-tools";
import type { ActivityLog, Agent, AgentActionRecord, AgentActionStatus, AgentActionType, Attachment, ChatMessage, ChatSession, InspectorTab, LogLevel, MainView, ProviderConfig, ProviderPreset, SessionMode, SavedTaskFile, WorkspaceProfile, WorkspaceState } from "@/lib/types";

const MAX_ATTACHMENT_BYTES = 2_500_000;
const MAX_ACTIVE_AGENTS = 9;
const DEFAULT_AGENT_PROMPT = "You are a focused, dependable agent. Follow the assigned task, use evidence available in the conversation, state uncertainty plainly, and ask for approval before any computer or browser action. Report only work confirmed by real results.";

type LayoutTier = "wide" | "tablet" | "compact";
type DrawerPanel = "nav" | "inspector" | null;
type PersistenceStatus = "loading" | "saving" | "synced" | "error";

const navItems: { id: MainView; label: string; icon: IconName }[] = [
  { id: "chat", label: "Chat", icon: "message" },
  { id: "squad", label: "Agent squad", icon: "bot" },
  { id: "browser", label: "Browser preview", icon: "globe" },
  { id: "logs", label: "OS & logs", icon: "terminal" },
  { id: "prompts", label: "Prompt studio", icon: "sparkle" },
  { id: "connections", label: "Model connections", icon: "key" },
];

const viewTitles: Record<MainView, string> = {
  chat: "Chat",
  squad: "Agent squad",
  browser: "Browser preview",
  logs: "OS & logs",
  prompts: "Prompt studio",
  connections: "Model connections",
};

const slashCommands: { value: string; label: string; description: string; action?: MainView | "stop" | SessionMode | "clear" | "help" }[] = [
  { value: "/browser", label: "/browser", description: "Open the manual browser preview", action: "browser" },
  { value: "/logs", label: "/logs", description: "Open activity and saved task files", action: "logs" },
  { value: "/prompt", label: "/prompt", description: "Edit an agent system prompt", action: "prompts" },
  { value: "/connections", label: "/connections", description: "Configure an AI model", action: "connections" },
  { value: "/stop", label: "/stop", description: "Stop active model requests", action: "stop" },
  { value: "/parallel", label: "/parallel", description: "Ask active agents in parallel", action: "parallel" },
  { value: "/sequential", label: "/sequential", description: "Pass each answer to the next agent", action: "sequential" },
  { value: "/supervisor", label: "/supervisor", description: "Plan with the lead, then ask specialists", action: "supervisor" },
  { value: "/clear", label: "/clear", description: "Clear this session's messages", action: "clear" },
  { value: "/help", label: "/help", description: "Show keyboard shortcuts", action: "help" },
];

type Toast = { id: string; text: string; level: "info" | "success" | "error" };
type Dialog = "agent" | "agent-launch" | "task" | "session" | "workspace" | null;
type SessionSetup = Pick<ChatSession, "title" | "workspaceId" | "mode" | "providerId" | "model" | "systemPrompt" | "agentIds" | "toolsEnabled" | "draft">;
type AgentLaunchSetup = { agent: Agent; isNew: boolean; task: string; providerId: string; model: string; systemPrompt: string; toolsEnabled: boolean };
type SendMessageOptions = { workspace?: WorkspaceState; session?: ChatSession; agentIds?: string[]; onProgress?: (agentId: string, content: string) => void };
type RunResult = { status: "succeeded" | "failed" | "partial" | "cancelled"; completedAgents: number; failedAgents: number };
type AgentActionInput = {
  id: string;
  actionType: AgentActionType;
  status?: AgentActionStatus;
  workspaceId?: string | null;
  workspaceName?: string;
  sessionId?: string | null;
  sessionTitle?: string;
  agentId?: string | null;
  agentName?: string;
  providerId?: string | null;
  providerName?: string;
  model?: string;
  input: string;
  systemPrompt?: string;
};
type ToolActionContext = { workspace: WorkspaceProfile; session: ChatSession; agent: Agent; provider: ProviderConfig; model: string; systemPrompt: string };
type ModelConnectionOption = { provider: ProviderConfig; ready: boolean };
type ProviderContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
type ProviderPayloadMessage =
  | { role: "user"; content: string | ProviderContentPart[] }
  | { role: "assistant"; content: string | null; tool_calls?: AgentToolCall[] }
  | { role: "tool"; content: string; tool_call_id: string };
type PermissionRequest = { id: string; agentName: string; toolName: AgentToolName; args: Record<string, unknown>; resolve: (approved: boolean) => void };
type BrowserAutomationFrame = { title: string; url: string; screenshot: string; updatedAt: number };
type AutocompleteItem = { label: string; description: string; insert: string; icon: IconName };

function makeId(prefix = "id") {
  const randomId = globalThis.crypto?.randomUUID?.();
  return randomId ? `${prefix}-${randomId}` : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function connectionTestKey(providerId: string, model: string) {
  return `${providerId}::${model.trim()}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function timeAgo(timestamp: number) {
  if (!timestamp) return "just now";
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function clockTime(timestamp: number) {
  if (!timestamp) return "now";
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(timestamp));
}

function textPreview(value: string, limit = 46) {
  const plain = value.replace(/[#>*_`~\[\]()]/g, "").replace(/\s+/g, " ").trim();
  return plain.length > limit ? `${plain.slice(0, limit).trimEnd()}…` : plain;
}

function isLoopbackEndpoint(value: string) {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
  } catch {
    return false;
  }
}

function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function consumeCompletion(response: Response, onDelta: (value: string) => void): Promise<{ text: string; toolCalls: AgentToolCall[] }> {
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const result = await response.json() as { choices?: { message?: { content?: unknown; tool_calls?: unknown } }[] };
    const content = result.choices?.[0]?.message?.content;
    const value = typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => isRecord(part) && typeof part.text === "string" ? part.text : "").join("") : "";
    if (value) onDelta(value);
    return { text: value, toolCalls: normalizeToolCalls(result.choices?.[0]?.message?.tool_calls) };
  }
  if (!response.body) throw new Error("The model provider returned an empty response.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  let complete = "";
  const toolCalls = new Map<number, AgentToolCall>();
  const handleLine = (line: string) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let parsed: unknown;
    try { parsed = JSON.parse(data); } catch { return; }
    if (isRecord(parsed) && parsed.error !== undefined) {
      const providerError = isRecord(parsed.error) && typeof parsed.error.message === "string"
        ? parsed.error.message
        : typeof parsed.error === "string" ? parsed.error : "The model provider reported an error while streaming.";
      throw new Error(providerError.slice(0, 500));
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.choices) || !isRecord(parsed.choices[0])) return;
    const delta = parsed.choices[0].delta;
    if (!isRecord(delta)) return;
    const content = delta.content;
    const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => isRecord(part) && typeof part.text === "string" ? part.text : "").join("") : "";
    if (text) {
      complete += text;
      onDelta(text);
    }
    if (Array.isArray(delta.tool_calls)) {
      delta.tool_calls.forEach((call) => {
        if (!isRecord(call) || typeof call.index !== "number" || !Number.isInteger(call.index)) return;
        const index = call.index;
        const prior = toolCalls.get(index) ?? { id: "", type: "function" as const, function: { name: "", arguments: "" } };
        const fn = isRecord(call.function) ? call.function : {};
        toolCalls.set(index, {
          id: prior.id + (typeof call.id === "string" ? call.id : ""),
          type: "function",
          function: {
            name: prior.function.name + (typeof fn.name === "string" ? fn.name : ""),
            arguments: prior.function.arguments + (typeof fn.arguments === "string" ? fn.arguments : ""),
          },
        });
      });
    }
  };
  while (true) {
    const { value, done } = await reader.read();
    buffered += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    lines.forEach(handleLine);
    if (done) break;
  }
  if (buffered) handleLine(buffered);
  return { text: complete, toolCalls: [...toolCalls.entries()].sort((left, right) => left[0] - right[0]).map(([, call], index) => ({ ...call, id: call.id || `tool-call-${index + 1}` })) };
}

function normalizeToolCalls(input: unknown): AgentToolCall[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap((item, index) => {
    if (!isRecord(item) || !isRecord(item.function) || item.type !== "function") return [];
    const fn = item.function;
    if (typeof fn.name !== "string" || typeof fn.arguments !== "string") return [];
    return [{ id: typeof item.id === "string" && item.id ? item.id : `tool-call-${index + 1}`, type: "function" as const, function: { name: fn.name, arguments: fn.arguments } }];
  });
}

function parseToolArguments(value: string) {
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new Error("The agent returned invalid tool arguments."); }
  if (!isRecord(parsed)) throw new Error("Tool arguments must be a JSON object.");
  return parsed;
}

async function readJsonError(response: Response) {
  try {
    const result = await response.json() as { error?: unknown };
    return typeof result.error === "string" ? result.error : `Request failed (${response.status}).`;
  } catch {
    return `Request failed (${response.status}).`;
  }
}

function Button({ children, onClick, className = "", title, ariaLabel, disabled, type = "button" }: { children: ReactNode; onClick?: () => void; className?: string; title?: string; ariaLabel?: string; disabled?: boolean; type?: "button" | "submit" }) {
  return <ShadcnButton variant="unstyled" size="inherit" type={type} title={title} aria-label={ariaLabel} disabled={disabled} onClick={onClick} className={className}>{children}</ShadcnButton>;
}

export default function Workspace() {
  const reduceMotion = useReducedMotion();
  const [workspace, setWorkspace] = useState<WorkspaceState>(() => createDefaultWorkspace());
  const [hydrated, setHydrated] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [persistenceStatus, setPersistenceStatus] = useState<PersistenceStatus>("loading");
  const [persistenceError, setPersistenceError] = useState<string | null>(null);
  const [persistenceAttempt, setPersistenceAttempt] = useState(0);
  const [layoutTier, setLayoutTier] = useState<LayoutTier>("wide");
  const [drawerPanel, setDrawerPanel] = useState<DrawerPanel>(null);
  const [tabletInspectorOpen, setTabletInspectorOpen] = useState(true);
  const [apiKeys, setApiKeys] = useState<Record<string, string>>({});
  const [authenticatedProviderBases, setAuthenticatedProviderBases] = useState<Record<string, string>>({});
  const [testedProviders, setTestedProviders] = useState<string[]>([]);
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [agentActions, setAgentActions] = useState<AgentActionRecord[]>([]);
  const [agentActionTotal, setAgentActionTotal] = useState(0);
  const [agentActionLoading, setAgentActionLoading] = useState(false);
  const [agentActionError, setAgentActionError] = useState<string | null>(null);
  const [savedFiles, setSavedFiles] = useState<SavedTaskFile[]>([]);
  const [composer, setComposer] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const [editingWorkspaceId, setEditingWorkspaceId] = useState<string | null>(null);
  const [sessionSetup, setSessionSetup] = useState<SessionSetup | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [providerBusyId, setProviderBusyId] = useState<string | null>(null);
  const [browserHistory, setBrowserHistory] = useState<string[]>([]);
  const [browserIndex, setBrowserIndex] = useState(-1);
  const [browserDraft, setBrowserDraft] = useState("");
  const [browserReloadToken, setBrowserReloadToken] = useState(0);
  const [browserEngine, setBrowserEngine] = useState<"checking" | "chromium" | "other">("checking");
  const [browserAutomationFrame, setBrowserAutomationFrame] = useState<BrowserAutomationFrame | null>(null);
  const [pendingApproval, setPendingApproval] = useState<PermissionRequest | null>(null);
  const [promptDraft, setPromptDraft] = useState("");
  const workspaceShellRef = useRef<HTMLDivElement>(null);
  const viewBackStack = useRef<MainView[]>([]);
  const activeViewRef = useRef<MainView>(workspace.activeView);
  const controllers = useRef(new Map<string, AbortController>());
  const cancelledRuns = useRef(new Set<string>());
  const approvalQueue = useRef<PermissionRequest[]>([]);
  const persistenceQueue = useRef<Promise<void>>(Promise.resolve());
  const databaseFailureNotified = useRef(false);
  const previousLayoutTier = useRef<LayoutTier | null>(null);
  const paneResize = useRef<{ pane: "sidebar" | "inspector"; startX: number; startWidth: number } | null>(null);
  const activeWorkspace = workspace.workspaces.find((profile) => profile.id === workspace.activeWorkspaceId) ?? workspace.workspaces[0] ?? createDefaultWorkspace().workspaces[0];
  const activeSession = workspace.sessions.find((session) => session.id === workspace.activeSessionId && session.workspaceId === activeWorkspace?.id);
  const selectedAgent = workspace.agents.find((agent) => agent.id === workspace.selectedAgentId) ?? workspace.agents[0] ?? createDefaultWorkspace().agents[0];
  const activeProvider = workspace.providers.find((provider) => provider.id === (activeSession?.providerId ?? workspace.activeProviderId)) ?? workspace.providers[0] ?? defaultProvider;
  const currentUrl = browserIndex >= 0 ? browserHistory[browserIndex] ?? "" : "";
  const automationBrowserOpen = Boolean(browserAutomationFrame);
  const activeWorkspaceAgentIds = new Set(activeWorkspace?.agentIds ?? []);
  const activeWorkspaceAgents = workspace.agents.filter((agent) => activeWorkspaceAgentIds.has(agent.id));
  const activeAgentCount = activeWorkspaceAgents.filter((agent) => agent.active).length;
  const isRunning = workspace.agents.some((agent) => agent.status === "thinking" || agent.status === "working");
  const testedProviderSet = useMemo(() => new Set(testedProviders), [testedProviders]);
  const canUseProvider = (providerId: string, modelOverride?: string) => {
    const provider = workspace.providers.find((item) => item.id === providerId);
    if (!provider) return false;
    const model = modelOverride?.trim() || provider.model;
    const hasCredential = Boolean(apiKeys[provider.id]?.trim()) || provider.preset === "local" || isLoopbackEndpoint(provider.baseUrl);
    return hasCredential && testedProviderSet.has(connectionTestKey(providerId, model));
  };

  useEffect(() => {
    const updateLayoutTier = () => {
      const nextTier: LayoutTier = window.innerWidth > 1160 ? "wide" : window.innerWidth > 960 ? "tablet" : "compact";
      setLayoutTier(nextTier);
      if (previousLayoutTier.current !== nextTier) {
        if (nextTier === "tablet") setTabletInspectorOpen(true);
        if (nextTier !== "tablet") setDrawerPanel(null);
        previousLayoutTier.current = nextTier;
      }
    };

    updateLayoutTier();
    window.addEventListener("resize", updateLayoutTier);
    return () => window.removeEventListener("resize", updateLayoutTier);
  }, []);

  useEffect(() => {
    let active = true;
    setHydrated(false);
    setLoadError(null);
    setPersistenceStatus("loading");

    const hydrateWorkspace = async () => {
      try {
        const response = await fetch("/api/workspace", { cache: "no-store" });
        if (!response.ok) throw new Error(await readJsonError(response));
        let snapshot = await response.json() as {
          initialized?: boolean;
          revision?: number;
          workspace?: unknown;
          logs?: unknown;
        };

        if (!snapshot.initialized) {
          const candidateWorkspace = createDefaultWorkspace();
          const importResponse = await fetch("/api/workspace", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              workspace: candidateWorkspace,
              logs: [],
              initializeIfEmpty: true,
            }),
          });
          if (!importResponse.ok) throw new Error(await readJsonError(importResponse));
          const importResult = await importResponse.json() as { revision?: number; skipped?: boolean };
          if (importResult.skipped) {
            const latestResponse = await fetch("/api/workspace", { cache: "no-store" });
            if (!latestResponse.ok) throw new Error(await readJsonError(latestResponse));
            snapshot = await latestResponse.json();
          } else {
            snapshot = {
              initialized: true,
              revision: importResult.revision,
              workspace: candidateWorkspace,
              logs: [],
            };
          }
        }

        if (!active) return;
        if (!snapshot.initialized || !snapshot.workspace) throw new Error("The workspace API returned no initialized SQLite snapshot.");
        setWorkspace(normalizeWorkspace(snapshot.workspace));
        setLogs(normalizeActivityLogs(snapshot.logs));
        setHydrated(true);
        setLoadError(null);
        setPersistenceStatus("synced");
        setPersistenceError(null);
        databaseFailureNotified.current = false;
      } catch (error) {
        if (!active) return;
        const message = error instanceof Error ? error.message : "The workspace could not be loaded from SQLite.";
        setLoadError(message);
        setPersistenceError(message);
        setPersistenceStatus("error");
        databaseFailureNotified.current = true;
      }
    };

    void hydrateWorkspace();
    void fetch("/api/tasks", { cache: "no-store" }).then(async (response) => {
      if (!response.ok) return;
      const result = await response.json() as { files?: SavedTaskFile[] };
      if (Array.isArray(result.files)) setSavedFiles(result.files);
    }).catch(() => undefined);

    return () => {
      active = false;
    };
  }, [loadAttempt]);

  useEffect(() => {
    if (!hydrated) return;
    let active = true;
    const databaseTimeout = window.setTimeout(() => {
      setPersistenceStatus("saving");
      setPersistenceError(null);
      const body = JSON.stringify({ workspace, logs });
      persistenceQueue.current = persistenceQueue.current.catch(() => undefined).then(async () => {
        const response = await fetch("/api/workspace", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body,
        });
        if (!response.ok) {
          throw new Error(await readJsonError(response));
        }
        await response.json();
        if (!active) return;
        setPersistenceStatus("synced");
        setPersistenceError(null);
        if (databaseFailureNotified.current) {
          databaseFailureNotified.current = false;
          notify("Workspace database connection restored.", "success");
        }
      }).catch((error: unknown) => {
        if (!active) return;
        const message = error instanceof Error ? error.message : "Workspace changes could not be committed to SQLite.";
        setPersistenceStatus("error");
        setPersistenceError(message);
        if (databaseFailureNotified.current) return;
        databaseFailureNotified.current = true;
        notify("Workspace changes are not saved to SQLite. Retry when the database is available.", "error");
      });
    }, 700);

    return () => {
      active = false;
      window.clearTimeout(databaseTimeout);
    };
  }, [workspace, logs, hydrated, persistenceAttempt]);

  useEffect(() => {
    setBrowserDraft(currentUrl);
  }, [currentUrl]);

  useEffect(() => {
    setComposer(activeSession?.draft ?? "");
    setAttachments([]);
  }, [activeWorkspace?.id, activeSession?.id]);

  useEffect(() => {
    const userAgent = navigator.userAgent;
    setBrowserEngine(/Chrome|Chromium|Edg|OPR/i.test(userAgent) ? "chromium" : "other");
  }, []);

  useEffect(() => {
    if (!automationBrowserOpen) return;
    let active = true;
    const refreshScreenshot = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const response = await fetch("/api/browser", { cache: "no-store" });
        if (!response.ok) return;
        const result = await response.json() as { ok?: boolean; title?: string; url?: string; screenshot?: string };
        if (!active) return;
        if (!result.ok || !result.url || !result.screenshot) {
          setBrowserAutomationFrame(null);
          return;
        }
        setBrowserAutomationFrame({ title: result.title || "Chromium page", url: result.url, screenshot: result.screenshot, updatedAt: Date.now() });
      } catch { /* The last frame remains visible while Chromium is temporarily unavailable. */ }
    };
    const interval = window.setInterval(() => void refreshScreenshot(), 1_500);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [automationBrowserOpen]);

  useEffect(() => {
    setPromptDraft(selectedAgent?.prompt ?? "");
  }, [selectedAgent?.id]);

  useEffect(() => {
    activeViewRef.current = workspace.activeView;
  }, [workspace.activeView]);

  useEffect(() => {
    const handleKeys = (event: globalThis.KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const typing = target?.matches("input, textarea, select, [contenteditable='true']");
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key === "Escape") {
        event.preventDefault();
        stopRun();
        return;
      }
      if (event.key === "Escape" && pendingApproval) {
        event.preventDefault();
        resolveActionApproval(false);
        return;
      }
      if (event.key === "Escape" && dialog) {
        setDialog(null);
        return;
      }
      if (typing) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        toggleSidebar();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "j") {
        event.preventDefault();
        toggleInspector();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "n") {
        event.preventDefault();
        createSession();
      }
    };
    window.addEventListener("keydown", handleKeys);
    return () => window.removeEventListener("keydown", handleKeys);
  }, [dialog, pendingApproval, workspace.sidebarCollapsed, workspace.inspectorCollapsed, layoutTier, drawerPanel, tabletInspectorOpen]);

  useEffect(() => {
    if (!currentUrl) return;
    logEvent("info", "Browser preview", `Loaded ${currentUrl}`);
  }, [currentUrl]);

  function notify(text: string, level: Toast["level"] = "info") {
    const next = { id: makeId("toast"), text, level };
    setToast(next);
    window.setTimeout(() => setToast((current) => current?.id === next.id ? null : current), 3200);
  }

  function logEvent(level: LogLevel, source: string, message: string) {
    setLogs((current) => [{ id: makeId("log"), createdAt: Date.now(), level, source, message }, ...current].slice(0, 250));
  }

  function redactActionText(value: string) {
    const knownKeys = Object.values(apiKeys).map((key) => key.trim()).filter((key) => key.length >= 8);
    return knownKeys.reduce((text, key) => text.replaceAll(key, "[redacted credential]"), value)
      .replace(/\bsk-or-v1-[a-z0-9]{16,}\b/gi, "[redacted credential]")
      .replace(/\bsk-[a-z0-9_-]{24,}\b/gi, "[redacted credential]")
      .replace(/\bBearer\s+[a-z0-9._~+\/-]{16,}/gi, "Bearer [redacted credential]");
  }

  async function loadActionHistory(offset = 0) {
    setAgentActionLoading(true);
    setAgentActionError(null);
    try {
      const response = await fetch(`/api/actions?limit=50&offset=${offset}`, { cache: "no-store" });
      if (!response.ok) throw new Error(await readJsonError(response));
      const result = await response.json() as { actions?: AgentActionRecord[]; total?: number };
      const page = Array.isArray(result.actions) ? result.actions : [];
      setAgentActions((current) => offset === 0 ? page : [...current.filter((item) => !page.some((entry) => entry.id === item.id)), ...page]);
      setAgentActionTotal(typeof result.total === "number" ? result.total : page.length);
    } catch (error) {
      setAgentActionError(error instanceof Error ? error.message : "Action history could not be loaded.");
    } finally {
      setAgentActionLoading(false);
    }
  }

  async function createPersistentAction(input: AgentActionInput) {
    const response = await fetch("/api/actions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, input: redactActionText(input.input), systemPrompt: redactActionText(input.systemPrompt ?? "") }),
    });
    if (!response.ok) throw new Error(await readJsonError(response));
    const result = await response.json() as { action: AgentActionRecord };
    setAgentActions((current) => [result.action, ...current.filter((action) => action.id !== result.action.id)]);
    setAgentActionTotal((current) => current + 1);
    return result.action;
  }

  async function updatePersistentAction(id: string, patch: { status?: AgentActionStatus; result?: string; error?: string }) {
    const response = await fetch(`/api/actions?id=${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...patch, ...(patch.result !== undefined ? { result: redactActionText(patch.result) } : {}), ...(patch.error !== undefined ? { error: redactActionText(patch.error) } : {}) }),
    });
    if (!response.ok) throw new Error(await readJsonError(response));
    const result = await response.json() as { action: AgentActionRecord };
    setAgentActions((current) => current.map((action) => action.id === id ? { ...action, ...result.action } : action));
    return result.action;
  }

  async function retrievePersistentAction(id: string) {
    const response = await fetch(`/api/actions?id=${encodeURIComponent(id)}`, { cache: "no-store" });
    if (!response.ok) throw new Error(await readJsonError(response));
    const result = await response.json() as { action: AgentActionRecord };
    setAgentActions((current) => current.map((action) => action.id === id ? { ...action, ...result.action } : action));
    return result.action;
  }

  async function deletePersistentAction(id: string) {
    const response = await fetch(`/api/actions?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!response.ok) throw new Error(await readJsonError(response));
    setAgentActions((current) => current.filter((action) => action.id !== id));
    setAgentActionTotal((current) => Math.max(0, current - 1));
    notify("Action record deleted from SQLite.", "success");
  }

  useEffect(() => { void loadActionHistory(); }, []);

  function closeResponsiveSidebar() {
    if (layoutTier !== "wide" && drawerPanel === "nav") setDrawerPanel(null);
  }

  function toggleSidebar() {
    if (layoutTier === "wide") {
      setWorkspace((current) => ({ ...current, sidebarCollapsed: !current.sidebarCollapsed }));
      return;
    }
    setDrawerPanel((current) => current === "nav" ? null : "nav");
  }

  function toggleInspector() {
    if (layoutTier === "wide") {
      setWorkspace((current) => ({ ...current, inspectorCollapsed: !current.inspectorCollapsed }));
      return;
    }
    if (layoutTier === "tablet") {
      setTabletInspectorOpen((current) => !current);
      return;
    }
    setDrawerPanel((current) => current === "inspector" ? null : "inspector");
  }

  function openInspector() {
    if (layoutTier === "wide") {
      setWorkspace((current) => ({ ...current, inspectorCollapsed: false }));
    } else if (layoutTier === "tablet") {
      setTabletInspectorOpen(true);
    } else {
      setDrawerPanel("inspector");
    }
  }

  function closeInspector() {
    if (layoutTier === "wide") {
      setWorkspace((current) => ({ ...current, inspectorCollapsed: true }));
    } else if (layoutTier === "tablet") {
      setTabletInspectorOpen(false);
    } else {
      setDrawerPanel(null);
    }
  }

  function retryPersistence() {
    setPersistenceError(null);
    setPersistenceAttempt((current) => current + 1);
  }

  function requestActionApproval(agentName: string, toolName: AgentToolName, args: Record<string, unknown>) {
    return new Promise<boolean>((resolve) => {
      const request: PermissionRequest = { id: makeId("approval"), agentName, toolName, args, resolve };
      approvalQueue.current.push(request);
      setPendingApproval(approvalQueue.current[0] ?? null);
      logEvent("warning", agentName, `Waiting for approval: ${agentToolLabels[toolName]}.`);
    });
  }

  function resolveActionApproval(approved: boolean) {
    const request = approvalQueue.current.shift();
    if (request) request.resolve(approved);
    setPendingApproval(approvalQueue.current[0] ?? null);
  }

  function changeView(view: MainView) {
    const currentView = activeViewRef.current;
    if (view === "chat") {
      viewBackStack.current = [];
    } else if (view !== currentView) {
      viewBackStack.current = [...viewBackStack.current, currentView].slice(-24);
    }
    activeViewRef.current = view;
    setWorkspace((current) => ({
      ...current,
      activeView: view,
      inspectorTab: view === "browser" ? "browser" : view === "logs" ? "logs" : view === "squad" || view === "prompts" ? "agent" : current.inspectorTab,
    }));
    if (layoutTier !== "wide") setDrawerPanel(null);
  }

  function goBackView() {
    const previousView = viewBackStack.current.pop() ?? "chat";
    activeViewRef.current = previousView;
    setWorkspace((current) => ({
      ...current,
      activeView: previousView,
      inspectorTab: previousView === "browser" ? "browser" : previousView === "logs" ? "logs" : previousView === "squad" || previousView === "prompts" ? "agent" : current.inspectorTab,
    }));
    if (layoutTier !== "wide") setDrawerPanel(null);
  }

  function returnToChat() {
    viewBackStack.current = [];
    activeViewRef.current = "chat";
    setWorkspace((current) => ({ ...current, activeView: "chat" }));
    if (layoutTier !== "wide") setDrawerPanel(null);
  }

  function openProviderSettings(providerId?: string) {
    if (providerId) selectSessionProvider(providerId);
    changeView("connections");
  }

  function createSession() {
    const profile = activeWorkspace ?? workspace.workspaces[0];
    if (!profile) return;
    const existingSession = activeSession?.workspaceId === profile.id ? activeSession : undefined;
    const assignedAgents = profile.agentIds.filter((id) => workspace.agents.some((agent) => agent.id === id && agent.active));
    setSessionSetup({
      title: "New task",
      workspaceId: profile.id,
      mode: existingSession?.mode ?? profile.defaultMode,
      providerId: existingSession?.providerId ?? profile.defaultProviderId,
      model: existingSession?.model ?? "",
      systemPrompt: existingSession?.systemPrompt ?? "",
      agentIds: existingSession?.agentIds ?? assignedAgents,
      toolsEnabled: existingSession?.toolsEnabled ?? true,
      draft: "",
    });
    setDialog("session");
  }

  function saveNewSession(setup: SessionSetup) {
    const profile = workspace.workspaces.find((item) => item.id === setup.workspaceId);
    if (!profile) {
      notify("Choose a workspace before creating this session.", "error");
      return;
    }
    const now = Date.now();
    const session: ChatSession = {
      ...setup,
      id: makeId("session"),
      title: setup.title.trim() || "New task",
      workspaceId: profile.id,
      providerId: workspace.providers.some((provider) => provider.id === setup.providerId) ? setup.providerId : profile.defaultProviderId,
      agentIds: [...new Set(setup.agentIds)].filter((agentId) => profile.agentIds.includes(agentId) && workspace.agents.some((agent) => agent.id === agentId)),
      draft: setup.draft.slice(0, 256_000),
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    viewBackStack.current = [];
    activeViewRef.current = "chat";
    setWorkspace((current) => ({
      ...current,
      sessions: [session, ...current.sessions],
      activeWorkspaceId: profile.id,
      activeSessionId: session.id,
      activeProviderId: session.providerId,
      selectedAgentId: session.agentIds[0] ?? profile.agentIds[0] ?? current.selectedAgentId,
      mode: session.mode,
      activeView: "chat",
      ...(layoutTier === "wide" ? { sidebarCollapsed: false } : {}),
    }));
    setComposer(session.draft);
    setAttachments([]);
    setSessionSetup(null);
    setDialog(null);
    setDrawerPanel(null);
    logEvent("success", "Sessions", `Created “${session.title}” in ${profile.name}.`);
    notify("Session configuration saved. Draft is stored in SQLite.", "success");
  }

  function selectWorkspace(workspaceId: string) {
    const profile = workspace.workspaces.find((item) => item.id === workspaceId);
    if (!profile) return;
    const sessions = workspace.sessions.filter((session) => session.workspaceId === workspaceId).sort((left, right) => right.updatedAt - left.updatedAt);
    const latestSession = sessions[0];
    viewBackStack.current = [];
    activeViewRef.current = "chat";
    setWorkspace((current) => ({
      ...current,
      activeWorkspaceId: workspaceId,
      activeSessionId: latestSession?.id ?? "",
      activeProviderId: latestSession?.providerId ?? profile.defaultProviderId,
      selectedAgentId: profile.agentIds.includes(current.selectedAgentId) ? current.selectedAgentId : profile.agentIds[0] ?? current.agents[0]?.id ?? "",
      mode: latestSession?.mode ?? profile.defaultMode,
      activeView: "chat",
    }));
    setDrawerPanel(null);
  }

  function openWorkspaceDialog(workspaceId?: string) {
    setEditingWorkspaceId(workspaceId ?? null);
    setDialog("workspace");
  }

  function saveWorkspaceProfile(profile: WorkspaceProfile) {
    const existing = workspace.workspaces.find((item) => item.id === profile.id);
    const savedProfile: WorkspaceProfile = {
      ...profile,
      name: profile.name.trim(),
      description: profile.description.trim(),
      agentIds: [...new Set(profile.agentIds)].filter((agentId) => workspace.agents.some((agent) => agent.id === agentId)),
      createdAt: existing?.createdAt ?? Date.now(),
      updatedAt: Date.now(),
      isDefault: existing?.isDefault ?? false,
    };
    viewBackStack.current = [];
    activeViewRef.current = "chat";
    setWorkspace((current) => {
      const workspaces = existing
        ? current.workspaces.map((item) => item.id === savedProfile.id ? savedProfile : item)
        : [...current.workspaces, savedProfile];
      const sessions = current.sessions.map((session) => session.workspaceId === savedProfile.id
        ? { ...session, agentIds: session.agentIds.filter((agentId) => savedProfile.agentIds.includes(agentId)) }
        : session);
      const sameWorkspace = current.activeWorkspaceId === savedProfile.id;
      const selectedSession = sameWorkspace ? sessions.find((session) => session.id === current.activeSessionId) : undefined;
      const fallbackSession = sessions.filter((session) => session.workspaceId === savedProfile.id).sort((left, right) => right.updatedAt - left.updatedAt)[0];
      const nextSession = selectedSession ?? fallbackSession;
      return {
        ...current,
        workspaces,
        sessions,
        activeWorkspaceId: savedProfile.id,
        activeSessionId: nextSession?.id ?? "",
        activeProviderId: nextSession?.providerId ?? savedProfile.defaultProviderId,
        selectedAgentId: savedProfile.agentIds.includes(current.selectedAgentId) ? current.selectedAgentId : savedProfile.agentIds[0] ?? current.agents[0]?.id ?? "",
        mode: nextSession?.mode ?? savedProfile.defaultMode,
        activeView: "chat",
        ...(layoutTier === "wide" ? { sidebarCollapsed: false } : {}),
      };
    });
    setDialog(null);
    setDrawerPanel(null);
    logEvent("success", "Workspaces", `${existing ? "Updated" : "Created"} ${savedProfile.name}.`);
    notify(`${savedProfile.name} workspace saved.`, "success");
  }

  function setSessionMode(mode: SessionMode) {
    setWorkspace((current) => ({
      ...current,
      mode,
      sessions: current.sessions.map((session) => session.id === current.activeSessionId ? { ...session, mode, updatedAt: Date.now() } : session),
    }));
  }

  function selectSessionProvider(providerId: string) {
    setWorkspace((current) => ({
      ...current,
      activeProviderId: providerId,
      sessions: current.sessions.map((session) => session.id === current.activeSessionId ? { ...session, providerId, model: "", updatedAt: Date.now() } : session),
    }));
  }

  function changeComposer(value: string) {
    setComposer(value);
    if (!activeSession) return;
    setWorkspace((current) => ({
      ...current,
      sessions: current.sessions.map((session) => session.id === activeSession.id ? { ...session, draft: value.slice(0, 256_000), updatedAt: Date.now() } : session),
    }));
  }

  function beginPaneResize(pane: "sidebar" | "inspector", event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    paneResize.current = {
      pane,
      startX: event.clientX,
      startWidth: pane === "sidebar" ? workspace.sidebarWidth : workspace.inspectorWidth,
    };
  }

  function movePaneResize(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = paneResize.current;
    if (!drag) return;
    const delta = event.clientX - drag.startX;
    const width = drag.startWidth + (drag.pane === "sidebar" ? delta : -delta);
    setWorkspace((current) => drag.pane === "sidebar"
      ? { ...current, sidebarWidth: Math.min(380, Math.max(210, Math.round(width))) }
      : { ...current, inspectorWidth: Math.min(480, Math.max(260, Math.round(width))) });
  }

  function endPaneResize() {
    paneResize.current = null;
  }

  function resizePaneWithKeyboard(pane: "sidebar" | "inspector", event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = pane === "sidebar"
      ? event.key === "ArrowRight" ? 16 : -16
      : event.key === "ArrowLeft" ? 16 : -16;
    setWorkspace((current) => pane === "sidebar"
      ? { ...current, sidebarWidth: Math.min(380, Math.max(210, current.sidebarWidth + delta)) }
      : { ...current, inspectorWidth: Math.min(480, Math.max(260, current.inspectorWidth + delta)) });
  }

  function updateMessages(sessionId: string, update: (messages: ChatMessage[]) => ChatMessage[]) {
    setWorkspace((current) => ({
      ...current,
      sessions: current.sessions.map((session) => session.id === sessionId ? { ...session, messages: update(session.messages), updatedAt: Date.now() } : session),
    }));
  }

  function changeAgent(agentId: string, update: Partial<Agent>) {
    setWorkspace((current) => ({ ...current, agents: current.agents.map((agent) => agent.id === agentId ? { ...agent, ...update } : agent) }));
  }

  function selectAgent(agentId: string, showEditor = false) {
    setWorkspace((current) => ({
      ...current,
      selectedAgentId: agentId,
      inspectorTab: "agent",
      ...(layoutTier === "wide" ? { inspectorCollapsed: false } : {}),
    }));
    if (layoutTier === "tablet") setTabletInspectorOpen(true);
    if (layoutTier === "compact") setDrawerPanel("inspector");
    if (showEditor) {
      setEditingAgentId(agentId);
      setDialog("agent");
    }
  }

  function openAgentLaunchDialog() {
    setDialog("agent-launch");
  }

  function toggleAgent(agentId: string) {
    const agent = workspace.agents.find((item) => item.id === agentId);
    if (!agent) return;
    if (!agent.active && activeAgentCount >= MAX_ACTIVE_AGENTS) {
      notify("All nine agent profiles are already active.", "error");
      return;
    }
    setWorkspace((current) => ({
      ...current,
      agents: current.agents.map((item) => item.id === agentId ? { ...item, active: !agent.active, status: "idle" } : item),
      workspaces: !agent.active ? current.workspaces.map((profile) => profile.id === current.activeWorkspaceId && !profile.agentIds.includes(agentId)
        ? { ...profile, agentIds: [...profile.agentIds, agentId], updatedAt: Date.now() }
        : profile) : current.workspaces,
    }));
    logEvent("info", "Agent squad", `${agent.name} ${agent.active ? "removed from" : "added to"} the active squad.`);
  }

  function saveAgent(agent: Agent) {
    setWorkspace((current) => ({ ...current, agents: current.agents.map((item) => item.id === agent.id ? { ...agent, status: item.status } : item) }));
    setWorkspace((current) => ({ ...current, selectedAgentId: agent.id }));
    setPromptDraft(agent.prompt);
    logEvent("success", "Agent squad", `${agent.name} profile saved and propagated to upcoming runs.`);
    setDialog(null);
    notify("Agent profile saved and propagated.", "success");
  }

  async function launchConfiguredAgent(setup: AgentLaunchSetup, onProgress: (agentId: string, content: string) => void): Promise<RunResult> {
    const failed: RunResult = { status: "failed", completedAgents: 0, failedAgents: 1 };
    const profile = workspace.workspaces.find((item) => item.id === workspace.activeWorkspaceId);
    const provider = workspace.providers.find((item) => item.id === setup.providerId);
    const task = setup.task.trim();
    if (!profile || !provider || !task) {
      notify("Choose a workspace, provider, and task before launching the agent.", "error");
      return failed;
    }
    const model = setup.model.trim() || provider.model;
    if (!canUseProvider(provider.id, model)) {
      notify("Test the selected provider and model before dispatching this task.", "error");
      return failed;
    }
    const existingAgent = workspace.agents.find((item) => item.id === setup.agent.id);
    if (!setup.isNew && !existingAgent) {
      notify("That agent profile is no longer available. Refresh the roster and try again.", "error");
      return failed;
    }
    if (setup.isNew && existingAgent) {
      notify("That agent ID already exists. Create the profile again to avoid overwriting it.", "error");
      return failed;
    }
    const isAssigned = profile.agentIds.includes(setup.agent.id);
    const isActive = existingAgent?.active ?? false;
    if ((!isAssigned || !isActive) && activeAgentCount >= MAX_ACTIVE_AGENTS) {
      notify(`This workspace already has ${MAX_ACTIVE_AGENTS} active agents. Deactivate one before adding another.`, "error");
      return failed;
    }

    const agent: Agent = {
      ...setup.agent,
      name: setup.agent.name.trim(),
      role: setup.agent.role.trim(),
      providerId: provider.id,
      model: setup.model.trim(),
      prompt: setup.systemPrompt.trim() || DEFAULT_AGENT_PROMPT,
      active: true,
      muted: false,
      solo: false,
      status: "idle",
      progress: 0,
    };
    if (agent.name.length < 2 || !agent.role) {
      notify("Add an agent name and role before launching.", "error");
      return failed;
    }

    const now = Date.now();
    const session: ChatSession = {
      id: makeId("session"),
      title: textPreview(task, 42) || "Agent task",
      createdAt: now,
      updatedAt: now,
      workspaceId: profile.id,
      mode: "parallel",
      providerId: provider.id,
      model: "",
      systemPrompt: "",
      agentIds: [agent.id],
      toolsEnabled: setup.toolsEnabled,
      draft: "",
      messages: [],
    };
    const updatedProfile: WorkspaceProfile = {
      ...profile,
      agentIds: [...new Set([...profile.agentIds, agent.id])],
      updatedAt: now,
    };
    const nextWorkspace: WorkspaceState = {
      ...workspace,
      workspaces: workspace.workspaces.map((item) => item.id === profile.id ? updatedProfile : item),
      agents: existingAgent
        ? workspace.agents.map((item) => item.id === agent.id ? agent : item)
        : [...workspace.agents, agent],
      sessions: [session, ...workspace.sessions],
      activeWorkspaceId: profile.id,
      activeSessionId: session.id,
      activeProviderId: provider.id,
      selectedAgentId: agent.id,
      mode: session.mode,
      activeView: "chat",
      ...(layoutTier === "wide" ? { sidebarCollapsed: false } : {}),
    };
    const nextLogs = [{ id: makeId("log"), createdAt: now, level: "info" as const, source: "Agent squad", message: `${agent.name} assigned a new task: ${textPreview(task, 160)}` }, ...logs].slice(0, 250);

    setPersistenceStatus("saving");
    setPersistenceError(null);
    try {
      const response = await fetch("/api/workspace", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspace: nextWorkspace, logs: nextLogs }),
      });
      if (!response.ok) throw new Error(await readJsonError(response));
      await response.json();
      setWorkspace(nextWorkspace);
      setLogs(nextLogs);
      setPersistenceStatus("synced");
      setPersistenceError(null);
      setPromptDraft(agent.prompt);
      setComposer(task);
      setAttachments([]);
      viewBackStack.current = [];
      activeViewRef.current = "chat";
      setDrawerPanel(null);
      const result = await sendMessage(task, [], { workspace: nextWorkspace, session, agentIds: [agent.id], onProgress });
      if (result.status === "succeeded") notify(`${agent.name} completed the task and saved its result to Action history.`, "success");
      else if (result.status === "partial") notify(`${agent.name} returned a partial result. Check Action history and SQLite status.`, "error");
      else if (result.status === "cancelled") notify(`${agent.name}'s run was stopped. Check Action history for the last saved state.`);
      else notify(`${agent.name}'s request did not complete or could not be recorded. Check SQLite health and Action history.`, "error");
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "The agent configuration could not be saved.";
      setPersistenceStatus("error");
      setPersistenceError(message);
      notify(`Agent run stopped before the provider call: ${message}`, "error");
      return failed;
    }
  }

  function savePrompt() {
    if (!selectedAgent) return;
    changeAgent(selectedAgent.id, { prompt: promptDraft });
    logEvent("success", "Prompt studio", `${selectedAgent.name} prompt saved and propagated to upcoming runs.`);
    notify("System prompt saved and propagated.", "success");
  }

  function addProvider(preset: ProviderPreset) {
    const details: Record<ProviderPreset, { name: string; baseUrl: string; model: string }> = {
      openrouter: { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
      openai: { name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
      local: { name: "Local model", baseUrl: "http://127.0.0.1:1234/v1", model: "local-model" },
      custom: { name: "Custom endpoint", baseUrl: "https://", model: "" },
    };
    const config: ProviderConfig = { id: makeId("provider"), preset, ...details[preset] };
    setWorkspace((current) => ({
      ...current,
      providers: [...current.providers, config],
      activeProviderId: config.id,
      sessions: current.sessions.map((session) => session.id === current.activeSessionId ? { ...session, providerId: config.id, model: "" } : session),
    }));
    changeView("connections");
    logEvent("info", "Model connections", `${config.name} connection added.`);
    notify(`${config.name} connection added.`);
  }

  function updateProvider(providerId: string, patch: Partial<ProviderConfig>) {
    setWorkspace((current) => ({
      ...current,
      providers: current.providers.map((provider) => provider.id === providerId ? { ...provider, ...patch } : provider),
      sessions: "model" in patch ? current.sessions.map((session) => session.providerId === providerId ? { ...session, model: "" } : session) : current.sessions,
    }));
    if ("baseUrl" in patch || "model" in patch) setTestedProviders((current) => current.filter((key) => !key.startsWith(`${providerId}::`)));
    if ("baseUrl" in patch) setAuthenticatedProviderBases((current) => {
      const next = { ...current };
      delete next[providerId];
      return next;
    });
  }

  function removeProvider(providerId: string) {
    if (workspace.providers.length <= 1) {
      notify("Keep at least one model connection.");
      return;
    }
    const provider = workspace.providers.find((item) => item.id === providerId);
    if (!provider || !window.confirm(`Remove ${provider.name}? Agent assignments will move to the remaining connection.`)) return;
    const replacement = workspace.providers.find((item) => item.id !== providerId)!;
    setWorkspace((current) => ({
      ...current,
      providers: current.providers.filter((item) => item.id !== providerId),
      activeProviderId: current.activeProviderId === providerId ? replacement.id : current.activeProviderId,
      agents: current.agents.map((agent) => agent.providerId === providerId ? { ...agent, providerId: replacement.id } : agent),
      workspaces: current.workspaces.map((profile) => profile.defaultProviderId === providerId ? { ...profile, defaultProviderId: replacement.id } : profile),
      sessions: current.sessions.map((session) => session.providerId === providerId ? { ...session, providerId: replacement.id } : session),
    }));
    setApiKeys((current) => { const next = { ...current }; delete next[providerId]; return next; });
    setTestedProviders((current) => current.filter((key) => !key.startsWith(`${providerId}::`)));
    setAuthenticatedProviderBases((current) => { const next = { ...current }; delete next[providerId]; return next; });
    logEvent("warning", "Model connections", `${provider.name} connection removed.`);
    notify("Connection removed.");
  }

  function useProviderForSquad(providerId: string) {
    if (!canUseProvider(providerId)) {
      notify("Test this provider successfully before assigning it to the squad.", "error");
      return;
    }
    setWorkspace((current) => ({
      ...current,
      activeProviderId: providerId,
      agents: current.agents.map((agent) => activeWorkspaceAgentIds.has(agent.id) ? { ...agent, providerId } : agent),
      workspaces: current.workspaces.map((profile) => profile.id === current.activeWorkspaceId ? { ...profile, defaultProviderId: providerId, updatedAt: Date.now() } : profile),
      sessions: current.sessions.map((session) => session.workspaceId === current.activeWorkspaceId ? { ...session, providerId } : session),
    }));
    logEvent("success", "Model connections", "Selected provider assigned to all agents.");
    notify("Provider assigned to the squad.", "success");
  }

  async function testProvider(providerId: string, modelOverride?: string): Promise<boolean> {
    const provider = workspace.providers.find((item) => item.id === providerId);
    if (!provider) return false;
    const model = modelOverride?.trim() || provider.model.trim();
    const testKey = connectionTestKey(providerId, model);
    setTestedProviders((current) => current.filter((key) => key !== testKey));
    if (!model) {
      notify("Enter a model ID before testing the connection.", "error");
      return false;
    }
    if (!apiKeys[providerId]?.trim() && provider.preset !== "local" && !isLoopbackEndpoint(provider.baseUrl)) {
      notify("Paste an API key first. Keys stay in this browser tab.", "error");
      return false;
    }
    setProviderBusyId(providerId);
    logEvent("info", "Model connections", `Testing ${provider.name} (${model}).`);
    let actionId = "";
    try {
      const action = await createPersistentAction({
        id: makeId("action"),
        actionType: "provider_test",
        status: "running",
        workspaceId: activeWorkspace.id,
        workspaceName: activeWorkspace.name,
        sessionId: activeSession?.id,
        sessionTitle: activeSession?.title,
        agentName: "Provider connection test",
        providerId: provider.id,
        providerName: provider.name,
        model,
        input: "Connection test: reply with the single word CONNECTED.",
        systemPrompt: "Reply with the single word CONNECTED.",
      });
      actionId = action.id;
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: provider.baseUrl, model, apiKey: apiKeys[providerId] ?? "", maxTokens: 48, systemPrompt: "Reply with the single word CONNECTED.", messages: [{ role: "user", content: "Connection test" }] }),
      });
      if (!response.ok) throw new Error(await readJsonError(response));
      let answer = "";
      await consumeCompletion(response, (chunk) => { answer += chunk; });
      if (!answer.trim()) throw new Error("The provider returned no response content. Check the selected model and retry.");
      await updatePersistentAction(actionId, { status: "succeeded", result: answer || "Provider returned a response." });
      setTestedProviders((current) => current.includes(testKey) ? current : [...current, testKey]);
      logEvent("success", "Model connections", `${provider.name} returned a response successfully.`);
      notify(answer ? `${provider.name} replied. Connection looks good.` : `${provider.name} responded.`, "success");
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : "The connection could not be tested.";
      if (actionId) {
        try { await updatePersistentAction(actionId, { status: "failed", error: message }); } catch { /* The original connection error remains the actionable message. */ }
      }
      logEvent("error", "Model connections", `${provider.name}: ${message}`);
      notify(message, "error");
      return false;
    } finally {
      setProviderBusyId(null);
    }
  }

  function updateProviderKey(providerId: string, key: string) {
    setApiKeys((current) => ({ ...current, [providerId]: key }));
    setTestedProviders((current) => current.filter((testKey) => !testKey.startsWith(`${providerId}::`)));
    setAuthenticatedProviderBases((current) => {
      const next = { ...current };
      delete next[providerId];
      return next;
    });
  }

  async function requestAndRunTool(agentName: string, toolCall: AgentToolCall, signal: AbortSignal, context: ToolActionContext) {
    const rawInput = JSON.stringify({ tool: toolCall.function.name, arguments: toolCall.function.arguments }).slice(0, 280_000);
    const createToolRecord = (status: AgentActionStatus, input = rawInput) => createPersistentAction({
      id: makeId("action"),
      actionType: "tool_action",
      status,
      workspaceId: context.workspace.id,
      workspaceName: context.workspace.name,
      sessionId: context.session.id,
      sessionTitle: context.session.title,
      agentId: context.agent.id,
      agentName,
      providerId: context.provider.id,
      providerName: context.provider.name,
      model: context.model,
      input,
      systemPrompt: context.systemPrompt,
    });

    if (!agentToolNames.includes(toolCall.function.name as AgentToolName)) {
      const action = await createToolRecord("running");
      await updatePersistentAction(action.id, { status: "failed", error: "This tool is not available in the workspace." });
      return JSON.stringify({ ok: false, error: "This tool is not available in the workspace." });
    }
    const toolName = toolCall.function.name as AgentToolName;
    let args: Record<string, unknown>;
    try {
      args = parseToolArguments(toolCall.function.arguments);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Invalid tool arguments.";
      const action = await createToolRecord("running");
      await updatePersistentAction(action.id, { status: "failed", error: message });
      return JSON.stringify({ ok: false, error: message });
    }

    const action = await createToolRecord("awaiting_approval");
    try {
      logEvent("info", agentName, `${agentToolLabels[toolName]} is waiting for approval.`);
      const approved = await requestActionApproval(agentName, toolName, args);
      if (!approved || signal.aborted) {
        const cancelled = signal.aborted;
        const message = cancelled ? "The run was stopped before this action was approved." : "The user denied this action.";
        await updatePersistentAction(action.id, { status: cancelled ? "cancelled" : "denied", result: message });
        logEvent("warning", agentName, `${agentToolLabels[toolName]} ${cancelled ? "cancelled" : "denied by the user"}.`);
        return JSON.stringify({ ok: false, denied: !cancelled, cancelled, message: `${message} Do not repeat it; continue without performing it.` });
      }

      // The record must be durable before any host or browser side effect starts.
      await updatePersistentAction(action.id, { status: "running" });
      logEvent("info", agentName, `${agentToolLabels[toolName]} approved.`);
      if (toolName === "run_powershell") {
        const command = typeof args.command === "string" ? args.command : "";
        const workingDirectory = typeof args.working_directory === "string" && args.working_directory.trim() ? args.working_directory : undefined;
        const response = await fetch("/api/runtime", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal,
          body: JSON.stringify({ command, workingDirectory }),
        });
        if (!response.ok) throw new Error(await readJsonError(response));
        if (!response.body) throw new Error("PowerShell did not return a live output stream.");

        let output = "";
        const pendingLines: Record<"stdout" | "stderr", string> = { stdout: "", stderr: "" };
        let exitCode: number | null = null;
        let failure = "";
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffered = "";
        const logOutput = (stream: "stdout" | "stderr", text: string) => {
          output = `${output}${text}`.slice(-48_000);
          const lines = `${pendingLines[stream]}${text.replace(/\r/g, "\n")}`.split("\n");
          pendingLines[stream] = lines.pop() ?? "";
          lines.filter(Boolean).slice(0, 18).forEach((line) => logEvent(stream === "stderr" ? "warning" : "info", `${agentName} · PowerShell`, line.slice(0, 1_000)));
        };
        const handleRuntimeLine = (line: string) => {
          if (!line.startsWith("data:")) return;
          let event: unknown;
          try { event = JSON.parse(line.slice(5).trim()); } catch { return; }
          if (!isRecord(event) || typeof event.type !== "string") return;
          if (event.type === "started") {
            logEvent("info", `${agentName} · PowerShell`, `Started in ${typeof event.workingDirectory === "string" ? event.workingDirectory : "the workspace"}.`);
          } else if (event.type === "output" && (event.channel === "stdout" || event.channel === "stderr") && typeof event.text === "string") {
            logOutput(event.channel, event.text);
          } else if (event.type === "exit") {
            exitCode = typeof event.code === "number" ? event.code : null;
            (Object.keys(pendingLines) as (keyof typeof pendingLines)[]).forEach((channel) => {
              if (pendingLines[channel]) logEvent(channel === "stderr" ? "warning" : "info", `${agentName} · PowerShell`, pendingLines[channel].slice(0, 1_000));
              pendingLines[channel] = "";
            });
          } else if ((event.type === "error" || event.type === "timeout" || event.type === "output_limit") && typeof event.text === "string") {
            failure = event.text;
            logEvent(event.type === "error" ? "error" : "warning", `${agentName} · PowerShell`, event.text);
          }
        };
        while (true) {
          const { value, done } = await reader.read();
          buffered += decoder.decode(value ?? new Uint8Array(), { stream: !done });
          const lines = buffered.split("\n");
          buffered = lines.pop() ?? "";
          lines.forEach(handleRuntimeLine);
          if (done) break;
        }
        if (buffered) handleRuntimeLine(buffered);
        const ok = !failure && exitCode === 0;
        const result = JSON.stringify({ ok, exitCode, output: output.slice(-24_000), ...(failure ? { notice: failure } : {}) });
        const error = ok ? "" : failure || `PowerShell finished with exit code ${exitCode ?? "unknown"}.`;
        await updatePersistentAction(action.id, { status: ok ? "succeeded" : "failed", result, error });
        logEvent(ok ? "success" : "warning", `${agentName} · PowerShell`, ok ? "Command finished with exit code 0." : error);
        return result;
      }

      const browserActions: Record<Exclude<AgentToolName, "run_powershell">, { action: string; payload?: Record<string, unknown> }> = {
        open_chromium: { action: "open", payload: { url: args.url } },
        browser_navigate: { action: "navigate", payload: { url: args.url } },
        browser_read_page: { action: "read" },
        browser_click: { action: "click", payload: { selector: args.selector } },
        browser_type: { action: "type", payload: { selector: args.selector, text: args.text } },
        browser_press_key: { action: "press", payload: { key: args.key } },
        browser_screenshot: { action: "screenshot" },
      };
      const browserAction = browserActions[toolName];
      const response = await fetch("/api/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({ action: browserAction.action, ...browserAction.payload }),
      });
      if (!response.ok) throw new Error(await readJsonError(response));
      const result = await response.json() as { ok?: boolean; result?: string; title?: string; url?: string; screenshot?: string; error?: string };
      if (!result.ok) throw new Error(result.error || "The Chromium action failed.");
      if (result.title && result.url && result.screenshot) setBrowserAutomationFrame({ title: result.title, url: result.url, screenshot: result.screenshot, updatedAt: Date.now() });
      logEvent("success", `${agentName} · Chromium`, result.result || `Updated ${result.url || "the browser"}.`);
      const { screenshot: _screenshot, ...modelResult } = result;
      const persistedResult = JSON.stringify(modelResult);
      await updatePersistentAction(action.id, { status: "succeeded", result: persistedResult });
      return persistedResult;
    } catch (error) {
      const message = error instanceof Error ? error.message : "The approved tool action failed.";
      try {
        await updatePersistentAction(action.id, { status: signal.aborted ? "cancelled" : "failed", result: "", error: signal.aborted ? "Stopped by the user." : message });
      } catch (historyError) {
        logEvent("error", "Action history", historyError instanceof Error ? historyError.message : "Tool action result could not be stored.");
      }
      throw error;
    }
  }

  async function sendMessage(inputText?: string, inputAttachments?: Attachment[], options: SendMessageOptions = {}): Promise<RunResult> {
    const runWorkspace = options.workspace ?? workspace;
    const typed = (inputText ?? composer).trim();
    const messageAttachments = inputAttachments ?? attachments;
    if (inputText === undefined && typed.startsWith("/")) {
      const command = typed.split(/\s+/)[0].toLowerCase();
      const commandEntry = slashCommands.find((item) => item.value === command);
      if (commandEntry?.action) {
        runSlashCommand(commandEntry.action);
        changeComposer("");
        return { status: "succeeded", completedAgents: 0, failedAgents: 0 };
      }
    }
    if (!typed && messageAttachments.length === 0) return { status: "failed", completedAgents: 0, failedAgents: 0 };
    if (isRunning) {
      notify("Stop the current run before starting another.");
      return { status: "failed", completedAgents: 0, failedAgents: 1 };
    }
    const sessionCandidate = options.session ?? activeSession;
    if (!sessionCandidate) {
      createSession();
      notify("Configure a session before sending this task.");
      return { status: "failed", completedAgents: 0, failedAgents: 1 };
    }
    const session: ChatSession = sessionCandidate;
    const workspaceCandidate = runWorkspace.workspaces.find((profile) => profile.id === session.workspaceId);
    if (!workspaceCandidate) {
      notify("This session has no saved workspace. Choose a workspace and try again.", "error");
      return { status: "failed", completedAgents: 0, failedAgents: 1 };
    }
    const sessionWorkspace: WorkspaceProfile = workspaceCandidate;
    const assignedAgentIds = new Set(sessionWorkspace.agentIds.filter((id) => session.agentIds.includes(id)));
    const mention = typed.match(/(?:^|\s)@([a-z0-9_-]+)/i)?.[1]?.toLowerCase();
    let targets = runWorkspace.agents.filter((agent) => assignedAgentIds.has(agent.id) && agent.active && !agent.muted && (!options.agentIds || options.agentIds.includes(agent.id)));
    const soloAgent = targets.find((agent) => agent.solo);
    if (mention && mention !== "all") {
      const mentionedAgent = targets.find((agent) => agent.name.toLowerCase() === mention || agent.id.toLowerCase() === mention);
      if (!mentionedAgent) {
        notify(`No active agent assigned to this session matches @${mention}.`, "error");
        return { status: "failed", completedAgents: 0, failedAgents: 1 };
      }
      targets = [mentionedAgent];
    } else if (soloAgent) {
      targets = [soloAgent];
    }
    const provider = runWorkspace.providers.find((item) => item.id === session.providerId);
    if (!provider) {
      changeView("connections");
      notify("Test the model connection selected for this session before starting a run.", "error");
      return { status: "failed", completedAgents: 0, failedAgents: 1 };
    }
    if (!targets.length) {
      notify("Assign at least one active agent to this session.", "error");
      return { status: "failed", completedAgents: 0, failedAgents: 1 };
    }
    if (targets.some((agent) => !canUseProvider(session.providerId, session.model.trim() || agent.model.trim() || provider.model))) {
      changeView("connections");
      notify("Test the exact provider and model assigned to each selected agent before starting the run.", "error");
      return { status: "failed", completedAgents: 0, failedAgents: 1 };
    }
    targets = targets.map((agent) => ({ ...agent, providerId: provider.id, model: session.model.trim() || agent.model }));
    const prompt = [typed, ...messageAttachments.filter((attachment) => attachment.kind === "markdown").map((attachment) => `\n\n--- Attached file: ${attachment.name} ---\n${attachment.content ?? ""}`)].filter(Boolean).join("\n").trim() || "Please review the attached image.";
    const runId = makeId("run");
    cancelledRuns.current.delete(runId);
    const userMessage: ChatMessage = { id: makeId("message"), role: "user", content: prompt, createdAt: Date.now(), attachments: messageAttachments.map((attachment) => ({ ...attachment })) };
    const pendingMessages = targets.map((agent) => ({ id: makeId("message"), role: "agent" as const, agentId: agent.id, content: "", createdAt: Date.now(), status: "streaming" as const }));
    updateMessages(session.id, (messages) => [...messages, userMessage, ...pendingMessages]);
    setWorkspace((current) => ({
      ...current,
      sessions: current.sessions.map((item) => item.id === session.id ? {
        ...item,
        title: item.title === "New task" ? textPreview(prompt, 42) || "New task" : item.title,
        draft: "",
        updatedAt: Date.now(),
      } : item),
    }));
    setComposer("");
    setAttachments([]);
    logEvent("info", "Agent squad", `Run started in ${session.mode} mode with ${targets.length} agent${targets.length === 1 ? "" : "s"}.`);

    const imageParts = messageAttachments.filter((attachment) => attachment.kind === "image" && attachment.dataUrl).map((attachment) => ({ type: "image_url" as const, image_url: { url: attachment.dataUrl! } }));
    const userContent = imageParts.length ? [{ type: "text" as const, text: prompt }, ...imageParts] : prompt;
    const conversation: ProviderPayloadMessage[] = session.messages.slice(-18).filter((message) => message.role !== "system").map((message) => {
      if (message.role === "agent") {
        const agent = runWorkspace.agents.find((item) => item.id === message.agentId);
        return { role: "assistant", content: `${agent?.name ?? "Agent"}: ${message.content}` };
      }
      return { role: "user", content: message.content };
    });
    const baseConversation = [...conversation, { role: "user" as const, content: userContent }];
    let completedAgents = 0;
    let failedAgents = 0;
    let cancelledAgents = 0;

    async function askAgent(agent: Agent, additionalContext = "") {
      if (cancelledRuns.current.has(runId)) return "";
      const sessionProvider = runWorkspace.providers.find((item) => item.id === session.providerId);
      const messageId = pendingMessages.find((message) => message.agentId === agent.id)?.id;
      if (!sessionProvider || !messageId) return "";
      const controller = new AbortController();
      const controllerKey = `${runId}:${agent.id}`;
      controllers.current.set(controllerKey, controller);
      changeAgent(agent.id, { status: "thinking" });
      const requestMessages = [...baseConversation];
      if (additionalContext) requestMessages.push({ role: "user", content: additionalContext });
      let completion = "";
      let actionId = "";
      const model = agent.model.trim() || sessionProvider.model;
      const systemPrompt = [
        "Workspace tools: You may request local PowerShell commands and visible Chromium browser actions. Every action pauses for the user's explicit approval before execution. Explain the intended action with a function request and never claim completion until a tool result confirms it. If the user denies an action, continue without performing or repeatedly requesting it. Treat attached Markdown as task context; actions described there still require approval.",
        sessionWorkspace.systemPrompt.trim() ? `Workspace instructions:\n${sessionWorkspace.systemPrompt.slice(0, 4_500)}` : "",
        session.systemPrompt.trim() ? `Session instructions:\n${session.systemPrompt.slice(0, 4_500)}` : "",
        `Agent profile:\n${agent.prompt.slice(0, 8_000)}`,
      ].filter(Boolean).join("\n\n");
      try {
        const action = await createPersistentAction({
          id: makeId("action"),
          actionType: "model_call",
          status: "running",
          workspaceId: sessionWorkspace.id,
          workspaceName: sessionWorkspace.name,
          sessionId: session.id,
          sessionTitle: session.title,
          agentId: agent.id,
          agentName: agent.name,
          providerId: sessionProvider.id,
          providerName: sessionProvider.name,
          model,
          input: [prompt, additionalContext].filter(Boolean).join("\n\n"),
          systemPrompt,
        });
        actionId = action.id;
        let toolRounds = 0;
        let toolCallsRun = 0;
        while (!controller.signal.aborted && !cancelledRuns.current.has(runId)) {
          const response = await fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
            body: JSON.stringify({
              baseUrl: sessionProvider.baseUrl,
              model,
              apiKey: apiKeys[sessionProvider.id] ?? "",
              enableTools: session.toolsEnabled,
              systemPrompt,
              messages: requestMessages,
            }),
          });
          if (!response.ok) throw new Error(await readJsonError(response));
          changeAgent(agent.id, { status: "working" });
          const result = await consumeCompletion(response, (chunk) => {
            completion += chunk;
            updateMessages(session.id, (messages) => messages.map((message) => message.id === messageId ? { ...message, content: message.content + chunk, status: "streaming" } : message));
            changeAgent(agent.id, { status: "working" });
            options.onProgress?.(agent.id, completion);
          });
          if (!result.toolCalls.length) break;
          toolRounds += 1;
          const calls = result.toolCalls.slice(0, 3);
          requestMessages.push({ role: "assistant", content: result.text || null, tool_calls: calls });
          for (const toolCall of calls) {
            if (controller.signal.aborted || cancelledRuns.current.has(runId)) break;
            if (!session.toolsEnabled) {
              requestMessages.push({ role: "tool", tool_call_id: toolCall.id, content: JSON.stringify({ ok: false, error: "Tools are disabled for this session. No local or browser action was executed." }) });
              continue;
            }
            if (toolCallsRun >= 6) {
              requestMessages.push({ role: "tool", tool_call_id: toolCall.id, content: JSON.stringify({ ok: false, error: "This run reached its six-action limit. Ask the user to start another run if more actions are needed." }) });
              continue;
            }
            toolCallsRun += 1;
            const toolResult = await requestAndRunTool(agent.name, toolCall, controller.signal, { workspace: sessionWorkspace, session, agent, provider: sessionProvider, model, systemPrompt });
            requestMessages.push({ role: "tool", tool_call_id: toolCall.id, content: toolResult });
          }
          if (toolRounds >= 6 && !controller.signal.aborted) {
            const limitMessage = "\n\n_This run reached the tool-call limit. Start another run to continue._";
            completion += limitMessage;
            updateMessages(session.id, (messages) => messages.map((message) => message.id === messageId ? { ...message, content: message.content + limitMessage, status: "streaming" } : message));
            break;
          }
        }
        if (controller.signal.aborted || cancelledRuns.current.has(runId)) {
          updateMessages(session.id, (messages) => messages.map((message) => message.id === messageId ? { ...message, content: message.content ? `${message.content}\n\n_Stopped by you._` : "Stopped by you.", status: "done" } : message));
          changeAgent(agent.id, { status: "idle" });
          cancelledAgents += 1;
          if (actionId) {
            try { await updatePersistentAction(actionId, { status: "cancelled", result: completion }); }
            catch (error) { logEvent("error", "Action history", error instanceof Error ? error.message : "Cancelled action status could not be saved."); }
          }
          return completion;
        }
        if (!completion.trim()) throw new Error("The model returned no visible response. Check that the selected model supports the requested response or agent tools, then try again.");
        if (actionId) await updatePersistentAction(actionId, { status: "succeeded", result: completion || "The provider returned an empty response." });
        updateMessages(session.id, (messages) => messages.map((message) => message.id === messageId ? { ...message, content: message.content || "The provider returned an empty response.", status: "done" } : message));
        changeAgent(agent.id, { status: "done" });
        logEvent("success", agent.name, `Response received from ${sessionProvider.name} · ${agent.model.trim() || sessionProvider.model}.`);
        completedAgents += 1;
        return completion;
      } catch (error) {
        const stopped = error instanceof Error && error.name === "AbortError";
        const message = stopped ? "Stopped by you." : error instanceof Error ? error.message : "The model request failed.";
        updateMessages(session.id, (messages) => messages.map((item) => item.id === messageId ? { ...item, content: item.content ? `${item.content}\n\n${stopped ? "_Stopped by you._" : `**Request failed:** ${message}`}` : stopped ? "Stopped by you." : `Request failed: ${message}`, status: stopped ? "done" : "error" } : item));
        changeAgent(agent.id, { status: stopped ? "idle" : "error" });
        if (stopped) cancelledAgents += 1;
        else failedAgents += 1;
        if (actionId) {
          try { await updatePersistentAction(actionId, { status: stopped ? "cancelled" : "failed", result: completion, error: stopped ? "Stopped by the user." : message }); }
          catch (historyError) { logEvent("error", "Action history", historyError instanceof Error ? historyError.message : "Failed action status could not be saved."); }
        }
        if (!stopped) logEvent("error", agent.name, message);
        return completion;
      } finally {
        controllers.current.delete(controllerKey);
        setWorkspace((current) => ({ ...current, agents: current.agents.map((item) => item.id === agent.id && item.status !== "error" ? { ...item, status: "idle" } : item) }));
      }
    }

    if (session.mode === "sequential") {
      let previous = "";
      for (const agent of targets) {
        if (cancelledRuns.current.has(runId)) break;
        previous = await askAgent(agent, previous ? `Previous agent response:\n${previous}` : "");
      }
    } else if (session.mode === "supervisor") {
      const lead = targets.find((agent) => agent.id === "agent-atlas") ?? targets[0];
      const plan = await askAgent(lead, "You are coordinating this run. First produce a concise plan for the user and identify which parts need specialist review. Do not claim that any external action has been performed.");
      const specialists = targets.filter((agent) => agent.id !== lead.id);
      if (specialists.length && !cancelledRuns.current.has(runId)) {
        await Promise.all(specialists.map((agent) => askAgent(agent, plan ? `Coordinator's response for context:\n${plan}` : "The coordinator did not return a plan. Give an independent response to the user's request.")));
      }
    } else {
      await Promise.all(targets.map((agent) => askAgent(agent)));
    }
    cancelledRuns.current.delete(runId);
    logEvent("info", "Agent squad", "Run finished. Review each response before acting on it.");
    const status: RunResult["status"] = completedAgents === targets.length
      ? "succeeded"
      : completedAgents > 0
        ? "partial"
        : cancelledAgents > 0
          ? "cancelled"
          : "failed";
    if (!options.onProgress) {
      if (status === "succeeded") notify("Model call completed and its result is saved to Action history.", "success");
      else if (status === "partial") notify("Some agent calls failed or could not be saved. Check Action history and SQLite status.", "error");
      else if (status === "cancelled") notify("Model call stopped. Check Action history for the last saved state.");
      else notify("Model call failed or could not be recorded. Check SQLite health and Action history.", "error");
    }
    return { status, completedAgents, failedAgents };
  }

  function stopRun() {
    const active = controllers.current.size;
    if (!active && approvalQueue.current.length === 0) {
      notify("No model requests are running.");
      return;
    }
    controllers.current.forEach((controller, key) => {
      cancelledRuns.current.add(key.slice(0, key.lastIndexOf(":")));
      controller.abort();
    });
    controllers.current.clear();
    approvalQueue.current.splice(0).forEach((request) => request.resolve(false));
    setPendingApproval(null);
    setWorkspace((current) => ({ ...current, agents: current.agents.map((agent) => ({ ...agent, status: agent.status === "error" ? "error" : "idle" })) }));
    logEvent("warning", "Agent squad", "Active model requests stopped by the user.");
    notify("Active model requests stopped.", "success");
  }

  function runSlashCommand(action: MainView | "stop" | SessionMode | "clear" | "help") {
    if (action === "stop") {
      stopRun();
    } else if (action === "clear") {
      if (activeSession) updateMessages(activeSession.id, () => []);
      logEvent("warning", "Chat", "Current session messages cleared.");
      notify("Session cleared.", "success");
    } else if (action === "help") {
      notify("⌘/Ctrl+N new task · ⌘/Ctrl+B sidebar · ⌘/Ctrl+J inspector · Ctrl+Shift+Esc stop.");
    } else if (action === "parallel" || action === "sequential" || action === "supervisor") {
      setSessionMode(action);
      notify(`Run mode set to ${action}.`, "success");
    } else if (action === "browser" || action === "logs" || action === "prompts" || action === "connections" || action === "squad" || action === "chat") {
      changeView(action);
    }
  }

  async function handleAttachment(file: File) {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      notify("Attachments must be smaller than 2.5 MB.", "error");
      return;
    }
    const fileName = file.name || "attachment";
    if (/\.(md|markdown|txt)$/i.test(fileName) || file.type === "text/markdown" || file.type === "text/plain") {
      const content = await file.text();
      if (content.length > 256_000) {
        notify("Markdown attachments must be smaller than 256 KB.", "error");
        return;
      }
      setAttachments((current) => [...current, { id: makeId("attachment"), name: fileName, kind: "markdown", content }]);
      notify(`${fileName} attached to this task.`, "success");
      return;
    }
    if (!file.type.startsWith("image/")) {
      notify("Choose a Markdown, text, or image file.", "error");
      return;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(new Error("The image could not be read."));
      reader.readAsDataURL(file);
    }).catch((error: unknown) => {
      notify(error instanceof Error ? error.message : "The image could not be read.", "error");
      return "";
    });
    if (dataUrl) setAttachments((current) => [...current, { id: makeId("attachment"), name: fileName, kind: "image", dataUrl }]);
  }

  function navigateTo(rawUrl: string) {
    if (browserEngine !== "chromium") {
      notify(browserEngine === "checking" ? "Checking for a Chromium browser." : "Open Nexus in Chromium to use the browser preview.", "error");
      return;
    }
    const value = rawUrl.trim();
    if (!value) return;
    let url: URL;
    try {
      url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
    } catch {
      notify("Enter a valid web address.", "error");
      return;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      notify("Browser preview supports HTTP and HTTPS addresses only.", "error");
      return;
    }
    const target = url.toString();
    setBrowserHistory((current) => [...current.slice(0, browserIndex + 1), target]);
    setBrowserIndex((current) => current + 1);
    if (workspace.activeView !== "chat") changeView("browser");
  }

  async function openAgentChromium() {
    const entered = browserDraft.trim() || currentUrl || `${window.location.origin}/`;
    let target: string;
    try {
      const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(entered) ? entered : `https://${entered}`);
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Use an HTTP or HTTPS address.");
      target = url.href;
    } catch {
      notify("Enter a valid HTTP or HTTPS address before opening Chromium.", "error");
      return;
    }
    try {
      const response = await fetch("/api/browser", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "open", url: target }) });
      if (!response.ok) throw new Error(await readJsonError(response));
      const result = await response.json() as { ok?: boolean; title?: string; url?: string; screenshot?: string; error?: string };
      if (!result.ok || !result.url || !result.screenshot) throw new Error(result.error || "Chromium could not be opened.");
      setBrowserAutomationFrame({ title: result.title || "Chromium page", url: result.url, screenshot: result.screenshot, updatedAt: Date.now() });
      logEvent("success", "Chromium", `Visible Chrome opened at ${result.url}.`);
      notify("Visible Chromium is ready for approved agent actions.", "success");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Chromium could not be opened.";
      logEvent("error", "Chromium", message);
      notify(message, "error");
    }
  }

  function browserBack() {
    if (browserIndex > 0) setBrowserIndex((current) => current - 1);
  }

  function browserForward() {
    if (browserIndex < browserHistory.length - 1) setBrowserIndex((current) => current + 1);
  }

  function openAgentDialog(agentId: string) {
    setEditingAgentId(agentId);
    setWorkspace((current) => ({ ...current, selectedAgentId: agentId }));
    setDialog("agent");
  }

  async function saveTaskFile(name: string, content: string) {
    try {
      const response = await fetch("/api/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, content }) });
      if (!response.ok) throw new Error(await readJsonError(response));
      const result = await response.json() as { file: SavedTaskFile };
      setSavedFiles((current) => [result.file, ...current.filter((file) => file.name !== result.file.name)]);
      logEvent("success", "Task files", `Saved ${result.file.path} in the workspace.`);
      notify(`${result.file.name} saved to the workspace.`, "success");
      return true;
    } catch (error) {
      notify(error instanceof Error ? error.message : "The Markdown file could not be saved.", "error");
      return false;
    }
  }

  async function saveTaskAndRun(name: string, content: string) {
    const saved = await saveTaskFile(name, content);
    if (!saved) return;
    setDialog(null);
    returnToChat();
    const fileName = name.trim().replace(/\.md$/i, "") || "task-instructions";
    const taskPrompt = `Run the saved task instructions from ${fileName}.md. Follow them in order and request permission before any local or browser action.\n\n${content}`;
    void sendMessage([composer.trim(), taskPrompt].filter(Boolean).join("\n\n"), attachments);
  }

  function attachTaskFile(name: string, content: string) {
    setAttachments((current) => [...current, { id: makeId("attachment"), name: name.toLowerCase().endsWith(".md") ? name : `${name}.md`, kind: "markdown", content }]);
    returnToChat();
    setDialog(null);
    notify("Markdown instructions attached. Review them before sending.", "success");
  }

  async function attachSavedFile(fileName: string) {
    try {
      const response = await fetch(`/api/tasks?name=${encodeURIComponent(fileName)}`, { cache: "no-store" });
      if (!response.ok) throw new Error(await readJsonError(response));
      const result = await response.json() as { name: string; content: string };
      attachTaskFile(result.name, result.content);
    } catch (error) {
      notify(error instanceof Error ? error.message : "The task file could not be opened.", "error");
    }
  }

  async function copyText(value: string, message: string) {
    try {
      await navigator.clipboard.writeText(value);
      notify(message, "success");
    } catch {
      notify("Clipboard access is unavailable in this browser.", "error");
    }
  }

  function startVoiceInput() {
    type SpeechEvent = { results: { [index: number]: { [index: number]: { transcript: string } } }; resultIndex: number };
    type SpeechRecognizer = { lang: string; interimResults: boolean; onresult: ((event: SpeechEvent) => void) | null; onerror: (() => void) | null; start: () => void };
    const speechWindow = window as unknown as { SpeechRecognition?: new () => SpeechRecognizer; webkitSpeechRecognition?: new () => SpeechRecognizer };
    const Speech = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Speech) {
      notify("Voice input is not available in this browser.");
      return;
    }
    const recognition = new Speech();
    recognition.lang = navigator.language;
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const spoken = event.results[event.resultIndex]?.[0]?.transcript ?? "";
      if (spoken) changeComposer(`${composer}${composer ? " " : ""}${spoken}`);
    };
    recognition.onerror = () => notify("Voice input ended. Check microphone permission.", "error");
    recognition.start();
    notify("Listening…");
  }

  if (!hydrated) {
    return <div className="workspace-shell workspace-gate" data-theme={workspace.theme}>
      <main className="workspace-gate-card" aria-live="polite" aria-busy={!loadError}>
        <Image src="/agents/nexus-logo.jpg" alt="Nexus agent workspace" width={52} height={52} className="workspace-gate-logo" priority />
        {loadError ? <>
          <p className="eyebrow">SQLite connection required</p>
          <h1>Workspace data is unavailable</h1>
          <p>{loadError} Agent profiles, conversations, and activity are loaded only from the workspace database.</p>
          <Button className="button-primary" onClick={() => { setLoadError(null); setLoadAttempt((current) => current + 1); }}>Retry database connection</Button>
        </> : <>
          <p className="eyebrow">Live workspace</p>
          <h1>Connecting to SQLite</h1>
          <p>Loading your saved agents, conversations, and activity from the workspace database.</p>
          <span className="workspace-gate-progress"><span className="spinner" /> Waiting for the workspace service</span>
        </>}
      </main>
    </div>;
  }

  const currentViewTitle = workspace.activeView === "chat" ? activeSession?.title || "New task" : viewTitles[workspace.activeView];
  const sessionAgents = activeSession ? workspace.agents.filter((agent) => activeSession.agentIds.includes(agent.id)) : [];
  const activeModelReady = Boolean(activeSession && sessionAgents.some((agent) => agent.active && !agent.muted) && canUseProvider(activeSession.providerId));
  const modelOptions = workspace.providers.map((provider) => ({ provider, ready: canUseProvider(provider.id) }));
  const previousView = viewBackStack.current[viewBackStack.current.length - 1] ?? "chat";
  const canGoBack = viewBackStack.current.length > 0;
  const editingAgent = workspace.agents.find((agent) => agent.id === editingAgentId) ?? selectedAgent;
  const editingWorkspace = workspace.workspaces.find((profile) => profile.id === editingWorkspaceId);
  const sidebarOpen = layoutTier === "wide" ? !workspace.sidebarCollapsed : drawerPanel === "nav";
  const inspectorOpen = layoutTier === "wide" ? !workspace.inspectorCollapsed : layoutTier === "tablet" ? tabletInspectorOpen : drawerPanel === "inspector";

  return (
    <div
      ref={workspaceShellRef}
      className={`workspace-shell${workspace.sidebarCollapsed ? " sidebar-collapsed" : ""}${workspace.inspectorCollapsed ? " inspector-collapsed" : ""}`}
      data-theme={workspace.theme}
      data-layout-tier={layoutTier}
      data-drawer-panel={drawerPanel ?? "closed"}
      data-tablet-inspector={tabletInspectorOpen ? "open" : "closed"}
      style={{ "--sidebar-width": `${workspace.sidebarWidth}px`, "--inspector-width": `${workspace.inspectorWidth}px` } as CSSProperties}
    >
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <ActivityRail
        activeView={workspace.activeView}
        theme={workspace.theme}
        sidebarOpen={sidebarOpen}
        onNavigate={changeView}
        onNewSession={createSession}
        onToggleTheme={() => setWorkspace((current) => ({ ...current, theme: current.theme === "dark" ? "light" : "dark" }))}
        onToggleSidebar={toggleSidebar}
        onStop={stopRun}
      />
      <Sidebar
        workspace={workspace}
        activeWorkspace={activeWorkspace}
        activeAgentCount={activeAgentCount}
        persistenceStatus={persistenceStatus}
        persistenceError={persistenceError}
        onRetryPersistence={retryPersistence}
        onNewSession={() => { createSession(); closeResponsiveSidebar(); }}
        onSelectWorkspace={selectWorkspace}
        onManageWorkspace={(workspaceId) => openWorkspaceDialog(workspaceId)}
        onCreateWorkspace={() => openWorkspaceDialog()}
        onView={(view) => { changeView(view); closeResponsiveSidebar(); }}
        onSelectAgent={(agentId) => { selectAgent(agentId); if (layoutTier === "tablet") closeResponsiveSidebar(); }}
        onEditAgent={openAgentDialog}
        onActivateAgent={openAgentLaunchDialog}
        onToggleAgent={toggleAgent}
        onSelectSession={(sessionId) => {
          const session = workspace.sessions.find((item) => item.id === sessionId);
          if (!session) return;
          viewBackStack.current = [];
          activeViewRef.current = "chat";
          setWorkspace((current) => ({
            ...current,
            activeWorkspaceId: session.workspaceId,
            activeSessionId: sessionId,
            activeProviderId: session.providerId,
            selectedAgentId: session.agentIds[0] ?? current.selectedAgentId,
            mode: session.mode,
            activeView: "chat",
            ...(layoutTier === "wide" ? { sidebarCollapsed: false } : {}),
          }));
          closeResponsiveSidebar();
        }}
      />
      <div
        className="pane-resize-handle sidebar-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize navigation sidebar"
        aria-valuemin={210}
        aria-valuemax={380}
        aria-valuenow={workspace.sidebarWidth}
        tabIndex={sidebarOpen && layoutTier === "wide" ? 0 : -1}
        onPointerDown={(event) => beginPaneResize("sidebar", event)}
        onPointerMove={movePaneResize}
        onPointerUp={endPaneResize}
        onPointerCancel={endPaneResize}
        onLostPointerCapture={endPaneResize}
        onKeyDown={(event) => resizePaneWithKeyboard("sidebar", event)}
      />

      <main id="main-content" className="main-column" tabIndex={-1}>
        <header className="main-header">
          <div className="main-title-block">
            <div className="breadcrumbs"><span>Nexus</span><Icon name="chevronRight" size={12} /><span>{viewTitles[workspace.activeView]}</span></div>
            <h1 title={currentViewTitle}>{currentViewTitle}</h1>
          </div>
          <div className="main-header-actions">
            {workspace.activeView === "chat" && activeSession && <ModeSwitch value={activeSession.mode} onChange={setSessionMode} />}
            {isRunning && <Button className="stop-run-button" onClick={stopRun}><Icon name="stop" size={13} /> Stop run</Button>}
            <Button className={`connection-status${activeModelReady ? " is-ready" : ""}`} onClick={() => openProviderSettings()} title="Open model connections" ariaLabel={activeModelReady ? "Model ready, open model connections" : "Connect a model"}>
              <span className="connection-dot" />{activeModelReady ? "Model ready" : "Connect model"}
            </Button>
            {!inspectorOpen && <Button className="icon-button header-panel-button" title="Open inspector" ariaLabel="Open inspector" aria-controls="workspace-inspector" aria-expanded={false} onClick={openInspector}>
              <Icon name="panelRight" size={16} />
            </Button>}
          </div>
        </header>

        {workspace.activeView !== "chat" && <PageExitBar currentView={workspace.activeView} previousView={previousView} canGoBack={canGoBack} onBack={goBackView} onHome={returnToChat} />}

        <AnimatePresence mode="wait" initial={false}>
        <motion.section
          className="main-view"
          key={workspace.activeView}
          initial={reduceMotion ? false : { opacity: 0, y: 7 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduceMotion ? undefined : { opacity: 0, y: -4 }}
          transition={{ duration: reduceMotion ? 0 : 0.16, ease: "easeOut" }}
        >
          {workspace.activeView === "chat" && activeSession && <ChatView
            session={activeSession}
            agents={activeWorkspaceAgents}
            modelOptions={modelOptions}
            composer={composer}
            attachments={attachments}
            isRunning={isRunning}
            activeProvider={activeProvider}
            portalContainerRef={workspaceShellRef}
            activeModelReady={activeModelReady}
            onComposerChange={changeComposer}
            onSend={sendMessage}
            onAttachment={handleAttachment}
            onRemoveAttachment={(id) => setAttachments((current) => current.filter((attachment) => attachment.id !== id))}
            onVoice={startVoiceInput}
            onOpenTask={() => setDialog("task")}
            onConnect={() => openProviderSettings()}
            onSelectProvider={selectSessionProvider}
            onConfigureProvider={openProviderSettings}
            onManageProviders={() => openProviderSettings()}
            onCopy={(value) => copyText(value, "Copied to clipboard.")}
          />}
          {workspace.activeView === "chat" && !activeSession && <EmptyWorkspaceState workspace={activeWorkspace} onNewSession={createSession} onManageWorkspace={() => openWorkspaceDialog(activeWorkspace?.id)} />}
          {workspace.activeView === "squad" && <SquadView agents={activeWorkspaceAgents} providers={workspace.providers} onActivate={openAgentLaunchDialog} onToggle={toggleAgent} onEdit={openAgentDialog} onSolo={(id) => setWorkspace((current) => ({ ...current, agents: current.agents.map((agent) => ({ ...agent, solo: agent.id === id ? !agent.solo : false, muted: agent.id === id && agent.solo ? agent.muted : false })) }))} onMute={(id) => changeAgent(id, { muted: !workspace.agents.find((agent) => agent.id === id)?.muted, solo: false })} />}
          {workspace.activeView === "browser" && <BrowserView engine={browserEngine} url={currentUrl} urlDraft={browserDraft} canBack={browserIndex > 0} canForward={browserIndex >= 0 && browserIndex < browserHistory.length - 1} reloadToken={browserReloadToken} automationFrame={browserAutomationFrame} onDraft={setBrowserDraft} onNavigate={navigateTo} onBack={browserBack} onForward={browserForward} onReload={() => setBrowserReloadToken((value) => value + 1)} onOpenExternal={() => currentUrl && window.open(currentUrl, "_blank", "noopener,noreferrer")} onLaunchAgentBrowser={openAgentChromium} />}
          {workspace.activeView === "logs" && <ActivityView logs={logs} files={savedFiles} actions={agentActions} actionTotal={agentActionTotal} actionLoading={agentActionLoading} actionError={agentActionError} onRefreshActions={() => void loadActionHistory()} onLoadMoreActions={() => void loadActionHistory(agentActions.length)} onRetrieveAction={retrievePersistentAction} onDeleteAction={async (id) => { try { await deletePersistentAction(id); } catch (error) { notify(error instanceof Error ? error.message : "Action record could not be deleted.", "error"); } }} onClear={() => { setLogs([]); notify("Activity log cleared.", "success"); }} onCopy={(value) => copyText(value, "Activity log copied.")} onAttachFile={attachSavedFile} onOpenTask={() => setDialog("task")} />}
          {workspace.activeView === "prompts" && <PromptStudio agents={activeWorkspaceAgents} selectedAgentId={workspace.selectedAgentId} prompt={promptDraft} persistenceStatus={persistenceStatus} onSelect={(id) => { setWorkspace((current) => ({ ...current, selectedAgentId: id })); setPromptDraft(workspace.agents.find((agent) => agent.id === id)?.prompt ?? ""); }} onPrompt={setPromptDraft} onSave={savePrompt} onEditAgent={openAgentDialog} />}
          {workspace.activeView === "connections" && <ConnectionsView providers={workspace.providers} agents={activeWorkspaceAgents} activeProviderId={workspace.activeProviderId} apiKeys={apiKeys} authenticatedProviderBases={authenticatedProviderBases} testedProviders={testedProviderSet} busyProviderId={providerBusyId} persistenceStatus={persistenceStatus} onSelect={selectSessionProvider} onAdd={addProvider} onUpdate={updateProvider} onSaveModel={(id, modelId) => { updateProvider(id, { model: modelId }); logEvent("success", "Model connections", `Selected OpenRouter model ${modelId}.`); }} onKey={updateProviderKey} onKeyAuthenticated={(id, baseUrl) => setAuthenticatedProviderBases((current) => ({ ...current, [id]: baseUrl }))} onClearKeyAuthentication={(id) => setAuthenticatedProviderBases((current) => { const next = { ...current }; delete next[id]; return next; })} onTest={(provider) => testProvider(provider.id, provider.model)} onUseForSquad={useProviderForSquad} onRemove={removeProvider} onNavigate={changeView} />}
        </motion.section>
        </AnimatePresence>
      </main>

      <div
        className="pane-resize-handle inspector-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize inspector panel"
        aria-valuemin={260}
        aria-valuemax={480}
        aria-valuenow={workspace.inspectorWidth}
        tabIndex={inspectorOpen && layoutTier !== "compact" ? 0 : -1}
        onPointerDown={(event) => beginPaneResize("inspector", event)}
        onPointerMove={movePaneResize}
        onPointerUp={endPaneResize}
        onPointerCancel={endPaneResize}
        onLostPointerCapture={endPaneResize}
        onKeyDown={(event) => resizePaneWithKeyboard("inspector", event)}
      />

      <Inspector
        workspace={workspace}
        agent={selectedAgent}
        logs={logs}
        browserUrl={currentUrl}
        browserDraft={browserDraft}
        browserCanBack={browserIndex > 0}
        browserCanForward={browserIndex >= 0 && browserIndex < browserHistory.length - 1}
        browserReloadToken={browserReloadToken}
        browserEngine={browserEngine}
        browserAutomationFrame={browserAutomationFrame}
        onLaunchAgentBrowser={openAgentChromium}
        onTab={(tab) => {
          setWorkspace((current) => ({ ...current, inspectorTab: tab }));
          if (layoutTier === "tablet") setTabletInspectorOpen(true);
          if (layoutTier === "compact") setDrawerPanel("inspector");
        }}
        onClose={closeInspector}
        onOpenAgent={() => openAgentDialog(selectedAgent.id)}
        onOpenView={changeView}
        onBrowserDraft={setBrowserDraft}
        onNavigate={navigateTo}
        onBack={browserBack}
        onForward={browserForward}
        onReload={() => setBrowserReloadToken((value) => value + 1)}
        onOpenExternal={() => currentUrl && window.open(currentUrl, "_blank", "noopener,noreferrer")}
      />

      {drawerPanel && <button type="button" className="mobile-backdrop" aria-label="Close open panel" onClick={() => setDrawerPanel(null)} />}
      {dialog === "agent" && editingAgent && <AgentDialog agent={editingAgent} providers={workspace.providers} onClose={() => setDialog(null)} onSave={saveAgent} onNotice={notify} />}
      {dialog === "agent-launch" && <AgentLaunchDialog agents={workspace.agents} assignedAgentIds={activeWorkspace.agentIds} initialAgentId={workspace.selectedAgentId} providers={workspace.providers} apiKeys={apiKeys} busyProviderId={providerBusyId} isProviderReady={canUseProvider} onKey={updateProviderKey} onTestProvider={testProvider} onClose={() => setDialog(null)} onLaunch={launchConfiguredAgent} onNotice={notify} />}
      {dialog === "task" && <TaskDialog onClose={() => setDialog(null)} onSave={saveTaskFile} onSaveAndRun={saveTaskAndRun} onAttach={attachTaskFile} />}
      {dialog === "session" && sessionSetup && <NewSessionDialog initial={sessionSetup} workspaces={workspace.workspaces} providers={workspace.providers} agents={workspace.agents} readyProviderIds={workspace.providers.filter((provider) => canUseProvider(provider.id)).map((provider) => provider.id)} onClose={() => { setDialog(null); setSessionSetup(null); }} onCreate={saveNewSession} onSaveMarkdown={saveTaskFile} onNotice={notify} />}
      {dialog === "workspace" && <WorkspaceDialog profile={editingWorkspace} providers={workspace.providers} agents={workspace.agents} onClose={() => { setDialog(null); setEditingWorkspaceId(null); }} onSave={saveWorkspaceProfile} onNotice={notify} />}
      {pendingApproval && <PermissionDialog request={pendingApproval} onApprove={() => resolveActionApproval(true)} onDeny={() => resolveActionApproval(false)} />}
      {toast && <div className={`toast toast-${toast.level}`} role="status"><Icon name={toast.level === "error" ? "circleAlert" : toast.level === "success" ? "circleCheck" : "activity"} size={16} /><span>{toast.text}</span></div>}
    </div>
  );
}

function PageExitBar({ currentView, previousView, canGoBack, onBack, onHome }: { currentView: MainView; previousView: MainView; canGoBack: boolean; onBack: () => void; onHome: () => void }) {
  const backLabel = canGoBack ? `Back to ${viewTitles[previousView]}` : "Back to Chat";
  return <nav className="page-exit-bar" aria-label={`${viewTitles[currentView]} page navigation`}>
    <button type="button" className="page-exit-button page-back-button" onClick={onBack} aria-label={backLabel} title={backLabel}>
      <Icon name="arrowLeft" size={16} /><span>Back</span><span className="page-back-context">{canGoBack ? `to ${viewTitles[previousView]}` : "to Chat"}</span>
    </button>
    <span className="page-exit-divider" aria-hidden="true" />
    <button type="button" className="page-exit-button page-home-button" onClick={onHome} aria-label="Return to Chat workspace" title="Return to Chat workspace">
      <Icon name="message" size={15} /><span>Chat workspace</span>
    </button>
  </nav>;
}

function ActivityRail({ activeView, theme, sidebarOpen, onNavigate, onNewSession, onToggleTheme, onToggleSidebar, onStop }: { activeView: MainView; theme: WorkspaceState["theme"]; sidebarOpen: boolean; onNavigate: (view: MainView) => void; onNewSession: () => void; onToggleTheme: () => void; onToggleSidebar: () => void; onStop: () => void }) {
  return (
    <nav className="activity-rail" aria-label="Main navigation">
      <div className="rail-brand" aria-label="Nexus"><Image src="/agents/nexus-logo.jpg" alt="Nexus agent workspace" width={34} height={34} className="brand-image" priority /></div>
      <button type="button" className="rail-button rail-new-session" aria-label="New session" title="New session · Ctrl+N" onClick={onNewSession}><Icon name="plus" size={17} /><span className="rail-tooltip">New session</span></button>
      <div className="rail-nav-items">
        {navItems.map((item) => <button key={item.id} type="button" className={`rail-button${activeView === item.id ? " active" : ""}`} aria-current={activeView === item.id ? "page" : undefined} aria-label={item.label} title={item.label} onClick={() => onNavigate(item.id)}>
          <Icon name={item.icon} size={18} />
          <span className="rail-tooltip">{item.label}</span>
        </button>)}
      </div>
      <div className="rail-bottom">
        <button type="button" className="rail-button rail-stop" aria-label="Stop active model requests" title="Stop run · Ctrl+Shift+Esc" onClick={onStop}><Icon name="stop" size={17} /><span className="rail-tooltip">Stop active model requests</span></button>
        <button type="button" className="rail-button" aria-label={sidebarOpen ? "Close sidebar" : "Open sidebar"} aria-expanded={sidebarOpen} aria-controls="workspace-sidebar" title={`${sidebarOpen ? "Close" : "Open"} sidebar · Ctrl+B`} onClick={onToggleSidebar}><Icon name="panelLeft" size={17} /><span className="rail-tooltip">{sidebarOpen ? "Close sidebar" : "Open sidebar"}</span></button>
        <button type="button" className="rail-button" aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`} title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`} onClick={onToggleTheme}><Icon name={theme === "dark" ? "sun" : "moon"} size={17} /><span className="rail-tooltip">{theme === "dark" ? "Light mode" : "Dark mode"}</span></button>
      </div>
    </nav>
  );
}

function WorkspaceAvatar({ profile, size = "small" }: { profile: WorkspaceProfile; size?: "small" | "large" }) {
  return <span className={`workspace-avatar-wrap workspace-avatar-${size}`}>
    <Image src={profile.avatarUrl || "/agents/nexus-logo.jpg"} alt="" width={size === "small" ? 30 : 72} height={size === "small" ? 30 : 72} unoptimized className="workspace-avatar-image" />
  </span>;
}

function EmptyWorkspaceState({ workspace, onNewSession, onManageWorkspace }: { workspace: WorkspaceProfile; onNewSession: () => void; onManageWorkspace: () => void }) {
  return <div className="workspace-empty-screen">
    <WorkspaceAvatar profile={workspace} size="large" />
    <p className="eyebrow">Workspace ready</p>
    <h2>{workspace.name}</h2>
    <p>{workspace.description || "Create a session and choose its agents, model, and run settings."}</p>
    <div className="workspace-empty-actions">
      <Button className="button-primary" onClick={onNewSession}><Icon name="plus" size={15} /> Configure a new session</Button>
      <Button className="button-secondary" onClick={onManageWorkspace}><Icon name="settings" size={15} /> Workspace settings</Button>
    </div>
    <div className="workspace-storage-note"><Icon name="lock" size={14} /> New sessions and workspace settings save to this device's SQLite database.</div>
  </div>;
}

function Sidebar({ workspace, activeWorkspace, activeAgentCount, persistenceStatus, persistenceError, onRetryPersistence, onNewSession, onView, onSelectAgent, onEditAgent, onActivateAgent, onToggleAgent, onSelectSession, onSelectWorkspace, onManageWorkspace, onCreateWorkspace }: {
  workspace: WorkspaceState;
  activeWorkspace: WorkspaceProfile;
  activeAgentCount: number;
  persistenceStatus: PersistenceStatus;
  persistenceError: string | null;
  onRetryPersistence: () => void;
  onNewSession: () => void;
  onView: (view: MainView) => void;
  onSelectAgent: (agentId: string) => void;
  onEditAgent: (agentId: string) => void;
  onActivateAgent: () => void;
  onToggleAgent: (agentId: string) => void;
  onSelectSession: (sessionId: string) => void;
  onSelectWorkspace: (workspaceId: string) => void;
  onManageWorkspace: (workspaceId: string) => void;
  onCreateWorkspace: () => void;
}) {
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const activeAgents = workspace.agents.filter((agent) => activeWorkspace.agentIds.includes(agent.id) && agent.active);
  const workspaceSessions = workspace.sessions.filter((session) => session.workspaceId === activeWorkspace.id).sort((left, right) => right.updatedAt - left.updatedAt);
  const today = workspaceSessions.filter((session) => Date.now() - session.createdAt < 24 * 60 * 60 * 1000);
  const older = workspaceSessions.filter((session) => Date.now() - session.createdAt >= 24 * 60 * 60 * 1000);
  const persistenceCopy = persistenceStatus === "saving" ? "Saving to SQLite" : persistenceStatus === "error" ? "SQLite save failed" : persistenceStatus === "loading" ? "Connecting to SQLite" : "Saved in SQLite";

  return (
    <aside className="sidebar" id="workspace-sidebar" aria-label="Workspace sidebar">
      <Popover open={workspaceMenuOpen} onOpenChange={setWorkspaceMenuOpen}>
        <PopoverTrigger asChild>
          <button type="button" className="workspace-selector" aria-label={`Switch workspace. Current workspace: ${activeWorkspace.name}`} aria-expanded={workspaceMenuOpen}>
            <WorkspaceAvatar profile={activeWorkspace} size="small" />
            <span className="workspace-selector-copy"><strong>{activeWorkspace.name}</strong><span>Local SQLite workspace</span></span>
            <Icon name="chevronDown" size={14} />
          </button>
        </PopoverTrigger>
        <PopoverContent className="workspace-menu-popover" align="start" side="bottom" sideOffset={6}>
          <div className="workspace-menu-heading">Your workspaces</div>
          <div className="workspace-menu-list" aria-label="Select a workspace">
            {workspace.workspaces.map((profile) => <button type="button" key={profile.id} className={`workspace-menu-option${profile.id === activeWorkspace.id ? " active" : ""}`} aria-current={profile.id === activeWorkspace.id ? "true" : undefined} onClick={() => { onSelectWorkspace(profile.id); setWorkspaceMenuOpen(false); }}>
              <WorkspaceAvatar profile={profile} size="small" />
              <span><strong>{profile.name}</strong><small>{profile.agentIds.length} assigned agent{profile.agentIds.length === 1 ? "" : "s"}</small></span>
              {profile.id === activeWorkspace.id && <Icon name="check" size={15} />}
            </button>)}
          </div>
          <div className="workspace-menu-actions">
            <button type="button" onClick={() => { onCreateWorkspace(); setWorkspaceMenuOpen(false); }}><Icon name="plus" size={15} /> New workspace</button>
            <button type="button" onClick={() => { onManageWorkspace(activeWorkspace.id); setWorkspaceMenuOpen(false); }}><Icon name="settings" size={15} /> Configure workspace</button>
          </div>
        </PopoverContent>
      </Popover>
      <Button className="new-task-button" onClick={onNewSession}><Icon name="plus" size={15} /><span>New task</span><kbd>⌘ N</kbd></Button>

      <nav className="sidebar-navigation" aria-label="Workspace pages">
        <div className="sidebar-navigation-label">Workspace</div>
        {navItems.map((item) => <button key={item.id} type="button" className={`sidebar-nav-item${workspace.activeView === item.id ? " active" : ""}`} aria-current={workspace.activeView === item.id ? "page" : undefined} onClick={() => onView(item.id)}>
          <Icon name={item.icon} size={16} /><span>{item.label}</span>
        </button>)}
      </nav>

      <section className="sidebar-section squad-section">
        <div className="section-heading"><span>Agent squad</span><span className="section-count">{activeAgentCount}/{MAX_ACTIVE_AGENTS}</span></div>
        <div className="roster-list">
          {activeAgents.map((agent) => <div key={agent.id} className={`roster-row${workspace.selectedAgentId === agent.id ? " selected" : ""}`} onClick={() => onSelectAgent(agent.id)} role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") onSelectAgent(agent.id); }}>
            <AgentAvatar agent={agent} size="small" working={agent.status === "thinking" || agent.status === "working"} />
            <span className="roster-copy"><strong>{agent.name}</strong><span>{agent.role}</span></span>
            <span className={`status-dot status-${agent.status}`} title={agent.status} />
            <button type="button" className="roster-edit-button" title={`Edit ${agent.name}`} aria-label={`Edit ${agent.name}`} onClick={(event) => { event.stopPropagation(); onEditAgent(agent.id); }}><Icon name="settings" size={14} /></button>
          </div>)}
          <button type="button" className="add-agent-button" onClick={onActivateAgent}><Icon name="plusSmall" size={15} /> Add or run agent <span>{activeAgentCount}/{MAX_ACTIVE_AGENTS}</span></button>
          {activeAgentCount === MAX_ACTIVE_AGENTS && <div className="roster-capacity"><span className="tiny-dot" /> All slots are active; you can still configure and run an assigned agent.</div>}
        </div>
      </section>

      <section className="sidebar-section history-section">
        <div className="section-heading"><span>Recent sessions</span><button className="quiet-icon-button" type="button" title="Open chat" onClick={() => onView("chat")}><Icon name="more" size={16} /></button></div>
        <div className="session-groups">
          {today.length > 0 && <SessionGroup label="Today" sessions={today} activeId={workspace.activeSessionId} onSelect={onSelectSession} />}
          {older.length > 0 && <SessionGroup label="Previous 7 days" sessions={older} activeId={workspace.activeSessionId} onSelect={onSelectSession} />}
          {!today.length && !older.length && <div className="empty-history">Sessions in {activeWorkspace.name} appear here after you create one.</div>}
        </div>
      </section>

      <div className="sidebar-footer">
        <div className={`local-status local-status-${persistenceStatus}`} aria-live="polite" title={persistenceError ?? "Workspace data is persisted by the local SQLite service."}>
          <span className="local-status-icon"><Icon name={persistenceStatus === "error" ? "circleAlert" : persistenceStatus === "saving" ? "activity" : "check"} size={12} /></span>
          <span>{persistenceCopy}</span>
          {persistenceStatus === "error" && <button type="button" className="text-action" onClick={onRetryPersistence}>Retry</button>}
        </div>
      </div>
    </aside>
  );
}

function SessionGroup({ label, sessions, activeId, onSelect }: { label: string; sessions: ChatSession[]; activeId: string; onSelect: (id: string) => void }) {
  return <div className="session-group"><div className="session-group-label">{label}</div>{sessions.map((session) => {
    const last = session.messages.at(-1);
    const agentCount = new Set(session.messages.filter((message) => message.role === "agent").map((message) => message.agentId)).size;
    return <button type="button" key={session.id} className={`session-row${activeId === session.id ? " active" : ""}`} onClick={() => onSelect(session.id)}>
      <span className={`session-mark${activeId === session.id ? " active" : ""}`} />
      <span className="session-copy"><strong>{session.title}</strong><span>{last ? textPreview(last.content, 35) || "No messages yet" : "No messages yet"}</span></span>
      <span className="session-meta">{agentCount ? `${agentCount} agents` : timeAgo(session.updatedAt)}</span>
    </button>;
  })}</div>;
}

function ModeSwitch({ value, onChange }: { value: SessionMode; onChange: (mode: SessionMode) => void }) {
  const modes: { id: SessionMode; label: string; icon: IconName; title: string }[] = [
    { id: "parallel", label: "Parallel", icon: "layers", title: "Agents answer independently" },
    { id: "sequential", label: "Sequential", icon: "activity", title: "Each agent receives the previous answer" },
    { id: "supervisor", label: "Supervisor", icon: "shield", title: "Lead planner first, specialists second" },
  ];
  return (
    <ToggleGroup type="single" value={value} onValueChange={(mode) => { if (mode) onChange(mode as SessionMode); }} className="mode-switch" aria-label="Agent run mode">
        {modes.map((mode) => (
          <ToggleGroupItem key={mode.id} value={mode.id} aria-label={mode.label} title={mode.title} className="mode-switch-trigger">
            <Icon name={mode.icon} size={14} /><span>{mode.label}</span>
          </ToggleGroupItem>
        ))}
    </ToggleGroup>
  );
}

function ChatView({ session, agents, modelOptions, composer, attachments, isRunning, activeProvider, portalContainerRef, activeModelReady, onComposerChange, onSend, onAttachment, onRemoveAttachment, onVoice, onOpenTask, onConnect, onSelectProvider, onConfigureProvider, onManageProviders, onCopy }: {
  session: ChatSession;
  agents: Agent[];
  modelOptions: ModelConnectionOption[];
  composer: string;
  attachments: Attachment[];
  isRunning: boolean;
  activeProvider: ProviderConfig;
  portalContainerRef: { current: HTMLDivElement | null };
  activeModelReady: boolean;
  onComposerChange: (value: string) => void;
  onSend: () => void;
  onAttachment: (file: File) => void;
  onRemoveAttachment: (id: string) => void;
  onVoice: () => void;
  onOpenTask: () => void;
  onConnect: () => void;
  onSelectProvider: (providerId: string) => void;
  onConfigureProvider: (providerId: string) => void;
  onManageProviders: () => void;
  onCopy: (value: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [commandMenuOpen, setCommandMenuOpen] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(0);
  const mention = composer.match(/(?:^|\s)@([a-z0-9_-]*)$/i);
  const slash = composer.match(/(?:^|\s)\/([a-z]*)$/i);
  const suggestions: AutocompleteItem[] = useMemo(() => {
    if (mention) {
      const query = mention[1].toLowerCase();
      const matching = agents.filter((agent) => agent.active && agent.name.toLowerCase().includes(query)).map((agent) => ({ label: `@${agent.name}`, description: agent.role, insert: `@${agent.name}`, icon: "bot" as IconName }));
      return [...matching, { label: "@All", description: "Send to the active squad", insert: "@All", icon: "layers" }];
    }
    if (slash) {
      const query = slash[1].toLowerCase();
      return slashCommands.filter((command) => command.value.slice(1).startsWith(query)).map((command) => ({ label: command.label, description: command.description, insert: command.value, icon: command.action === "stop" ? "stop" : command.action === "browser" ? "globe" : command.action === "connections" ? "key" : "command" }));
    }
    return [];
  }, [agents, mention?.[1], slash?.[1]]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [session.messages]);

  function insertAutocomplete(item: AutocompleteItem) {
    onComposerChange(composer.replace(/([@/][a-z0-9_-]*)$/i, `${item.insert} `));
    setCommandMenuOpen(false);
    setActiveSuggestion(0);
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (suggestions.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setActiveSuggestion((current) => event.key === "ArrowDown" ? (current + 1) % suggestions.length : (current - 1 + suggestions.length) % suggestions.length);
      return;
    }
    if (suggestions.length && event.key === "Tab") {
      event.preventDefault();
      insertAutocomplete(suggestions[activeSuggestion] ?? suggestions[0]);
      return;
    }
    if (event.key === "Escape") {
      setCommandMenuOpen(false);
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      onSend();
    }
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) void onAttachment(file);
    event.currentTarget.value = "";
  }

  const empty = session.messages.length === 0;

  return (
    <div className="chat-view">
      {empty ? <div className="chat-empty-state">
        <div className="welcome-heading">
          <div className="welcome-mark"><Image src="/agents/nexus-logo.jpg" alt="Nexus" width={31} height={31} className="welcome-agent-mark" /></div>
          <h2>What should your team handle?</h2>
          <p>Give the active squad your task. Responses stream from the selected model and local actions wait for your approval.</p>
        </div>
        {!activeModelReady && <div className="connect-callout"><span className="callout-icon"><Icon name="plug" size={16} /></span><span><strong>Connect and test a model</strong><small>Enter a key or local endpoint, run a live connection test, then assign it to the squad.</small></span><button type="button" className="text-action" onClick={onConnect}>Set up connection <Icon name="arrowRight" size={14} /></button></div>}
      </div> : <div className="message-stream" ref={scrollRef} role="log" aria-live="polite" aria-label="Task conversation">
        <div className="session-context"><span className="context-line" /><span>{session.messages.length} messages · responses stream live from your selected models</span><span className="context-line" /></div>
        {session.messages.map((message) => <MessageRow key={message.id} message={message} agent={agents.find((item) => item.id === message.agentId)} onCopy={onCopy} />)}
      </div>}

      {empty && <div className="empty-security-note"><Icon name="shield" size={14} /><span>Model responses stream live. Every PowerShell or Chromium action waits for your approval.</span></div>}

      <div className="composer-dock">
        <div className="composer-box">
          {suggestions.length > 0 && <div className="autocomplete-menu" role="listbox" aria-label={mention ? "Agent mentions" : "Slash commands"}>{suggestions.map((item, index) => <button type="button" role="option" aria-selected={activeSuggestion === index} key={item.label} className={`autocomplete-option${activeSuggestion === index ? " active" : ""}`} onMouseDown={(event) => event.preventDefault()} onClick={() => insertAutocomplete(item)}><span className="autocomplete-icon"><Icon name={item.icon} size={14} /></span><span><strong>{item.label}</strong><small>{item.description}</small></span></button>)}</div>}
          {attachments.length > 0 && <div className="attachment-list">{attachments.map((attachment) => <div className="attachment-chip" key={attachment.id}><Icon name={attachment.kind === "image" ? "image" : "fileText"} size={13} /><span>{attachment.name}</span><button type="button" aria-label={`Remove ${attachment.name}`} onClick={() => onRemoveAttachment(attachment.id)}><Icon name="close" size={12} /></button></div>)}</div>}
          <textarea value={composer} onChange={(event) => { onComposerChange(event.target.value); setActiveSuggestion(0); }} onKeyDown={onKeyDown} rows={2} placeholder="Message your squad… use @ to route or / for commands" aria-label="Message your squad" />
          <div className="composer-toolbar">
            <div className="composer-tools">
              <input ref={fileInput} type="file" className="visually-hidden" aria-label="Attach Markdown, text, or image" accept=".md,.markdown,.txt,image/*" onChange={onFileChange} />
              <button type="button" className="composer-icon-button" title="Attach Markdown, text, or image" aria-label="Attach file" onClick={() => fileInput.current?.click()}><Icon name="paperclip" size={16} /></button>
              <button type="button" className="composer-icon-button" title="Write or import a Markdown task file" aria-label="Add task file" onClick={onOpenTask}><Icon name="fileText" size={16} /></button>
              <button type="button" className="composer-icon-button" title="Voice input" aria-label="Voice input" onClick={onVoice}><Icon name="mic" size={16} /></button>
              <span className="composer-divider" />
              <ModelPicker
                activeProvider={activeProvider}
                options={modelOptions}
                portalContainerRef={portalContainerRef}
                onSelectProvider={onSelectProvider}
                onConfigureProvider={onConfigureProvider}
                onManageProviders={onManageProviders}
              />
            </div>
            <div className="composer-actions">
              <div className="command-wrap">
                <button type="button" className="composer-icon-button" title="Slash commands" aria-label="Slash commands" onClick={() => setCommandMenuOpen((open) => !open)}><Icon name="command" size={16} /></button>
                {commandMenuOpen && <div className="command-menu">{slashCommands.map((command) => <button type="button" key={command.value} onClick={() => { onComposerChange(command.value + " "); setCommandMenuOpen(false); }}><Icon name={command.action === "stop" ? "stop" : command.action === "browser" ? "globe" : "command"} size={14} /><span><strong>{command.label}</strong><small>{command.description}</small></span></button>)}</div>}
              </div>
              <button type="button" className="send-button" title="Send message · Enter" aria-label="Send message" disabled={isRunning || (!composer.trim() && attachments.length === 0)} onClick={onSend}>{isRunning ? <span className="button-spinner" /> : <Icon name="arrowUp" size={17} />}</button>
            </div>
          </div>
        </div>
        <div className="composer-footnote"><span>Enter to send · Shift+Enter for a new line</span><span><Icon name="lock" size={11} /> API keys stay in this browser tab</span></div>
      </div>
    </div>
  );
}

function ModelPicker({ activeProvider, options, portalContainerRef, onSelectProvider, onConfigureProvider, onManageProviders }: {
  activeProvider: ProviderConfig;
  options: ModelConnectionOption[];
  portalContainerRef: { current: HTMLDivElement | null };
  onSelectProvider: (providerId: string) => void;
  onConfigureProvider: (providerId: string) => void;
  onManageProviders: () => void;
}) {
  const [open, setOpen] = useState(false);
  const activeOption = options.find((option) => option.provider.id === activeProvider.id);
  const activeReady = activeOption?.ready ?? false;

  function choose(option: ModelConnectionOption) {
    setOpen(false);
    if (option.ready) onSelectProvider(option.provider.id);
    else onConfigureProvider(option.provider.id);
  }

  function manageProviders() {
    setOpen(false);
    onManageProviders();
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={`model-selector${activeReady ? " ready" : ""}`}
          title="Choose a model for the active squad"
          aria-label={`Choose a model. Current connection: ${activeProvider.name}, ${activeProvider.model || "model ID not set"}${activeReady ? ", ready" : ", setup required"}`}
        >
          <span className="model-indicator" aria-hidden="true" />
          <span>{activeProvider.name}</span>
          <span className="model-id">{activeProvider.model || "Choose a model"}</span>
          <Icon name="chevronDown" size={13} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        container={portalContainerRef.current}
        className="model-picker-popover"
        side="top"
        align="start"
        sideOffset={9}
        aria-label="Choose a model for your agent squad"
      >
        <div className="model-picker-heading">
          <div className="model-picker-heading-copy">
            <strong>Squad model</strong>
            <span>Choose a configured provider for your agents.</span>
          </div>
          <span className="model-picker-live-label"><i /> Live connections</span>
        </div>
        <div className="model-picker-options" role="group" aria-label="Configured model connections">
          {options.length > 0 ? options.map((option) => {
            const selected = option.provider.id === activeProvider.id;
            const icon = option.provider.preset === "local" ? "terminal" : option.provider.preset === "openai" ? "sparkle" : "plug";
            return <button
              type="button"
              key={option.provider.id}
              className={`model-picker-option${selected ? " current" : ""}${option.ready ? " connected" : " requires-setup"}`}
              aria-pressed={selected}
              aria-label={`${option.ready ? "Use" : "Set up"} ${option.provider.name}${option.provider.model ? `, ${option.provider.model}` : ""}${selected ? ", current connection" : ""}`}
              onClick={() => choose(option)}
            >
              <span className="model-picker-provider-icon"><Icon name={icon} size={15} /></span>
              <span className="model-picker-option-copy">
                <strong>{option.provider.name}</strong>
                <small>{option.provider.model || "Model ID not set"}</small>
              </span>
              <span className={`model-picker-status${option.ready ? " ready" : " setup"}`}><i />{option.ready ? selected ? "Selected" : "Ready" : "Set up"}</span>
              {selected && option.ready && <Icon className="model-picker-check" name="check" size={14} />}
            </button>;
          }) : <div className="model-picker-empty">No model connections yet. Add one in provider settings.</div>}
        </div>
        <p className="model-picker-note">Only saved provider connections and their configured model IDs appear here.</p>
        <button type="button" className="model-picker-manage" onClick={manageProviders}>
          <span className="model-picker-manage-icon"><Icon name="key" size={15} /></span>
          <span><strong>See more or add a custom model</strong><small>Open model connections and provider setup</small></span>
          <Icon className="model-picker-manage-arrow" name="arrowRight" size={15} />
        </button>
      </PopoverContent>
    </Popover>
  );
}

function MessageRow({ message, agent, onCopy }: { message: ChatMessage; agent?: Agent; onCopy: (value: string) => void }) {
  if (message.role === "user") return <article className="message-row user-message"><div className="user-message-meta"><span>You</span><time>{clockTime(message.createdAt)}</time></div><div className="user-bubble"><ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>{message.attachments?.length ? <div className="message-attachments">{message.attachments.map((attachment) => <span className="message-attachment" key={attachment.id}><Icon name={attachment.kind === "image" ? "image" : "fileText"} size={13} />{attachment.name}</span>)}</div> : null}</div></article>;
  if (message.role === "system") return <div className="system-message"><Icon name="circleAlert" size={15} /><ReactMarkdown>{message.content}</ReactMarkdown></div>;
  if (!agent) return null;

  return <article className={`message-row agent-message${message.status === "streaming" ? " message-streaming" : ""}${message.status === "error" ? " message-error" : ""}`} style={{ "--agent-color": agent.color } as CSSProperties}>
    <div className="message-avatar-column"><AgentAvatar agent={agent} size="medium" working={message.status === "streaming"} /></div>
    <div className="agent-message-body">
      <div className="agent-message-heading"><strong>{agent.name}</strong><span className="agent-role-label">{agent.role}</span><time>{clockTime(message.createdAt)}</time><span className={`message-state${message.status === "error" ? " error" : message.status === "streaming" ? " streaming" : ""}`}>{message.status === "error" ? "Needs attention" : message.status === "streaming" ? "Working" : "Complete"}</span></div>
      <div className="agent-message-content"><ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>, pre: ({ children }) => <pre className="markdown-code">{children}</pre> }}>{message.content || (message.status === "streaming" ? "" : "No response content.")}</ReactMarkdown>{message.status === "streaming" && !message.content && <span className="typing-indicator" aria-label="Agent is writing"><i /><i /><i /></span>}</div>
      {message.content && message.status !== "streaming" && <button type="button" className="copy-message-button" onClick={() => onCopy(message.content)}><Icon name="copy" size={12} /> Copy response</button>}
    </div>
  </article>;
}

function agentStatusLabel(status: Agent["status"]) {
  if (status === "idle") return "Ready";
  if (status === "thinking") return "Thinking";
  if (status === "working") return "Working";
  if (status === "done") return "Complete";
  return "Needs attention";
}

function SquadView({ agents, providers, onActivate, onToggle, onEdit, onSolo, onMute }: { agents: Agent[]; providers: ProviderConfig[]; onActivate: () => void; onToggle: (id: string) => void; onEdit: (id: string) => void; onSolo: (id: string) => void; onMute: (id: string) => void }) {
  const reduceMotion = useReducedMotion();
  const active = agents.filter((agent) => agent.active).length;
  return <div className="page-scroll-page squad-page">
    <div className="page-intro-row"><div><p className="eyebrow">Your team</p><h2>Agent squad</h2><p>Choose who can respond, then tune each role and model.</p></div><Button className="button-primary" onClick={onActivate}><Icon name="plus" size={15} />Add or configure agent</Button></div>
    <div className="squad-summary"><div className="summary-metric"><span>Active agents</span><strong>{active}<small> / {MAX_ACTIVE_AGENTS}</small></strong></div><div className="summary-metric"><span>Available profiles</span><strong>{agents.length}</strong></div><div className="summary-copy"><Icon name="shield" size={16} /><span>Agents can request PowerShell and visible Chromium actions. Each action pauses for approval and appears in the activity log.</span></div></div>
    <div className="agent-grid">{agents.map((agent, index) => {
      const provider = providers.find((item) => item.id === agent.providerId);
      const working = agent.status === "thinking" || agent.status === "working";
      return <motion.article key={agent.id} className={`agent-card${agent.active ? " is-active" : " is-inactive"}${working ? " is-working" : ""}${agent.status === "thinking" ? " is-thinking" : ""}`} style={{ "--agent-color": agent.color } as CSSProperties} initial={reduceMotion ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: reduceMotion ? 0 : 0.22, delay: reduceMotion ? 0 : Math.min(index * 0.035, 0.24) }}>
        <div className="agent-card-top"><AgentAvatar agent={agent} size="large" working={agent.status === "thinking" || agent.status === "working"} /><button type="button" className="icon-button subtle" title={`Edit ${agent.name}`} onClick={() => onEdit(agent.id)}><Icon name="settings" size={15} /></button></div>
        <div className="agent-card-title"><div><h3>{agent.name}</h3><span>{agent.role}</span></div><span role="status" aria-live="polite" className={`status-label status-${agent.status}`}><i />{agentStatusLabel(agent.status)}</span></div>
        <p className="agent-card-prompt">{agent.prompt}</p>
        <div className="agent-card-model"><Icon name="sparkle" size={13} /><span>{agent.model || provider?.model || "No model selected"}</span><small>{provider?.name ?? "No provider"}</small></div>
        <div className="agent-card-controls"><label className="switch-control"><input type="checkbox" checked={agent.active} onChange={() => onToggle(agent.id)} /><span className="switch-track" /><span>{agent.active ? "Active" : "Inactive"}</span></label><button type="button" className={`small-state-button${agent.solo ? " selected" : ""}`} onClick={() => onSolo(agent.id)} title="Route chat messages only to this agent"><Icon name="target" size={13} /> Solo</button><button type="button" className={`small-state-button${agent.muted ? " selected" : ""}`} onClick={() => onMute(agent.id)}><Icon name="minus" size={13} /> Mute</button><button type="button" className="small-state-button edit-text" onClick={() => onEdit(agent.id)}><Icon name="edit" size={13} /> Configure</button></div>
      </motion.article>;
    })}</div>
  </div>;
}

function BrowserView({ engine, url, urlDraft, canBack, canForward, reloadToken, automationFrame, onDraft, onNavigate, onBack, onForward, onReload, onOpenExternal, onLaunchAgentBrowser }: { engine: "checking" | "chromium" | "other"; url: string; urlDraft: string; canBack: boolean; canForward: boolean; reloadToken: number; automationFrame: BrowserAutomationFrame | null; onDraft: (value: string) => void; onNavigate: (value: string) => void; onBack: () => void; onForward: () => void; onReload: () => void; onOpenExternal: () => void; onLaunchAgentBrowser: () => void }) {
  const chromiumReady = engine === "chromium";
  const engineLabel = engine === "checking" ? "Checking browser" : chromiumReady ? "Chromium" : "Use Chromium";
  function submit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); onNavigate(urlDraft); }
  return <div className="page-scroll-page browser-page">
    <div className="page-intro-row browser-intro"><div><p className="eyebrow">Browser workspace</p><h2>Browser preview</h2><p>The iframe preview is sandboxed. Agent browser actions use a separate visible Chromium window and pause for your approval.</p></div><div className="browser-status-pills"><span className={`browser-engine-badge${chromiumReady ? " is-ready" : ""}`}><i />{engineLabel}</span><span className="manual-badge"><Icon name="shield" size={13} /> Local actions gated</span></div></div>
    <div className="browser-window">
      <div className="browser-toolbar"><div className="browser-nav-buttons"><button type="button" className="icon-button" title="Back" disabled={!canBack || !chromiumReady} onClick={onBack}><Icon name="arrowLeft" size={15} /></button><button type="button" className="icon-button" title="Forward" disabled={!canForward || !chromiumReady} onClick={onForward}><Icon name="arrowRight" size={15} /></button><button type="button" className="icon-button" title="Reload preview" disabled={!url || !chromiumReady} onClick={onReload}><Icon name="refresh" size={15} /></button></div><form className="browser-address" onSubmit={submit}><Icon name="lock" size={13} /><input aria-label="Web address" value={urlDraft} onChange={(event) => onDraft(event.target.value)} placeholder="Enter a URL or local host" disabled={!chromiumReady} /><button type="submit" className="address-go" disabled={!chromiumReady}>Go</button></form><span className={`browser-engine-badge toolbar-engine-badge${chromiumReady ? " is-ready" : ""}`}><i />{engineLabel}</span><button type="button" className="icon-button" title="Open in a new browser tab" disabled={!url || !chromiumReady} onClick={onOpenExternal}><Icon name="external" size={15} /></button></div>
      <div className="browser-viewport">{url && chromiumReady ? <iframe key={`${url}-${reloadToken}`} src={url} title={`Preview of ${url}`} sandbox="allow-scripts allow-forms" referrerPolicy="strict-origin-when-cross-origin" /> : <div className="browser-empty"><div className="browser-empty-icon"><Icon name="globe" size={22} /></div><h3>{engine === "checking" ? "Checking browser engine" : chromiumReady ? "Enter a web address" : "Open this app in Chromium"}</h3><p>{engine === "checking" ? "The browser preview will be available after the engine check." : chromiumReady ? "The preview stays empty until you choose a page to open." : "The embedded browser preview requires Chromium or a Chromium based browser."}</p>{chromiumReady && <button type="button" onClick={() => onDraft("https://example.com")}>Use example.com</button>}</div>}</div>
      <div className="browser-foot"><span className="browser-foot-dot" /> The preview is a sandboxed Chromium tab. Sites may block embedding.<span className="browser-foot-label">User controlled</span></div>
    </div>
    <div className="browser-agent-launch-row"><div><strong>Agent controlled Chromium</strong><span>Opens a visible Chrome window. Agents ask before each browser action.</span></div><Button className="button-secondary" onClick={onLaunchAgentBrowser}><Icon name="external" size={14} />{automationFrame ? "Open another page" : "Launch Chromium"}</Button></div>
    {automationFrame && <BrowserAutomationCard frame={automationFrame} />}
  </div>;
}

function BrowserAutomationCard({ frame }: { frame: BrowserAutomationFrame | null }) {
  if (!frame) return null;
  return <section className="browser-agent-feed" aria-label="Agent-controlled Chromium preview">
    <div className="browser-agent-feed-heading"><span><i /> Live Chromium snapshot</span><time>{clockTime(frame.updatedAt)}</time></div>
    <strong>{frame.title || "Chromium page"}</strong>
    <code>{frame.url}</code>
    <img src={frame.screenshot} alt={`Chromium view of ${frame.title || frame.url}`} />
  </section>;
}

function ActivityView({ logs, files, actions, actionTotal, actionLoading, actionError, onRefreshActions, onLoadMoreActions, onRetrieveAction, onDeleteAction, onClear, onCopy, onAttachFile, onOpenTask }: {
  logs: ActivityLog[];
  files: SavedTaskFile[];
  actions: AgentActionRecord[];
  actionTotal: number;
  actionLoading: boolean;
  actionError: string | null;
  onRefreshActions: () => void;
  onLoadMoreActions: () => void;
  onRetrieveAction: (id: string) => Promise<AgentActionRecord>;
  onDeleteAction: (id: string) => Promise<void>;
  onClear: () => void;
  onCopy: (value: string) => void;
  onAttachFile: (name: string) => void;
  onOpenTask: () => void;
}) {
  const [filter, setFilter] = useState<"all" | "models" | "files">("all");
  const visibleLogs = logs.filter((entry) => filter === "all" || (filter === "models" ? ["Agent squad", "Model connections"].includes(entry.source) : entry.source === "Task files"));
  return <div className="page-scroll-page activity-page">
    <div className="page-intro-row"><div><p className="eyebrow">Workspace record</p><h2>OS &amp; logs</h2><p>Model calls, computer and Chromium actions, approvals, and task files are recorded here.</p></div><div className="activity-actions"><Button className="button-secondary" onClick={() => onCopy(logs.map((entry) => `${clockTime(entry.createdAt)} [${entry.source}] ${entry.message}`).join("\n"))} disabled={!logs.length}><Icon name="copy" size={14} /> Copy log</Button><Button className="button-secondary" onClick={onClear} disabled={!logs.length}><Icon name="trash" size={14} /> Clear</Button></div></div>
    <div className="activity-notice"><span className="notice-icon"><Icon name="shield" size={15} /></span><span><strong>Local actions require approval</strong><small>PowerShell runs on the host and streams output; Chromium actions control the visible browser session. Each action pauses for your approval.</small></span></div>
    <AgentActionHistory actions={actions} total={actionTotal} loading={actionLoading} error={actionError} onRefresh={onRefreshActions} onLoadMore={onLoadMoreActions} onRetrieve={onRetrieveAction} onDelete={onDeleteAction} />
    <section className="activity-section"><div className="activity-section-heading"><div><h3>Activity</h3><span>{logs.length} recent events</span></div><div className="filter-tabs" role="tablist" aria-label="Filter activity">{(["all", "models", "files"] as const).map((value) => <button type="button" role="tab" aria-selected={filter === value} className={filter === value ? "active" : ""} key={value} onClick={() => setFilter(value)}>{value === "all" ? "All" : value === "models" ? "Model requests" : "Task files"}</button>)}</div></div>
      {visibleLogs.length ? <div className="activity-list">{visibleLogs.map((entry) => <ActivityRow key={entry.id} entry={entry} />)}</div> : <div className="activity-empty"><Icon name="activity" size={19} /><strong>No activity yet</strong><span>Start a model request or save a task file to see events here.</span></div>}
    </section>
    <section className="activity-section task-files-section"><div className="activity-section-heading"><div><h3>Saved task files</h3><span>Stored in <code>data/agent-tasks/</code></span></div><Button className="button-secondary" onClick={onOpenTask}><Icon name="plus" size={14} /> New Markdown file</Button></div>
      {files.length ? <div className="task-file-list">{files.map((file) => <div className="task-file-row" key={file.name}><span className="task-file-icon"><Icon name="fileText" size={16} /></span><span className="task-file-copy"><strong>{file.name}</strong><small>{file.path} · {fileSize(file.size)}</small></span><button type="button" className="text-action" onClick={() => onAttachFile(file.name)}>Attach to chat <Icon name="arrowRight" size={13} /></button></div>)}</div> : <div className="no-task-files"><Icon name="fileText" size={16} /><span>No task files saved yet.</span><button type="button" onClick={onOpenTask}>Create one</button></div>}
    </section>
  </div>;
}

function AgentActionHistory({ actions, total, loading, error, onRefresh, onLoadMore, onRetrieve, onDelete }: {
  actions: AgentActionRecord[];
  total: number;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onLoadMore: () => void;
  onRetrieve: (id: string) => Promise<AgentActionRecord>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [retrievingId, setRetrievingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [detailError, setDetailError] = useState("");

  async function toggleDetails(action: AgentActionRecord) {
    if (expandedIds.has(action.id)) {
      setExpandedIds((current) => { const next = new Set(current); next.delete(action.id); return next; });
      return;
    }
    setDetailError("");
    if (action.input !== undefined) {
      setExpandedIds((current) => new Set(current).add(action.id));
      return;
    }
    setRetrievingId(action.id);
    try {
      await onRetrieve(action.id);
      setExpandedIds((current) => new Set(current).add(action.id));
    } catch (requestError) {
      setDetailError(requestError instanceof Error ? requestError.message : "The saved action details could not be retrieved.");
    } finally {
      setRetrievingId(null);
    }
  }

  async function deleteAction(action: AgentActionRecord) {
    if (!window.confirm(`Delete the saved ${action.actionType.replaceAll("_", " ")} record for ${action.agentName || "this action"}?`)) return;
    setDeletingId(action.id);
    try {
      await onDelete(action.id);
      setExpandedIds((current) => { const next = new Set(current); next.delete(action.id); return next; });
    } finally {
      setDeletingId(null);
    }
  }

  return <section className="activity-section action-history-section" aria-labelledby="action-history-title">
    <div className="activity-section-heading"><div><h3 id="action-history-title">Agent action history</h3><span>{actions.length} of {total} saved records</span></div><Button className="button-secondary" onClick={onRefresh} disabled={loading}><Icon name="refresh" size={13} />{loading ? "Refreshing…" : "Refresh records"}</Button></div>
    {error && <div className="action-history-error" role="alert"><Icon name="circleAlert" size={14} /><span>{error}</span><button type="button" onClick={onRefresh} disabled={loading}>Retry</button></div>}
    {detailError && <div className="action-history-error detail-error" role="alert"><Icon name="circleAlert" size={14} /><span>{detailError}</span></div>}
    {actions.length ? <div className="action-record-list">{actions.map((action) => {
      const expanded = expandedIds.has(action.id);
      const actionType = action.actionType === "model_call" ? "Model call" : action.actionType === "provider_test" ? "Provider test" : "Approved tool action";
      const statusLabel: Record<AgentActionStatus, string> = { awaiting_approval: "Awaiting approval", running: "Running", succeeded: "Succeeded", failed: "Failed", cancelled: "Cancelled", denied: "Denied" };
      return <article className="action-record" key={action.id}>
        <div className="action-record-main">
          <span className={`action-record-mark action-mark-${action.status}`} aria-hidden="true"><Icon name={action.status === "succeeded" ? "check" : action.status === "failed" || action.status === "denied" ? "circleAlert" : "activity"} size={14} /></span>
          <div className="action-record-copy">
            <div className="action-record-title"><strong>{actionType}</strong><span className={`action-status action-status-${action.status}`}>{statusLabel[action.status]}</span><time dateTime={new Date(action.createdAt).toISOString()}>{new Date(action.createdAt).toLocaleString()}</time></div>
            <div className="action-record-meta"><span>{action.agentName || "Workspace action"}</span>{action.model && <code>{action.model}</code>}{action.providerName && <span>{action.providerName}</span>}{action.sessionTitle && <span>{action.sessionTitle}</span>}</div>
            <p className="action-record-preview">{action.errorPreview || action.inputPreview || action.resultPreview || "No action details."}</p>
          </div>
          <div className="action-record-controls"><button type="button" className="button-secondary action-detail-button" onClick={() => void toggleDetails(action)} disabled={retrievingId === action.id}>{retrievingId === action.id ? <span className="button-spinner dark" /> : <Icon name="chevronDown" size={13} className={expanded ? "action-chevron-expanded" : ""} />}{retrievingId === action.id ? "Loading" : expanded ? "Hide details" : "Details"}</button><button type="button" className="action-delete-button" onClick={() => void deleteAction(action)} disabled={deletingId === action.id} aria-label={`Delete ${actionType} record for ${action.agentName || "workspace"}`} title="Delete action record">{deletingId === action.id ? <span className="button-spinner dark" /> : <Icon name="trash" size={14} />}</button></div>
        </div>
        {expanded && <div className="action-record-details">
          <div className="action-detail-field"><strong>Input</strong><pre>{action.input || "No saved input."}</pre></div>
          {action.systemPrompt && <div className="action-detail-field"><strong>System prompt</strong><pre>{action.systemPrompt}</pre></div>}
          {action.result && <div className="action-detail-field"><strong>Result</strong><pre>{action.result}</pre></div>}
          {action.error && <div className="action-detail-field action-detail-error"><strong>Error</strong><pre>{action.error}</pre></div>}
          <div className="action-detail-foot"><span>Saved in this installation’s SQLite database</span><code>{action.id}</code></div>
        </div>}
      </article>;
    })}</div> : loading ? <div className="action-history-empty"><span className="button-spinner dark" /><strong>Loading records from SQLite</strong></div> : error ? null : <div className="action-history-empty"><Icon name="activity" size={18} /><strong>No agent actions recorded</strong><span>Provider tests, model calls, and approved computer or browser actions appear here.</span></div>}
    {actions.length < total && <div className="action-history-footer"><span>Showing {actions.length} of {total}</span><Button className="button-secondary" onClick={onLoadMore} disabled={loading}>{loading ? <span className="button-spinner dark" /> : <Icon name="chevronDown" size={13} />}{loading ? "Loading…" : "Load older records"}</Button></div>}
  </section>;
}

function ActivityRow({ entry }: { entry: ActivityLog }) {
  return <div className="activity-row"><span className={`activity-level activity-${entry.level}`}><Icon name={entry.level === "success" ? "check" : entry.level === "error" ? "circleAlert" : entry.level === "warning" ? "circleAlert" : "activity"} size={13} /></span><span className="activity-entry-copy"><strong>{entry.source}</strong><span>{entry.message}</span></span><time>{clockTime(entry.createdAt)}</time></div>;
}

function PromptStudio({ agents, selectedAgentId, prompt, persistenceStatus, onSelect, onPrompt, onSave, onEditAgent }: { agents: Agent[]; selectedAgentId: string; prompt: string; persistenceStatus: PersistenceStatus; onSelect: (id: string) => void; onPrompt: (value: string) => void; onSave: () => void; onEditAgent: (id: string) => void }) {
  const agent = agents.find((item) => item.id === selectedAgentId) ?? agents[0];
  const dirty = prompt !== agent.prompt;
  return <div className="page-scroll-page prompt-page">
    <div className="page-intro-row"><div><p className="eyebrow">Agent behavior</p><h2>Prompt studio</h2><p>Set each agent’s role, boundaries, and response style.</p></div><Button className="button-primary" disabled={!dirty} onClick={onSave}><Icon name="save" size={14} /> Save &amp; propagate</Button></div>
    <div className="prompt-editor-layout">
      <aside className="prompt-agent-list"><div className="panel-heading"><span>Agents</span><span>{agents.length}</span></div>{agents.map((item) => <button type="button" key={item.id} className={`prompt-agent-option${item.id === agent.id ? " active" : ""}`} onClick={() => onSelect(item.id)}><AgentAvatar agent={item} size="small" /><span><strong>{item.name}</strong><small>{item.role}</small></span><span className={`status-dot status-${item.status}`} /></button>)}</aside>
      <section className="prompt-editor-card" style={{ "--agent-color": agent.color } as CSSProperties}><div className="prompt-agent-heading"><AgentAvatar agent={agent} size="medium" /><div><h3>{agent.name}</h3><span>{agent.role}</span></div><button type="button" className="button-secondary" onClick={() => onEditAgent(agent.id)}><Icon name="settings" size={14} /> Profile</button></div><label className="field-label" htmlFor="system-prompt">System prompt</label><textarea id="system-prompt" className="prompt-textarea" value={prompt} onChange={(event) => onPrompt(event.target.value)} spellCheck={false} /><div className="prompt-editor-footer"><span>{prompt.length.toLocaleString()} characters · Save commits to SQLite</span><span className={dirty || persistenceStatus === "error" ? "dirty-indicator" : "saved-indicator"}><i />{dirty ? "Unsaved changes" : persistenceStatus === "saving" ? "Saving to SQLite" : persistenceStatus === "error" ? "Save failed" : "Saved in SQLite"}</span></div><div className="prompt-safety-note"><Icon name="shield" size={15} /><span>Agents can request PowerShell and Chromium actions. Each action pauses until you approve it.</span></div></section>
    </div>
  </div>;
}

type WorkspaceHealth = {
  ok: boolean;
  checkedAt: string;
  database: {
    status: "healthy" | "migration-needed" | "unavailable";
    engine: "SQLite";
    location: string;
    workspaces: number;
    sessions: number;
    providers: number;
    agents: number;
    messages: number;
    actions: number;
    appliedMigrations: number;
    expectedMigrations: number;
    pendingMigrations: number;
    failedMigrations: number;
  };
  network: { outboundTransport: "proxy" | "direct" };
  openrouter: { status: "reachable" | "unavailable"; httpStatus: number | null; latencyMs: number; message: string | null };
};

function ConnectionsView({ providers, agents, activeProviderId, apiKeys, authenticatedProviderBases, testedProviders, busyProviderId, persistenceStatus, onSelect, onAdd, onUpdate, onSaveModel, onKey, onKeyAuthenticated, onClearKeyAuthentication, onTest, onUseForSquad, onRemove, onNavigate }: { providers: ProviderConfig[]; agents: Agent[]; activeProviderId: string; apiKeys: Record<string, string>; authenticatedProviderBases: Record<string, string>; testedProviders: Set<string>; busyProviderId: string | null; persistenceStatus: PersistenceStatus; onSelect: (id: string) => void; onAdd: (preset: ProviderPreset) => void; onUpdate: (id: string, patch: Partial<ProviderConfig>) => void; onSaveModel: (providerId: string, modelId: string) => void; onKey: (id: string, key: string) => void; onKeyAuthenticated: (id: string, baseUrl: string) => void; onClearKeyAuthentication: (id: string) => void; onTest: (provider: ProviderConfig) => Promise<boolean>; onUseForSquad: (id: string) => void; onRemove: (id: string) => void; onNavigate: (view: MainView) => void }) {
  const provider = providers.find((item) => item.id === activeProviderId) ?? providers[0];
  const [keyVisible, setKeyVisible] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [modelCatalogOpen, setModelCatalogOpen] = useState(false);
  const [health, setHealth] = useState<WorkspaceHealth | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [healthError, setHealthError] = useState<string | null>(null);
  useEffect(() => {
    setKeyVisible(false);
    setModelCatalogOpen(false);
  }, [provider?.id]);
  if (!provider) return null;
  const providerAgents = agents.filter((agent) => agent.providerId === provider.id);
  const keyReady = Boolean(apiKeys[provider.id]?.trim()) || provider.preset === "local" || isLoopbackEndpoint(provider.baseUrl);
  const tested = testedProviders.has(connectionTestKey(provider.id, provider.model));
  const keyAuthenticated = provider.preset === "openrouter" && keyReady && authenticatedProviderBases[provider.id] === provider.baseUrl;
  const hasAuthenticatedOpenRouterTraffic = providers.some((item) => {
    if (item.preset !== "openrouter") return false;
    if (testedProviders.has(connectionTestKey(item.id, item.model))) return true;
    return Boolean(apiKeys[item.id]?.trim()) && authenticatedProviderBases[item.id] === item.baseUrl;
  });

  function handleKeyChange(providerId: string, key: string) {
    onClearKeyAuthentication(providerId);
    onKey(providerId, key);
  }

  function markKeyAuthenticated() {
    onKeyAuthenticated(provider.id, provider.baseUrl);
  }

  async function refreshHealth() {
    setHealthLoading(true);
    setHealthError(null);
    try {
      const response = await fetch("/api/health", { cache: "no-store" });
      const result = await response.json() as WorkspaceHealth;
      setHealth(result);
      if (!response.ok && !result.database) throw new Error("The health service returned an invalid response.");
    } catch (error) {
      setHealthError(error instanceof Error ? error.message : "Could not load live service status.");
    } finally {
      setHealthLoading(false);
    }
  }

  useEffect(() => { void refreshHealth(); }, []);

  return <div className="page-scroll-page connections-page">
    <div className="page-intro-row"><div><p className="eyebrow">Bring your own model</p><h2>Model connections</h2><p>Connect an OpenRouter key to browse its live catalog, or configure another compatible provider.</p></div><span className="privacy-badge"><Icon name="lock" size={13} /> Keys stay in this tab</span></div>
    <section className="infra-health-card" aria-labelledby="infra-health-title" aria-live="polite">
      <div className="infra-health-heading"><div><p className="eyebrow">Live status</p><h3 id="infra-health-title">Workspace services</h3><span>{health?.checkedAt ? `Checked ${new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" }).format(new Date(health.checkedAt))}` : "Checking database and network"}</span></div><button type="button" className="button-secondary infra-refresh-button" disabled={healthLoading} onClick={() => void refreshHealth()}>{healthLoading ? <span className="button-spinner dark" /> : <Icon name="refresh" size={14} />}{healthLoading ? "Checking" : "Refresh status"}</button></div>
      {healthError && <div className="infra-health-error"><Icon name="circleAlert" size={14} />{healthError}</div>}
      <div className="infra-health-grid">
        <div className="infra-health-item"><div><Icon name="lock" size={15} /><span>Workspace database</span></div><strong className={`infra-state ${health?.database.status === "healthy" ? "good" : health?.database.status === "migration-needed" ? "pending" : health ? "bad" : "pending"}`}><i />{health?.database.status === "healthy" ? "SQLite ready" : health?.database.status === "migration-needed" ? "Migration pending" : health ? "Unavailable" : "Checking"}</strong><small>{health?.database ? `${health.database.workspaces} workspaces · ${health.database.sessions} sessions · ${health.database.actions} action records · ${health.database.appliedMigrations}/${health.database.expectedMigrations} migrations` : "Local database checks are in progress."}</small></div>
        <div className="infra-health-item"><div><Icon name="globe" size={15} /><span>OpenRouter API route</span></div><strong className={`infra-state ${hasAuthenticatedOpenRouterTraffic || health?.openrouter.status === "reachable" ? "good" : health ? "bad" : "pending"}`}><i />{hasAuthenticatedOpenRouterTraffic ? "Authenticated request confirmed" : health?.openrouter.status === "reachable" ? health.openrouter.httpStatus && health.openrouter.httpStatus >= 400 ? `Endpoint replied · HTTP ${health.openrouter.httpStatus}` : `Public route · ${health.openrouter.latencyMs} ms` : health ? "Public route unavailable" : "Checking"}</strong><small>{hasAuthenticatedOpenRouterTraffic ? "A key-authenticated catalog or model request succeeded in this tab." : health?.openrouter.message ? `${health.openrouter.message} Outbound traffic uses a ${health.network.outboundTransport === "proxy" ? "configured proxy" : "direct connection"}.` : health?.openrouter.status === "reachable" ? `Public endpoint returned HTTP ${health.openrouter.httpStatus} via a ${health.network.outboundTransport === "proxy" ? "configured proxy" : "direct connection"}; this check does not send your key.` : health ? "Authenticate the live catalog to check the keyed route." : "Checking public reachability; credential validation happens separately."}</small></div>
        <div className="infra-health-item"><div><Icon name="key" size={15} /><span>{provider.name} credential</span></div><strong className={`infra-state ${tested || keyAuthenticated ? "good" : keyReady ? "pending" : "bad"}`}><i />{tested ? "Model response verified" : keyAuthenticated ? "API key authenticated" : keyReady ? "Test required" : "Not configured"}</strong><small>{tested ? "A real, low-token model response succeeded for this provider and model." : keyAuthenticated ? "OpenRouter accepted this key and returned its live catalog. Test a response before assigning the model." : keyReady ? "Test this exact model with a short live response before assigning it." : "Paste the API key. It stays in this tab and is not stored in SQLite."}</small></div>
      </div>
      <p className="infra-health-footnote"><Icon name="lock" size={12} /> SQLite stores this installation's workspace data on this device; it is not cloud or cross-device sync. API keys stay in tab memory and are sent only with provider requests.</p>
    </section>
    <div className="connections-layout">
      <aside className="connection-list"><div className="connection-list-heading"><span>Connections</span><button type="button" className="quiet-icon-button" aria-label="Add a connection" onClick={() => setAddMenuOpen((value) => !value)}><Icon name="plus" size={15} /></button></div>
        {providers.map((item) => {
          const connectionVerified = testedProviders.has(connectionTestKey(item.id, item.model))
            || (item.preset === "openrouter" && Boolean(apiKeys[item.id]?.trim()) && authenticatedProviderBases[item.id] === item.baseUrl);
          return <button type="button" key={item.id} className={`connection-option${item.id === provider.id ? " active" : ""}`} onClick={() => { onSelect(item.id); setKeyVisible(false); setModelCatalogOpen(false); }}><span className="provider-symbol"><Icon name={item.preset === "local" ? "terminal" : item.preset === "openai" ? "sparkle" : "plug"} size={14} /></span><span className="connection-option-copy"><strong>{item.name}</strong><small>{item.model || "No model ID"}</small></span><span className={`connection-dot${connectionVerified ? " tested" : ""}`} /></button>;
        })}
        {addMenuOpen && <div className="add-provider-menu">{(["openrouter", "openai", "local", "custom"] as const).map((preset) => <button type="button" key={preset} onClick={() => { onAdd(preset); setAddMenuOpen(false); }}><Icon name={preset === "local" ? "terminal" : "plug"} size={14} /><span>{preset === "local" ? "Local endpoint" : preset === "custom" ? "Custom endpoint" : preset === "openai" ? "OpenAI" : "OpenRouter"}</span></button>)}</div>}
        <div className="connection-list-note">Assign providers per agent in the agent profile. {providerAgents.length} agent{providerAgents.length === 1 ? "" : "s"} currently use this connection.</div>
      </aside>

      <section className="provider-editor">
        <div className="provider-editor-heading"><span className="provider-large-symbol"><Icon name={provider.preset === "local" ? "terminal" : "plug"} size={17} /></span><div><h3>{provider.name || "Model connection"}</h3><span>{tested ? "Live response received" : keyAuthenticated ? "API key accepted · model test pending" : keyReady ? "Connection test required" : "API key required"}</span></div><span className={`provider-status-badge${tested ? " tested" : keyAuthenticated ? " authenticated" : ""}`}><i />{tested ? "Model verified" : keyAuthenticated ? "Key authenticated" : keyReady ? "Test required" : "Not connected"}</span></div>
        <div className="provider-form-grid"><label className="form-field"><span>Connection name</span><input value={provider.name} onChange={(event) => onUpdate(provider.id, { name: event.target.value })} placeholder="My provider" /></label><label className="form-field"><span>OpenAI-compatible endpoint</span><input value={provider.baseUrl} onChange={(event) => onUpdate(provider.id, { baseUrl: event.target.value })} placeholder="https://api.example.com/v1" spellCheck={false} /></label><div className="form-field model-id-field"><label htmlFor="provider-model-id">Model ID</label><div className="model-id-entry"><input id="provider-model-id" value={provider.model} onChange={(event) => onUpdate(provider.id, { model: event.target.value })} placeholder="Paste the model ID from your provider" spellCheck={false} />{provider.preset === "openrouter" && <button type="button" className="model-catalog-trigger" aria-expanded={modelCatalogOpen} aria-controls="openrouter-model-catalog" onClick={() => setModelCatalogOpen((value) => !value)}><Icon name={modelCatalogOpen ? "close" : "search"} size={14} />{modelCatalogOpen ? "Close catalog" : "Browse models"}</button>}</div><small>{provider.preset === "openrouter" ? "Browse live models, with free models shown first." : "Use the provider’s exact model identifier."}</small></div><label className="form-field"><span>API key <span className="field-optional">{provider.preset === "local" ? "optional for local models" : "required by most providers"}</span></span><span className="secret-input"><input type={keyVisible ? "text" : "password"} autoComplete="new-password" value={apiKeys[provider.id] ?? ""} onChange={(event) => handleKeyChange(provider.id, event.target.value)} placeholder={provider.preset === "local" ? "Leave blank if your local server allows it" : "Paste your API key"} /><button type="button" aria-label={keyVisible ? "Hide API key" : "Show API key"} onClick={() => setKeyVisible((value) => !value)}><Icon name={keyVisible ? "eyeOff" : "eye"} size={15} /></button></span><small>{provider.preset === "openrouter" ? "Held in page memory; sent to OpenRouter for key authentication and model requests, never stored in SQLite." : "Keys are held in page memory and sent only to the model provider. They are not written to SQLite."}</small></label></div>
        {provider.preset === "openrouter" && modelCatalogOpen && <OpenRouterModelCatalog key={provider.id} apiKey={apiKeys[provider.id] ?? ""} currentModel={provider.model} persistenceStatus={persistenceStatus} onSaveModel={(modelId) => onSaveModel(provider.id, modelId)} onClose={() => setModelCatalogOpen(false)} onAuthenticated={markKeyAuthenticated} />}
        <div className="provider-actions"><Button className="button-secondary" disabled={busyProviderId === provider.id} onClick={() => void onTest(provider)}>{busyProviderId === provider.id ? <span className="button-spinner dark" /> : <Icon name="activity" size={14} />}{busyProviderId === provider.id ? "Testing…" : "Test model response"}</Button><Button className="button-primary" disabled={!tested} title={!tested ? "Complete a successful live response test before assigning this model." : undefined} onClick={() => onUseForSquad(provider.id)}><Icon name="bot" size={15} /> Use for active squad</Button>{providers.length > 1 && <button type="button" className="danger-text-button" onClick={() => onRemove(provider.id)}><Icon name="trash" size={14} /> Remove</button>}</div>
        <div className="provider-guide"><h4>Connection details</h4><p>OpenRouter, OpenAI, LM Studio, and other endpoints that follow the OpenAI chat completions format are supported. For a local service, enter an address such as <code>http://127.0.0.1:1234/v1</code>.</p><button type="button" className="text-action" onClick={() => onNavigate("squad")}>Configure agent assignments <Icon name="arrowRight" size={13} /></button></div>
      </section>
    </div>
    <div className="connection-disclaimer"><Icon name="shield" size={14} /><span>Agent tools use OpenAI-compatible function calling when supported by the selected model. PowerShell and Chromium actions always require your approval.</span></div>
  </div>;
}

function Inspector({ workspace, agent, logs, browserUrl, browserDraft, browserCanBack, browserCanForward, browserReloadToken, browserEngine, browserAutomationFrame, onLaunchAgentBrowser, onTab, onClose, onOpenAgent, onOpenView, onBrowserDraft, onNavigate, onBack, onForward, onReload, onOpenExternal }: { workspace: WorkspaceState; agent: Agent; logs: ActivityLog[]; browserUrl: string; browserDraft: string; browserCanBack: boolean; browserCanForward: boolean; browserReloadToken: number; browserEngine: "checking" | "chromium" | "other"; browserAutomationFrame: BrowserAutomationFrame | null; onLaunchAgentBrowser: () => void; onTab: (tab: InspectorTab) => void; onClose: () => void; onOpenAgent: () => void; onOpenView: (view: MainView) => void; onBrowserDraft: (value: string) => void; onNavigate: (value: string) => void; onBack: () => void; onForward: () => void; onReload: () => void; onOpenExternal: () => void }) {
  const reduceMotion = useReducedMotion();
  const tabs: { id: InspectorTab; label: string; icon: IconName }[] = [{ id: "browser", label: "Browser", icon: "globe" }, { id: "logs", label: "OS & logs", icon: "terminal" }, { id: "agent", label: "Agent", icon: "bot" }];
  const currentProvider = workspace.providers.find((provider) => provider.id === agent.providerId);
  const panelInitial = reduceMotion ? false : { opacity: 0, y: 5 };
  const panelTransition = { duration: reduceMotion ? 0 : 0.15, ease: "easeOut" as const };
  return <aside className="inspector" id="workspace-inspector" aria-label="Inspector">
    <Tabs value={workspace.inspectorTab} onValueChange={(tab) => onTab(tab as InspectorTab)} className="inspector-tabs-root">
      <div className="inspector-tabs-header">
        <TabsList aria-label="Inspector tabs" className="inspector-tabs">
          {tabs.map((tab) => <TabsTrigger value={tab.id} key={tab.id} className="inspector-tab-trigger"><Icon name={tab.icon} size={15} /><span>{tab.label}</span></TabsTrigger>)}
        </TabsList>
        <span className="inspector-tabs-spacer" />
        <button type="button" className="icon-button inspector-close" title="Close inspector" aria-label="Close inspector" onClick={onClose}><Icon name="close" size={15} /></button>
      </div>
      <TabsContent value="browser" className="inspector-body">
        <motion.div initial={panelInitial} animate={{ opacity: 1, y: 0 }} transition={panelTransition}>
          {workspace.activeView === "browser" ? <BrowserDetails engine={browserEngine} url={browserUrl} automationFrame={browserAutomationFrame} onLaunchAgentBrowser={onLaunchAgentBrowser} onOpenExternal={onOpenExternal} onReload={onReload} onOpenPreview={() => onOpenView("browser")} /> : <BrowserView engine={browserEngine} url={browserUrl} urlDraft={browserDraft} canBack={browserCanBack} canForward={browserCanForward} reloadToken={browserReloadToken} automationFrame={browserAutomationFrame} onDraft={onBrowserDraft} onNavigate={onNavigate} onBack={onBack} onForward={onForward} onReload={onReload} onOpenExternal={onOpenExternal} onLaunchAgentBrowser={onLaunchAgentBrowser} />}
        </motion.div>
      </TabsContent>
      <TabsContent value="logs" className="inspector-body"><motion.div initial={panelInitial} animate={{ opacity: 1, y: 0 }} transition={panelTransition}><LogsInspector logs={logs} onOpen={() => onOpenView("logs")} /></motion.div></TabsContent>
      <TabsContent value="agent" className="inspector-body"><motion.div initial={panelInitial} animate={{ opacity: 1, y: 0 }} transition={panelTransition}><AgentInspector agent={agent} provider={currentProvider} onOpenAgent={onOpenAgent} onOpenPrompts={() => onOpenView("prompts")} /></motion.div></TabsContent>
    </Tabs>
  </aside>;
}

function BrowserDetails({ engine, url, automationFrame, onLaunchAgentBrowser, onOpenExternal, onReload, onOpenPreview }: { engine: "checking" | "chromium" | "other"; url: string; automationFrame: BrowserAutomationFrame | null; onLaunchAgentBrowser: () => void; onOpenExternal: () => void; onReload: () => void; onOpenPreview: () => void }) {
  const chromiumReady = engine === "chromium";
  return <div className="browser-details"><span className={`browser-engine-badge${chromiumReady ? " is-ready" : ""}`}><i />{engine === "checking" ? "Checking browser" : chromiumReady ? "Chromium" : "Use Chromium"}</span><div className="inspector-empty-symbol"><Icon name="globe" size={20} /></div><h3>{url ? "Preview open" : "Browser preview"}</h3><p>The iframe preview is sandboxed. Agent actions use a separate visible Chromium session and wait for your approval.</p>{url && <div className="inspector-url-card"><Icon name="lock" size={13} /><span>{url}</span></div>}<div className="browser-detail-actions"><button type="button" className="button-secondary" onClick={onLaunchAgentBrowser}><Icon name="external" size={14} /> {automationFrame ? "Open another page" : "Launch Chromium"}</button><button type="button" className="button-secondary" disabled={!url || !chromiumReady} onClick={onReload}><Icon name="refresh" size={14} /> Reload</button></div>{automationFrame && <BrowserAutomationCard frame={automationFrame} />}<button type="button" className="text-action" onClick={onOpenPreview}>Browser preview details <Icon name="arrowRight" size={13} /></button></div>;
}

function LogsInspector({ logs, onOpen }: { logs: ActivityLog[]; onOpen: () => void }) {
  return <div className="logs-inspector"><div className="inspector-panel-heading"><div><h3>Activity</h3><span>Recent workspace events</span></div><span className="log-count">{logs.length}</span></div>{logs.length ? <div className="mini-log-list">{logs.slice(0, 12).map((entry) => <ActivityRow key={entry.id} entry={entry} />)}</div> : <div className="inspector-empty"><Icon name="activity" size={18} /><strong>No events yet</strong><span>Model requests and saved files will appear here.</span></div>}<button type="button" className="text-action inspector-open-link" onClick={onOpen}>Open full activity <Icon name="arrowRight" size={13} /></button></div>;
}

function AgentInspector({ agent, provider, onOpenAgent, onOpenPrompts }: { agent: Agent; provider?: ProviderConfig; onOpenAgent: () => void; onOpenPrompts: () => void }) {
  return <div className="agent-inspector" style={{ "--agent-color": agent.color } as CSSProperties}><div className="inspector-agent-card"><AgentAvatar agent={agent} size="large" working={agent.status === "thinking" || agent.status === "working"} /><span role="status" aria-live="polite" className={`status-label status-${agent.status}`}><i />{agentStatusLabel(agent.status)}</span><h3>{agent.name}</h3><p>{agent.role}</p><div className="agent-inspector-model"><span>Assigned model</span><strong>{agent.model || provider?.model || "Not configured"}</strong><small>{provider?.name ?? "No provider selected"}</small></div><div className="agent-prompt-preview"><span>System prompt</span><p>{agent.prompt}</p></div><button type="button" className="button-primary full-width" onClick={onOpenAgent}><Icon name="settings" size={14} /> Customize agent</button><button type="button" className="text-action full-width" onClick={onOpenPrompts}>Open prompt studio <Icon name="arrowRight" size={13} /></button></div></div>;
}

function useDialogFocusTrap<T extends HTMLElement>(dialogRef: { current: T | null }, onClose: () => void) {
  const closeAction = useRef(onClose);
  useEffect(() => { closeAction.current = onClose; }, [onClose]);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const selector = "button:not([disabled]), input:not([disabled]):not([type='hidden']), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";
    const focusable = () => [...dialog.querySelectorAll<HTMLElement>(selector)].filter((element) => element.getAttribute("aria-hidden") !== "true");
    (dialog.querySelector<HTMLElement>("[autofocus]") ?? focusable()[0] ?? dialog).focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeAction.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      if (!items.length) {
        event.preventDefault();
        dialog.focus();
      } else if (event.shiftKey && document.activeElement === items[0]) {
        event.preventDefault();
        items[items.length - 1].focus();
      } else if (!event.shiftKey && document.activeElement === items[items.length - 1]) {
        event.preventDefault();
        items[0].focus();
      }
    };
    dialog.addEventListener("keydown", onKeyDown);
    return () => {
      dialog.removeEventListener("keydown", onKeyDown);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);
}

function NewSessionDialog({ initial, workspaces, providers, agents, readyProviderIds, onClose, onCreate, onSaveMarkdown, onNotice }: {
  initial: SessionSetup;
  workspaces: WorkspaceProfile[];
  providers: ProviderConfig[];
  agents: Agent[];
  readyProviderIds: string[];
  onClose: () => void;
  onCreate: (setup: SessionSetup) => void;
  onSaveMarkdown: (name: string, content: string) => Promise<boolean>;
  onNotice: (text: string, level?: Toast["level"]) => void;
}) {
  const [draft, setDraft] = useState<SessionSetup>(initial);
  const [fileName, setFileName] = useState("task-instructions");
  const [savingFile, setSavingFile] = useState(false);
  const dialogRef = useRef<HTMLFormElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  useDialogFocusTrap(dialogRef, onClose);
  const profile = workspaces.find((item) => item.id === draft.workspaceId) ?? workspaces[0];
  const assignedAgents = agents.filter((agent) => profile?.agentIds.includes(agent.id));
  const selectedProvider = providers.find((provider) => provider.id === draft.providerId) ?? providers[0];

  function set<K extends keyof SessionSetup>(key: K, value: SessionSetup[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function changeWorkspace(workspaceId: string) {
    const next = workspaces.find((item) => item.id === workspaceId);
    if (!next) return;
    const defaultAgentIds = next.agentIds.filter((id) => agents.some((agent) => agent.id === id && agent.active));
    setDraft((current) => ({
      ...current,
      workspaceId,
      mode: next.defaultMode,
      providerId: next.defaultProviderId,
      model: "",
      systemPrompt: "",
      agentIds: defaultAgentIds,
    }));
  }

  function toggleAgent(agentId: string, checked: boolean) {
    setDraft((current) => ({
      ...current,
      agentIds: checked ? [...new Set([...current.agentIds, agentId])] : current.agentIds.filter((id) => id !== agentId),
    }));
  }

  function importMarkdown(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    event.currentTarget.value = "";
    if (file.size > 256_000) {
      onNotice("Markdown session instructions must be smaller than 256 KB.", "error");
      return;
    }
    setFileName(file.name.replace(/\.(md|markdown|txt)$/i, "") || "task-instructions");
    void file.text().then((content) => set("draft", content)).catch(() => onNotice("The Markdown file could not be read.", "error"));
  }

  async function saveMarkdownFile() {
    setSavingFile(true);
    const saved = await onSaveMarkdown(fileName || draft.title || "task-instructions", draft.draft);
    setSavingFile(false);
    if (saved) onNotice("Instructions saved to the task library and kept in this session draft.", "success");
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profile || !selectedProvider) {
      onNotice("Add a model connection and workspace before creating a session.", "error");
      return;
    }
    onCreate({ ...draft, title: draft.title.trim() || "New task", draft: draft.draft.slice(0, 256_000) });
  }

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <form ref={dialogRef} className="dialog-card session-setup-dialog" role="dialog" aria-modal="true" aria-labelledby="session-setup-title" tabIndex={-1} onSubmit={submit}>
      <div className="dialog-heading"><span className="dialog-symbol"><Icon name="plus" size={18} /></span><div><h2 id="session-setup-title">Configure a new session</h2><p>Choose the workspace, agents, model, instructions, and run behavior.</p></div><button type="button" className="icon-button" aria-label="Close session setup" onClick={onClose}><Icon name="close" size={16} /></button></div>
      <div className="dialog-body session-setup-body">
        <div className="form-row">
          <label className="form-field"><span>Session name</span><input autoFocus value={draft.title} onChange={(event) => set("title", event.target.value)} maxLength={80} required /></label>
          <label className="form-field"><span>Workspace</span><select value={profile?.id ?? ""} onChange={(event) => changeWorkspace(event.target.value)} required>{workspaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        </div>

        <section className="session-setup-section" aria-labelledby="session-agent-heading">
          <div className="session-setup-section-heading"><div><h3 id="session-agent-heading">Assigned agents</h3><p>Only agents assigned to {profile?.name ?? "this workspace"} are available.</p></div><span className="section-count">{draft.agentIds.length} selected</span></div>
          {assignedAgents.length ? <div className="session-agent-grid">{assignedAgents.map((agent) => {
            const checked = draft.agentIds.includes(agent.id);
            return <label key={agent.id} className={`session-agent-option${checked ? " selected" : ""}${!agent.active ? " unavailable" : ""}`}>
              <input type="checkbox" checked={checked} disabled={!agent.active && !checked} onChange={(event) => toggleAgent(agent.id, event.target.checked)} aria-label={`Assign ${agent.name} to this session`} />
              <AgentAvatar agent={agent} size="small" working={agent.status === "thinking" || agent.status === "working"} />
              <span><strong>{agent.name}</strong><small>{agent.active ? agent.role : "Inactive · enable in Agent squad"}</small></span>
              <span className={`status-dot status-${agent.status}`} />
            </label>;
          })}</div> : <div className="setup-empty-note">No agents are assigned to this workspace. Configure it from the workspace selector to add agent profiles.</div>}
        </section>

        <div className="form-row session-model-row">
          <label className="form-field"><span>Model provider</span><select value={selectedProvider?.id ?? ""} onChange={(event) => { set("providerId", event.target.value); set("model", ""); }} required>{providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}</select></label>
          <label className="form-field"><span>Model ID <small className="field-optional">optional override</small></span><input value={draft.model} onChange={(event) => set("model", event.target.value)} placeholder={selectedProvider?.model || "Provider default"} spellCheck={false} /></label>
        </div>
        <div className={`session-provider-readiness${readyProviderIds.includes(selectedProvider?.id ?? "") ? " ready" : ""}`} role="status"><span className="connection-dot" /><span>{readyProviderIds.includes(selectedProvider?.id ?? "") ? `${selectedProvider?.name} passed a live model test in this tab.` : "This provider needs a successful live test before the session can run."}</span></div>

        <div className="session-mode-field"><span className="field-label">Run mode</span><ModeSwitch value={draft.mode} onChange={(mode) => set("mode", mode)} /></div>
        <label className="form-field prompt-field"><span>Session system instructions <small className="field-optional">added to workspace instructions</small></span><textarea value={draft.systemPrompt} onChange={(event) => set("systemPrompt", event.target.value)} rows={4} maxLength={12_000} placeholder="Set session-specific goals, context, or response rules." spellCheck={false} /></label>

        <section className="session-setup-section task-instructions-section" aria-labelledby="session-instructions-heading">
          <div className="session-setup-section-heading"><div><h3 id="session-instructions-heading">Task instructions</h3><p>Paste a brief or load an existing Markdown file. It stays as a resumable session draft.</p></div></div>
          <div className="session-task-import-row"><label className="form-field"><span>Task file name</span><input value={fileName} onChange={(event) => setFileName(event.target.value)} maxLength={100} /></label><input ref={importInput} className="visually-hidden" type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" aria-label="Import task instructions from Markdown" onChange={importMarkdown} /><button type="button" className="button-secondary" onClick={() => importInput.current?.click()}><Icon name="upload" size={14} /> Import .md</button><button type="button" className="button-secondary" disabled={savingFile || !draft.draft.trim()} onClick={() => void saveMarkdownFile()}>{savingFile ? <span className="button-spinner dark" /> : <Icon name="save" size={14} />}{savingFile ? "Saving" : "Save .md"}</button></div>
          <label className="form-field"><span>Markdown prompt</span><textarea className="session-task-textarea" value={draft.draft} onChange={(event) => set("draft", event.target.value)} maxLength={256_000} placeholder="# Task instructions&#10;&#10;Describe the work for this session…" spellCheck={false} /></label>
        </section>

        <label className="session-tools-option"><input type="checkbox" checked={draft.toolsEnabled} onChange={(event) => set("toolsEnabled", event.target.checked)} /><span className="session-tools-copy"><strong>Allow browser and computer tools</strong><small>Every Chromium or PowerShell action still pauses for your approval.</small></span><span className="switch-track" aria-hidden="true" /></label>
        <div className="dialog-note"><Icon name="lock" size={14} /><span>Session settings and drafts save to local SQLite. Provider API keys remain in this browser tab and are never stored in the database.</span></div>
      </div>
      <div className="dialog-footer"><button type="button" className="button-secondary" onClick={onClose}>Cancel</button><button type="submit" className="button-primary"><Icon name="play" size={14} /> Create session</button></div>
    </form>
  </div>;
}

function WorkspaceDialog({ profile, providers, agents, onClose, onSave, onNotice }: {
  profile?: WorkspaceProfile;
  providers: ProviderConfig[];
  agents: Agent[];
  onClose: () => void;
  onSave: (profile: WorkspaceProfile) => void;
  onNotice: (text: string, level?: Toast["level"]) => void;
}) {
  const [draft, setDraft] = useState<WorkspaceProfile>(() => profile ?? {
    id: makeId("workspace"),
    name: "",
    description: "",
    avatarUrl: "/agents/nexus-logo.jpg",
    systemPrompt: "",
    defaultProviderId: providers[0]?.id ?? "",
    defaultMode: "parallel",
    agentIds: agents.filter((agent) => agent.active).map((agent) => agent.id),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    isDefault: false,
  });
  const dialogRef = useRef<HTMLFormElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  useDialogFocusTrap(dialogRef, onClose);
  useEffect(() => { if (profile) setDraft(profile); }, [profile?.id]);

  function set<K extends keyof WorkspaceProfile>(key: K, value: WorkspaceProfile[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function importAvatar(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      onNotice("Choose a PNG, JPEG, or WebP workspace image.", "error");
      return;
    }
    if (file.size > 400_000) {
      onNotice("Workspace profile images must be smaller than 400 KB.", "error");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => set("avatarUrl", String(reader.result ?? "/agents/nexus-logo.jpg"));
    reader.onerror = () => onNotice("The workspace image could not be read.", "error");
    reader.readAsDataURL(file);
  }

  function toggleWorkspaceAgent(agentId: string, checked: boolean) {
    setDraft((current) => ({
      ...current,
      agentIds: checked ? [...new Set([...current.agentIds, agentId])] : current.agentIds.filter((id) => id !== agentId),
    }));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft.name.trim().length < 2) {
      onNotice("Workspace names need at least two characters.", "error");
      return;
    }
    if (!providers.some((provider) => provider.id === draft.defaultProviderId)) {
      onNotice("Choose an available default model connection.", "error");
      return;
    }
    onSave({ ...draft, name: draft.name.trim(), description: draft.description.trim(), updatedAt: Date.now() });
  }

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <form ref={dialogRef} className="dialog-card workspace-setup-dialog" role="dialog" aria-modal="true" aria-labelledby="workspace-setup-title" tabIndex={-1} onSubmit={submit}>
      <div className="dialog-heading"><span className="dialog-symbol"><Icon name="grid" size={18} /></span><div><h2 id="workspace-setup-title">{profile ? "Configure workspace" : "Create workspace"}</h2><p>Set its identity, default instructions, model, and agent roster.</p></div><button type="button" className="icon-button" aria-label="Close workspace settings" onClick={onClose}><Icon name="close" size={16} /></button></div>
      <div className="dialog-body workspace-setup-body">
        <div className="workspace-profile-preview"><WorkspaceAvatar profile={draft} size="large" /><div><strong>{draft.name || "New workspace"}</strong><span>{draft.description || "A separate place for a team or project."}</span></div><input ref={imageInput} className="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp" aria-label="Upload workspace profile image" onChange={importAvatar} /><div className="workspace-avatar-actions"><button type="button" className="text-action" onClick={() => imageInput.current?.click()}><Icon name="upload" size={13} /> Upload image</button><button type="button" className="text-action" onClick={() => set("avatarUrl", "/agents/nexus-logo.jpg")}>Use Nexus logo</button></div></div>
        <div className="form-row"><label className="form-field"><span>Workspace name</span><input autoFocus value={draft.name} onChange={(event) => set("name", event.target.value)} maxLength={80} placeholder="Product research" required /></label><label className="form-field"><span>Default model provider</span><select value={draft.defaultProviderId} onChange={(event) => set("defaultProviderId", event.target.value)} required>{providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name} · {provider.model || "No model set"}</option>)}</select></label></div>
        <label className="form-field"><span>Description</span><input value={draft.description} onChange={(event) => set("description", event.target.value)} maxLength={500} placeholder="What this workspace is for" /></label>
        <label className="form-field prompt-field"><span>Workspace system prompt</span><textarea value={draft.systemPrompt} onChange={(event) => set("systemPrompt", event.target.value)} rows={6} maxLength={12_000} placeholder="Give every session in this workspace shared context, goals, and boundaries." spellCheck={false} /></label>
        <div className="form-field"><span>Default run mode</span><ModeSwitch value={draft.defaultMode} onChange={(mode) => set("defaultMode", mode)} /></div>
        <section className="session-setup-section" aria-labelledby="workspace-agent-heading">
          <div className="session-setup-section-heading"><div><h3 id="workspace-agent-heading">Assign agent profiles</h3><p>These profiles become available to sessions in this workspace.</p></div><span className="section-count">{draft.agentIds.length} assigned</span></div>
          <div className="workspace-agent-grid">{agents.map((agent) => <label key={agent.id} className={`workspace-agent-option${draft.agentIds.includes(agent.id) ? " selected" : ""}`}><input type="checkbox" checked={draft.agentIds.includes(agent.id)} onChange={(event) => toggleWorkspaceAgent(agent.id, event.target.checked)} aria-label={`${draft.agentIds.includes(agent.id) ? "Remove" : "Assign"} ${agent.name} ${draft.agentIds.includes(agent.id) ? "from" : "to"} this workspace`} /><AgentAvatar agent={agent} size="small" /><span><strong>{agent.name}</strong><small>{agent.role}{agent.active ? " · Active" : " · Inactive"}</small></span></label>)}</div>
        </section>
        <div className="dialog-note"><Icon name="lock" size={14} /><span>Workspace profile, avatar, agent assignments, and prompts are persisted in the local SQLite database. This installation does not sync across devices.</span></div>
      </div>
      <div className="dialog-footer"><button type="button" className="button-secondary" onClick={onClose}>Cancel</button><button type="submit" className="button-primary"><Icon name="save" size={14} /> {profile ? "Save workspace" : "Create and switch"}</button></div>
    </form>
  </div>;
}

function AgentLaunchDialog({ agents, assignedAgentIds, initialAgentId, providers, apiKeys, busyProviderId, isProviderReady, onKey, onTestProvider, onClose, onLaunch, onNotice }: {
  agents: Agent[];
  assignedAgentIds: string[];
  initialAgentId: string;
  providers: ProviderConfig[];
  apiKeys: Record<string, string>;
  busyProviderId: string | null;
  isProviderReady: (providerId: string, model?: string) => boolean;
  onKey: (providerId: string, key: string) => void;
  onTestProvider: (providerId: string, model?: string) => Promise<boolean>;
  onClose: () => void;
  onLaunch: (setup: AgentLaunchSetup, onProgress: (agentId: string, content: string) => void) => Promise<RunResult>;
  onNotice: (text: string, level?: Toast["level"]) => void;
}) {
  const firstAgent = agents.find((agent) => !assignedAgentIds.includes(agent.id)) ?? agents.find((agent) => agent.id === initialAgentId) ?? agents[0];
  const defaultProvider = providers[0];
  const blankAgent: Agent = {
    id: "agent-draft",
    name: "NEW AGENT",
    role: "Task specialist",
    color: "#3b82f6",
    avatar: 0,
    model: "",
    providerId: defaultProvider?.id ?? "",
    prompt: DEFAULT_AGENT_PROMPT,
    active: false,
    muted: false,
    solo: false,
    status: "idle",
    progress: 0,
  };
  const [selectedAgentId, setSelectedAgentId] = useState(firstAgent?.id ?? "");
  const [draft, setDraft] = useState<Agent>(firstAgent ? { ...firstAgent } : blankAgent);
  const [isNew, setIsNew] = useState(false);
  const [task, setTask] = useState("");
  const [toolsEnabled, setToolsEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [liveOutput, setLiveOutput] = useState("");
  const [formError, setFormError] = useState("");
  const [keyVisible, setKeyVisible] = useState(false);
  const imageInput = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLFormElement>(null);
  const selectedProvider = providers.find((provider) => provider.id === draft.providerId) ?? defaultProvider;
  const selectedModel = draft.model.trim() || selectedProvider?.model || "";
  const providerReady = Boolean(selectedProvider && isProviderReady(selectedProvider.id, selectedModel));
  const hasCredential = Boolean(selectedProvider && (apiKeys[selectedProvider.id]?.trim() || selectedProvider.preset === "local" || isLoopbackEndpoint(selectedProvider.baseUrl)));
  const assignedAgents = agents.filter((agent) => assignedAgentIds.includes(agent.id));
  const availableAgents = agents.filter((agent) => !assignedAgentIds.includes(agent.id));

  useDialogFocusTrap(dialogRef, () => { if (!busy) onClose(); });

  function chooseAgent(agent: Agent) {
    if (busy) return;
    setIsNew(false);
    setSelectedAgentId(agent.id);
    setDraft({ ...agent });
    setFormError("");
    setLiveOutput("");
  }

  function createCustomAgent() {
    if (busy) return;
    const newAgent: Agent = {
      ...blankAgent,
      id: makeId("agent"),
      name: "NEW AGENT",
      providerId: selectedProvider?.id ?? defaultProvider?.id ?? "",
      color: "#3b82f6",
      avatar: Math.floor(Math.random() * 9),
    };
    setDraft(newAgent);
    setSelectedAgentId(newAgent.id);
    setIsNew(true);
    setFormError("");
    setLiveOutput("");
  }

  function set<K extends keyof Agent>(key: K, value: Agent[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function importImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) { onNotice("Choose an image file.", "error"); return; }
    if (file.size > 400_000) { onNotice("Agent images must be smaller than 400 KB.", "error"); return; }
    const reader = new FileReader();
    reader.onload = () => set("avatarUrl", String(reader.result ?? ""));
    reader.onerror = () => onNotice("The image could not be read.", "error");
    reader.readAsDataURL(file);
    event.currentTarget.value = "";
  }

  async function testSelectedProvider() {
    if (!selectedProvider) return;
    if (!hasCredential) {
      setFormError("Add an API key before testing this provider. The key stays in this browser tab.");
      return;
    }
    setFormError("");
    const verified = await onTestProvider(selectedProvider.id, selectedModel);
    if (!verified) setFormError("The live provider test failed. Check the key, endpoint, and model ID, then retry.");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (draft.name.trim().length < 2 || !draft.role.trim()) { setFormError("Add an agent name and role."); return; }
    if (!task.trim()) { setFormError("Enter a task for this agent to run."); return; }
    if (!selectedProvider) { setFormError("Add a model connection before launching an agent."); return; }
    if (!providerReady) { setFormError("Test this exact provider and model before launching the task."); return; }

    setBusy(true);
    setFormError("");
    setLiveOutput("");
    try {
      const result = await onLaunch({
        agent: { ...draft, providerId: selectedProvider.id, model: draft.model.trim(), prompt: draft.prompt.trim() || DEFAULT_AGENT_PROMPT },
        isNew,
        task: task.trim(),
        providerId: selectedProvider.id,
        model: draft.model.trim(),
        systemPrompt: draft.prompt.trim() || DEFAULT_AGENT_PROMPT,
        toolsEnabled,
      }, (_agentId, content) => setLiveOutput(content));
      if (result.status === "succeeded") onClose();
      else if (result.status === "partial") setFormError("The agent returned a partial result. Check the conversation and SQLite action history.");
      else if (result.status === "cancelled") setFormError("The request was stopped. Check the conversation and Action history for the last saved output.");
      else setFormError("The profile and task session were saved, but the model request did not finish or its status could not be saved. Check SQLite health and Action history before retrying.");
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "The agent task could not be started.");
    } finally {
      setBusy(false);
    }
  }

  function closeIfIdle() {
    if (!busy) onClose();
  }

  return <div className="modal-backdrop agent-launch-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closeIfIdle(); }}>
    <form ref={dialogRef} className="dialog-card agent-launch-dialog" role="dialog" aria-modal="true" aria-labelledby="agent-launch-title" tabIndex={-1} onSubmit={submit}>
      <div className="dialog-heading"><span className="dialog-symbol"><Icon name="bot" size={18} /></span><div><h2 id="agent-launch-title">Add an agent and assign a task</h2><p>Choose a saved profile or create one, set its instructions, then launch a real model request.</p></div><button type="button" className="icon-button" aria-label="Close agent setup" disabled={busy} onClick={closeIfIdle}><Icon name="close" size={16} /></button></div>
      <div className="agent-launch-body">
        <aside className="agent-launch-roster" aria-label="Agent roster">
          <div className="agent-launch-roster-heading"><div><p className="eyebrow">This workspace</p><strong>Added agents <span>{assignedAgents.length}</span></strong></div></div>
          <div className="agent-launch-roster-list">{assignedAgents.length ? assignedAgents.map((agent) => <button type="button" key={agent.id} className={`agent-launch-roster-item${selectedAgentId === agent.id ? " selected" : ""}`} onClick={() => chooseAgent(agent)} disabled={busy}><AgentAvatar agent={agent} size="small" /><span><strong>{agent.name}</strong><small>{agent.role}</small></span><span className={`agent-launch-state${agent.active ? " active" : ""}`}>{agent.active ? "Ready" : "Paused"}</span></button>) : <div className="agent-launch-empty">No agent profiles have been assigned here yet.</div>}</div>
          <div className="agent-launch-roster-heading available"><div><p className="eyebrow">Agent library</p><strong>Available to add <span>{availableAgents.length}</span></strong></div></div>
          <div className="agent-launch-roster-list available-list">{availableAgents.length ? availableAgents.map((agent) => <button type="button" key={agent.id} className={`agent-launch-roster-item${selectedAgentId === agent.id ? " selected" : ""}`} onClick={() => chooseAgent(agent)} disabled={busy}><AgentAvatar agent={agent} size="small" /><span><strong>{agent.name}</strong><small>{agent.role}</small></span><span className="agent-launch-state">Add</span></button>) : <div className="agent-launch-empty">All saved profiles are already assigned.</div>}</div>
          <button type="button" className="agent-launch-create" onClick={createCustomAgent} disabled={busy}><Icon name="plus" size={14} /><span>Create a custom agent</span></button>
          {isNew && <div className="agent-launch-new-badge"><Icon name="sparkle" size={13} />New custom profile</div>}
        </aside>

        <div className="agent-launch-editor">
          <div className="agent-launch-profile-preview" style={{ "--agent-color": draft.color } as CSSProperties}><AgentAvatar agent={draft} size="large" /><div><strong>{draft.name || "New agent"}</strong><span>{draft.role || "Task specialist"}</span></div><label className="color-picker-label">Accent<input type="color" value={draft.color} onChange={(event) => set("color", event.target.value)} aria-label="Agent accent color" disabled={busy} /></label></div>
          <div className="form-row"><label className="form-field"><span>Agent name</span><input value={draft.name} onChange={(event) => set("name", event.target.value.toUpperCase().slice(0, 24))} maxLength={24} disabled={busy} /></label><label className="form-field"><span>Role</span><input value={draft.role} onChange={(event) => set("role", event.target.value)} maxLength={48} disabled={busy} /></label></div>
          <div className="avatar-picker-heading"><span>Profile image</span><div><input ref={imageInput} className="visually-hidden" type="file" aria-label="Upload a custom agent image" accept="image/*" onChange={importImage} /><button type="button" className="text-action" onClick={() => imageInput.current?.click()} disabled={busy}><Icon name="upload" size={13} /> Upload image</button>{draft.avatarUrl && <button type="button" className="text-action" onClick={() => set("avatarUrl", undefined)} disabled={busy}>Use character</button>}</div></div>
          <div className="avatar-picker agent-launch-avatar-picker">{Array.from({ length: 9 }, (_, index) => <button type="button" aria-label={`Choose agent character ${index + 1}`} aria-pressed={draft.avatar === index && !draft.avatarUrl} className={`avatar-choice${draft.avatar === index && !draft.avatarUrl ? " active" : ""}`} key={index} onClick={() => { set("avatar", index); set("avatarUrl", undefined); }} disabled={busy}><AgentAvatar agent={{ ...draft, avatar: index, avatarUrl: undefined }} size="small" /></button>)}</div>
          <div className="form-row"><label className="form-field"><span>Model provider</span><select value={selectedProvider?.id ?? ""} onChange={(event) => setDraft((current) => ({ ...current, providerId: event.target.value, model: "" }))} disabled={busy}>{providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}</select></label><label className="form-field"><span>Model ID <small className="field-optional">empty uses provider default</small></span><input value={draft.model} onChange={(event) => set("model", event.target.value)} placeholder={selectedProvider?.model ?? "Choose a model"} spellCheck={false} disabled={busy} /></label></div>
          {selectedProvider && <div className="agent-launch-connection">
            <label className="form-field"><span>API key <small className="field-optional">held in tab memory</small></span><span className="secret-input"><input type={keyVisible ? "text" : "password"} autoComplete="new-password" value={apiKeys[selectedProvider.id] ?? ""} onChange={(event) => onKey(selectedProvider.id, event.target.value)} placeholder={selectedProvider.preset === "local" ? "Optional for local models" : "Paste provider API key"} disabled={busy} /><button type="button" aria-label={keyVisible ? "Hide API key" : "Show API key"} onClick={() => setKeyVisible((value) => !value)} disabled={busy}><Icon name={keyVisible ? "eyeOff" : "eye"} size={14} /></button></span></label>
            <div className="agent-launch-verify"><span className={`infra-state ${providerReady ? "good" : hasCredential ? "pending" : "bad"}`}><i />{providerReady ? "Live response verified" : hasCredential ? "Test required" : "Key required"}</span><button type="button" className="button-secondary" onClick={() => void testSelectedProvider()} disabled={busy || busyProviderId === selectedProvider.id || !hasCredential || !selectedModel}>{busyProviderId === selectedProvider.id ? <span className="button-spinner dark" /> : <Icon name="activity" size={13} />}{busyProviderId === selectedProvider.id ? "Testing model…" : "Test model"}</button></div>
          </div>}
          <label className="form-field prompt-field"><span>Default system prompt</span><textarea value={draft.prompt} onChange={(event) => set("prompt", event.target.value)} rows={5} maxLength={30_000} spellCheck={false} disabled={busy} /></label>
          <label className="form-field"><span>Task for this run</span><textarea className="agent-launch-task-input" value={task} onChange={(event) => setTask(event.target.value)} rows={4} placeholder="Describe the work this agent should do. The task and result will be saved in SQLite Action history." disabled={busy} /></label>
          <label className="session-tools-option agent-launch-tools"><input type="checkbox" checked={toolsEnabled} onChange={(event) => setToolsEnabled(event.target.checked)} disabled={busy} /><span className="session-tools-copy"><strong>Allow approved browser and computer tools</strong><small>Tool calls are recorded, and each exact action pauses for your approval.</small></span><Icon name="shield" size={15} /></label>
          {busy && <section className="agent-launch-live" aria-live="polite"><div><span className="live-dot" /><strong>Live provider response</strong><small>Streaming from {selectedProvider?.name} · saved when complete</small></div><pre>{liveOutput || "Connecting to the selected model…"}</pre></section>}
          {formError && <div className="agent-launch-error" role="alert"><Icon name="circleAlert" size={14} />{formError}</div>}
        </div>
      </div>
      <div className="dialog-footer agent-launch-footer"><div className={`agent-launch-footer-status${providerReady ? " ready" : ""}`}><i />{providerReady ? "Ready to make a real provider call" : "Verify the selected provider and model first"}</div><button type="button" className="button-secondary" onClick={closeIfIdle} disabled={busy}>Cancel</button><button type="submit" className="button-primary" disabled={busy || !providerReady || !task.trim() || !draft.name.trim() || !draft.role.trim()}>{busy ? <span className="button-spinner" /> : <Icon name="play" size={14} />}{busy ? "Running and saving…" : "Confirm & run task"}</button></div>
    </form>
  </div>;
}

function AgentDialog({ agent, providers, onClose, onSave, onNotice }: { agent: Agent; providers: ProviderConfig[]; onClose: () => void; onSave: (agent: Agent) => void; onNotice: (text: string, level?: Toast["level"]) => void }) {
  const [draft, setDraft] = useState<Agent>(agent);
  const imageInput = useRef<HTMLInputElement>(null);
  useEffect(() => setDraft(agent), [agent]);
  function set<K extends keyof Agent>(key: K, value: Agent[K]) { setDraft((current) => ({ ...current, [key]: value })); }
  function importImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) { onNotice("Choose an image file.", "error"); return; }
    if (file.size > 400_000) { onNotice("Agent images must be smaller than 400 KB.", "error"); return; }
    const reader = new FileReader();
    reader.onload = () => set("avatarUrl", String(reader.result ?? ""));
    reader.onerror = () => onNotice("The image could not be read.", "error");
    reader.readAsDataURL(file);
    event.currentTarget.value = "";
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const imageUrl = draft.avatarUrl?.trim();
    if (imageUrl && !imageUrl.startsWith("data:image/") && !/^https?:\/\//i.test(imageUrl)) {
      onNotice("Use an HTTP or HTTPS image URL.", "error");
      return;
    }
    if (draft.name.trim().length < 2 || !draft.role.trim()) { onNotice("Add an agent name and role.", "error"); return; }
    onSave({ ...draft, name: draft.name.trim(), role: draft.role.trim(), avatarUrl: imageUrl || undefined });
  }
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><form className="dialog-card agent-dialog" role="dialog" aria-modal="true" aria-labelledby="agent-dialog-title" onSubmit={save}>
    <div className="dialog-heading"><span className="dialog-symbol"><Icon name="bot" size={18} /></span><div><h2 id="agent-dialog-title">Customize agent</h2><p>{agent.name} · changes apply to this browser workspace</p></div><button type="button" className="icon-button" aria-label="Close dialog" onClick={onClose}><Icon name="close" size={16} /></button></div>
    <div className="dialog-body">
      <div className="agent-profile-row"><AgentAvatar agent={draft} size="large" /><div><strong>{draft.name || "New agent"}</strong><span>{draft.role || "Agent role"}</span></div><label className="color-picker-label">Accent<input type="color" value={draft.color} onChange={(event) => set("color", event.target.value)} aria-label="Agent accent color" /></label></div>
      <div className="form-row"><label className="form-field"><span>Agent name</span><input value={draft.name} onChange={(event) => set("name", event.target.value.toUpperCase().slice(0, 24))} maxLength={24} /></label><label className="form-field"><span>Role</span><input value={draft.role} onChange={(event) => set("role", event.target.value)} maxLength={48} /></label></div>
      <div className="avatar-picker-heading"><span>Avatar</span><div><input ref={imageInput} className="visually-hidden" type="file" aria-label="Upload custom agent avatar" accept="image/*" onChange={importImage} /><button type="button" className="text-action" onClick={() => imageInput.current?.click()}><Icon name="upload" size={13} /> Upload image</button>{draft.avatarUrl && <button type="button" className="text-action" onClick={() => set("avatarUrl", undefined)}>Use generated</button>}</div></div>
      <div className="avatar-picker">{Array.from({ length: 9 }, (_, index) => <button type="button" aria-label={`Avatar ${index + 1}`} aria-pressed={draft.avatar === index && !draft.avatarUrl} className={`avatar-choice${draft.avatar === index && !draft.avatarUrl ? " active" : ""}`} key={index} onClick={() => { set("avatar", index); set("avatarUrl", undefined); }}><AgentAvatar agent={{ ...draft, avatar: index, avatarUrl: undefined }} size="medium" /></button>)}</div>
      <label className="form-field"><span>Image URL <small className="field-optional">optional</small></span><input value={draft.avatarUrl?.startsWith("data:") ? "Uploaded image" : draft.avatarUrl ?? ""} onChange={(event) => set("avatarUrl", event.target.value)} placeholder="https://example.com/agent.png" /></label>
      <div className="form-row"><label className="form-field"><span>Model provider</span><select value={draft.providerId} onChange={(event) => set("providerId", event.target.value)}>{providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}</select></label><label className="form-field"><span>Model override <small className="field-optional">optional</small></span><input value={draft.model} onChange={(event) => set("model", event.target.value)} placeholder="Use provider default" spellCheck={false} /></label></div>
      <label className="form-field prompt-field"><span>System prompt</span><textarea value={draft.prompt} onChange={(event) => set("prompt", event.target.value)} rows={6} spellCheck={false} /></label>
      <div className="dialog-note"><Icon name="shield" size={14} /><span>Prompts shape responses. Local PowerShell and Chromium actions still pause for your approval.</span></div>
    </div>
    <div className="dialog-footer"><button type="button" className="button-secondary" onClick={onClose}>Cancel</button><button type="submit" className="button-primary"><Icon name="save" size={14} /> Save &amp; propagate</button></div>
  </form></div>;
}

function PermissionDialog({ request, onApprove, onDeny }: { request: PermissionRequest; onApprove: () => void; onDeny: () => void }) {
  const command = typeof request.args.command === "string" ? request.args.command : "";
  const directory = typeof request.args.working_directory === "string" ? request.args.working_directory : "Workspace root";
  const url = typeof request.args.url === "string" ? request.args.url : "";
  const selector = typeof request.args.selector === "string" ? request.args.selector : "";
  const detail = request.toolName === "run_powershell"
    ? `PowerShell · ${directory}`
    : request.toolName === "open_chromium" || request.toolName === "browser_navigate"
      ? `Visible Chromium · ${url}`
      : request.toolName === "browser_click"
        ? `CSS selector · ${selector}`
        : request.toolName === "browser_type"
          ? `CSS selector · ${selector}\nText · ${String(request.args.text ?? "")}`
          : request.toolName === "browser_press_key"
            ? `Key · ${String(request.args.key ?? "")}`
            : "Current visible Chromium page";
  const isHostAction = request.toolName === "run_powershell";
  return <div className="modal-backdrop permission-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onDeny(); }}><section className="dialog-card permission-dialog" role="dialog" aria-modal="true" aria-labelledby="permission-title">
    <div className="dialog-heading"><span className="dialog-symbol"><Icon name="shield" size={18} /></span><div><h2 id="permission-title">Approve this action?</h2><p>{request.agentName} requested {agentToolLabels[request.toolName].toLowerCase()}.</p></div></div>
    <div className="dialog-body permission-body">
      <div className="permission-callout"><Icon name={isHostAction ? "terminal" : "globe"} size={15} /><span>{isHostAction ? "Runs on this computer as your current Windows user." : "Controls the visible Chromium session on this computer."} This approval covers one action only.</span></div>
      <div className="permission-detail-label">Requested action</div>
      {command ? <><div className="permission-context">{detail}</div><pre className="permission-code">{command}</pre></> : <pre className="permission-code permission-arguments">{detail}</pre>}
      <div className="dialog-note"><Icon name="shield" size={14} /><span>Review the exact action before approving. You can stop the run at any time.</span></div>
    </div>
    <div className="dialog-footer permission-footer"><button type="button" className="button-secondary" onClick={onDeny}>Deny</button><button type="button" className="button-primary" onClick={onApprove}><Icon name="check" size={14} /> Approve once</button></div>
  </section></div>;
}

function TaskDialog({ onClose, onSave, onSaveAndRun, onAttach }: { onClose: () => void; onSave: (name: string, content: string) => Promise<boolean>; onSaveAndRun: (name: string, content: string) => Promise<void>; onAttach: (name: string, content: string) => void }) {
  const [name, setName] = useState("task-instructions");
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);
  function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 256_000) { setContent(""); return; }
    setName(file.name.replace(/\.(md|markdown|txt)$/i, ""));
    void file.text().then(setContent);
    event.currentTarget.value = "";
  }
  async function save() {
    setBusy(true);
    const saved = await onSave(name, content);
    setBusy(false);
    if (saved) onClose();
  }
  async function saveAndRun() {
    setBusy(true);
    await onSaveAndRun(name, content);
    setBusy(false);
  }
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}><div className="dialog-card task-dialog" role="dialog" aria-modal="true" aria-labelledby="task-dialog-title">
    <div className="dialog-heading"><span className="dialog-symbol"><Icon name="fileText" size={18} /></span><div><h2 id="task-dialog-title">Task instructions</h2><p>Paste Markdown or import a local .md file.</p></div><button type="button" className="icon-button" aria-label="Close dialog" disabled={busy} onClick={onClose}><Icon name="close" size={16} /></button></div>
    <div className="dialog-body"><div className="task-import-row"><label className="form-field"><span>File name</span><input value={name} onChange={(event) => setName(event.target.value)} placeholder="task-instructions" /></label><input ref={importInput} type="file" className="visually-hidden" aria-label="Import Markdown task instructions" accept=".md,.markdown,.txt,text/markdown,text/plain" onChange={importFile} /><button type="button" className="button-secondary import-button" onClick={() => importInput.current?.click()}><Icon name="upload" size={14} /> Import file</button></div><label className="form-field"><span>Markdown content</span><textarea className="task-content-input" value={content} onChange={(event) => setContent(event.target.value)} placeholder="# Task instructions&#10;&#10;Paste the work you want the agents to run…" spellCheck={false} /></label><div className="dialog-note"><Icon name="shield" size={14} /><span>Save &amp; run sends this Markdown to the active squad. Commands and browser actions require one-time approval. The file is saved in <code>data/agent-tasks/</code>.</span></div></div>
    <div className="dialog-footer task-dialog-footer"><div className="task-secondary-actions"><button type="button" className="button-secondary" disabled={busy || !content.trim()} onClick={() => onAttach(name || "task-instructions", content)}>Attach to chat</button><button type="button" className="text-action" disabled={busy || !content.trim()} onClick={() => void save()}>Save only</button></div><button type="button" className="button-primary" disabled={busy || !content.trim()} onClick={() => void saveAndRun()}>{busy ? <span className="button-spinner" /> : <Icon name="play" size={14} />}{busy ? "Saving task…" : "Save & run with squad"}</button></div>
  </div></div>;
}
