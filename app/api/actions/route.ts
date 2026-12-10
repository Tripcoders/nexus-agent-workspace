import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import type { AgentActionRecord, AgentActionStatus, AgentActionType } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ACTION_TYPES = new Set<AgentActionType>(["model_call", "tool_action", "provider_test"]);
const ACTION_STATUSES = new Set<AgentActionStatus>(["awaiting_approval", "running", "succeeded", "failed", "cancelled", "denied"]);
const FINAL_STATUSES = new Set<AgentActionStatus>(["succeeded", "failed", "cancelled", "denied"]);
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;

type ActionRow = {
  id: string;
  actionType: string;
  status: string;
  workspaceId: string | null;
  workspaceName: string;
  sessionId: string | null;
  sessionTitle: string;
  agentId: string | null;
  agentName: string;
  providerId: string | null;
  providerName: string;
  model: string;
  input: string;
  systemPrompt: string;
  result: string;
  error: string;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
};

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

function jsonNoStore(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

function stringField(body: Record<string, unknown>, key: string, maxLength: number, required = false) {
  const value = body[key];
  if (value === undefined || value === null) {
    if (required) throw new Error(`${key} is required.`);
    return "";
  }
  if (typeof value !== "string" || value.length > maxLength) throw new Error(`${key} must be text under ${maxLength} characters.`);
  return value;
}

function optionalId(body: Record<string, unknown>, key: string) {
  const value = body[key];
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 140 || !/^[a-z0-9:_-]+$/i.test(value)) throw new Error(`${key} is not a valid record ID.`);
  return value;
}

function preview(value: string, length = 260) {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > length ? `${normalized.slice(0, length)}…` : normalized;
}

function toSummary(row: ActionRow): AgentActionRecord {
  return {
    id: row.id,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt,
    actionType: row.actionType as AgentActionType,
    status: row.status as AgentActionStatus,
    workspaceId: row.workspaceId,
    workspaceName: row.workspaceName,
    sessionId: row.sessionId,
    sessionTitle: row.sessionTitle,
    agentId: row.agentId,
    agentName: row.agentName,
    providerId: row.providerId,
    providerName: row.providerName,
    model: row.model,
    inputPreview: preview(row.input),
    resultPreview: preview(row.result),
    errorPreview: preview(row.error),
  };
}

function toDetail(row: ActionRow): AgentActionRecord {
  return { ...toSummary(row), input: row.input, systemPrompt: row.systemPrompt, result: row.result, error: row.error };
}

async function readBody(request: NextRequest): Promise<Record<string, unknown> | null> {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MAX_REQUEST_BYTES) return null;
  const raw = await request.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_REQUEST_BYTES) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  if (!sameOrigin(request)) return jsonNoStore({ error: "Cross-origin requests are not accepted." }, 403);
  try {
    const id = request.nextUrl.searchParams.get("id");
    if (id) {
      const action = await prisma.agentAction.findUnique({ where: { id } });
      if (!action) return jsonNoStore({ error: "Action record not found." }, 404);
      return jsonNoStore({ action: toDetail(action) });
    }

    const requestedLimit = Number(request.nextUrl.searchParams.get("limit") ?? 50);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(100, Math.floor(requestedLimit))) : 50;
    const requestedOffset = Number(request.nextUrl.searchParams.get("offset") ?? 0);
    const offset = Number.isFinite(requestedOffset) ? Math.max(0, Math.floor(requestedOffset)) : 0;
    const [records, total] = await Promise.all([
      prisma.agentAction.findMany({ orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit, skip: offset }),
      prisma.agentAction.count(),
    ]);
    return jsonNoStore({ actions: records.map(toSummary), total, limit, offset });
  } catch (error) {
    console.error("Action history read failed.", error);
    return jsonNoStore({ error: "Action history could not be loaded from SQLite." }, 500);
  }
}

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return jsonNoStore({ error: "Cross-origin requests are not accepted." }, 403);
  const body = await readBody(request);
  if (!body) return jsonNoStore({ error: "The action request must be valid JSON under 2 MB." }, 400);

  try {
    const actionType = stringField(body, "actionType", 40, true) as AgentActionType;
    const status = (stringField(body, "status", 40) || "running") as AgentActionStatus;
    if (!ACTION_TYPES.has(actionType)) return jsonNoStore({ error: "Unsupported action type." }, 400);
    if (!ACTION_STATUSES.has(status) || ["succeeded", "failed", "cancelled"].includes(status)) return jsonNoStore({ error: "An action must start in a pending or active state." }, 400);

    const workspaceId = optionalId(body, "workspaceId");
    const sessionId = optionalId(body, "sessionId");
    const agentId = optionalId(body, "agentId");
    const providerId = optionalId(body, "providerId");
    const [workspace, session, agent, provider] = await Promise.all([
      workspaceId ? prisma.workspace.findUnique({ where: { id: workspaceId } }) : null,
      sessionId ? prisma.chatSession.findUnique({ where: { id: sessionId } }) : null,
      agentId ? prisma.agent.findUnique({ where: { id: agentId } }) : null,
      providerId ? prisma.providerConfig.findUnique({ where: { id: providerId } }) : null,
    ]);
    if (workspaceId && !workspace) return jsonNoStore({ error: "The selected workspace is not stored in SQLite." }, 400);
    if (sessionId && !session) return jsonNoStore({ error: "The selected session is not stored in SQLite." }, 400);
    if (agentId && !agent) return jsonNoStore({ error: "The selected agent is not stored in SQLite." }, 400);
    if (providerId && !provider) return jsonNoStore({ error: "The selected provider is not stored in SQLite." }, 400);

    const now = Date.now();
    const row = await prisma.agentAction.create({
      data: {
        id: optionalId(body, "id") ?? `action-${randomUUID()}`,
        actionType,
        status,
        workspaceId,
        workspaceName: stringField(body, "workspaceName", 160) || workspace?.name || "",
        sessionId,
        sessionTitle: stringField(body, "sessionTitle", 240) || session?.title || "",
        agentId,
        agentName: stringField(body, "agentName", 120) || agent?.name || "",
        providerId,
        providerName: stringField(body, "providerName", 160) || provider?.name || "",
        model: stringField(body, "model", 300),
        input: stringField(body, "input", 300_000, true),
        systemPrompt: stringField(body, "systemPrompt", 30_000),
        result: "",
        error: "",
        createdAt: now,
        updatedAt: now,
        completedAt: status === "denied" ? now : null,
      },
    });
    return jsonNoStore({ action: toDetail(row) }, 201);
  } catch (error) {
    if (error instanceof Error && !error.message.includes("Unique constraint")) return jsonNoStore({ error: error.message }, 400);
    console.error("Action history write failed.", error);
    return jsonNoStore({ error: "The action could not be recorded in SQLite." }, 500);
  }
}

export async function PATCH(request: NextRequest) {
  if (!sameOrigin(request)) return jsonNoStore({ error: "Cross-origin requests are not accepted." }, 403);
  const id = request.nextUrl.searchParams.get("id");
  if (!id) return jsonNoStore({ error: "An action ID is required." }, 400);
  const body = await readBody(request);
  if (!body) return jsonNoStore({ error: "The action update must be valid JSON under 2 MB." }, 400);

  try {
    const current = await prisma.agentAction.findUnique({ where: { id } });
    if (!current) return jsonNoStore({ error: "Action record not found." }, 404);
    const patch: { status?: string; result?: string; error?: string; updatedAt: number; completedAt?: number | null } = { updatedAt: Date.now() };
    if (body.status !== undefined) {
      if (typeof body.status !== "string" || !ACTION_STATUSES.has(body.status as AgentActionStatus)) return jsonNoStore({ error: "Unsupported action status." }, 400);
      const nextStatus = body.status as AgentActionStatus;
      const currentStatus = current.status as AgentActionStatus;
      if (FINAL_STATUSES.has(currentStatus) && nextStatus !== currentStatus) return jsonNoStore({ error: "A completed action cannot change to a different final status." }, 409);
      patch.status = nextStatus;
      if (FINAL_STATUSES.has(nextStatus)) patch.completedAt = current.completedAt ?? Date.now();
    }
    if (body.result !== undefined) patch.result = stringField(body, "result", 500_000);
    if (body.error !== undefined) patch.error = stringField(body, "error", 20_000);
    if (Object.keys(patch).length === 1) return jsonNoStore({ error: "No supported action fields were supplied." }, 400);
    const row = await prisma.agentAction.update({ where: { id }, data: patch });
    return jsonNoStore({ action: toSummary(row) });
  } catch (error) {
    console.error("Action history update failed.", error);
    return jsonNoStore({ error: "The action record could not be updated in SQLite." }, 500);
  }
}

export async function DELETE(request: NextRequest) {
  if (!sameOrigin(request)) return jsonNoStore({ error: "Cross-origin requests are not accepted." }, 403);
  const id = request.nextUrl.searchParams.get("id");
  if (!id) return jsonNoStore({ error: "An action ID is required." }, 400);
  try {
    const deleted = await prisma.agentAction.deleteMany({ where: { id } });
    if (!deleted.count) return jsonNoStore({ error: "Action record not found." }, 404);
    return jsonNoStore({ deleted: true, id });
  } catch (error) {
    console.error("Action history delete failed.", error);
    return jsonNoStore({ error: "The action could not be deleted from SQLite." }, 500);
  }
}
