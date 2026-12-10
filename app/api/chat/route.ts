import { NextRequest } from "next/server";
import { agentTools } from "@/lib/agent-tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type MessagePart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
type ProviderToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
type ProviderMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | MessagePart[] | null;
  tool_calls?: ProviderToolCall[];
  tool_call_id?: string;
};

function jsonError(message: string, status: number) {
  return Response.json({ error: message }, { status });
}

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

function normalizeBaseUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 500) throw new Error("Enter a valid model endpoint URL.");
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Enter a valid model endpoint URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Use an HTTP or HTTPS model endpoint.");
  if (url.username || url.password || url.search || url.hash) throw new Error("The endpoint cannot contain credentials, a query string, or a fragment.");
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${path}`;
}

function validMessages(input: unknown): input is ProviderMessage[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 80) return false;
  return input.every((message) => {
    if (!message || typeof message !== "object") return false;
    const candidate = message as Record<string, unknown>;
    const role = String(candidate.role);
    if (!["system", "user", "assistant", "tool"].includes(role)) return false;
    if (role === "tool") return typeof candidate.tool_call_id === "string" && candidate.tool_call_id.length <= 200 && typeof candidate.content === "string" && candidate.content.length <= 100_000;
    if (role === "assistant") {
      const hasText = typeof candidate.content === "string" && candidate.content.length <= 250_000;
      const hasCalls = Array.isArray(candidate.tool_calls) && candidate.tool_calls.length > 0 && candidate.tool_calls.length <= 4 && candidate.tool_calls.every((call) => {
        if (!call || typeof call !== "object") return false;
        const item = call as Record<string, unknown>;
        if (item.type !== "function" || typeof item.id !== "string" || !item.id || item.id.length > 200 || !item.function || typeof item.function !== "object") return false;
        const fn = item.function as Record<string, unknown>;
        if (typeof fn.name !== "string" || !fn.name || fn.name.length > 100 || typeof fn.arguments !== "string" || fn.arguments.length > 12_000) return false;
        try { const parsed: unknown = JSON.parse(fn.arguments); return Boolean(parsed) && typeof parsed === "object" && !Array.isArray(parsed); } catch { return false; }
      });
      if (candidate.tool_calls !== undefined && !hasCalls) return false;
      return hasText || (candidate.content === null && hasCalls);
    }
    if (typeof candidate.content === "string") return candidate.content.length <= 250_000;
    if (role === "system") return false;
    if (!Array.isArray(candidate.content) || candidate.content.length > 8) return false;
    return candidate.content.every((part) => {
      if (!part || typeof part !== "object") return false;
      const item = part as Record<string, unknown>;
      if (item.type === "text") return typeof item.text === "string" && item.text.length <= 250_000;
      if (item.type !== "image_url" || !item.image_url || typeof item.image_url !== "object") return false;
      const url = (item.image_url as Record<string, unknown>).url;
      return typeof url === "string" && url.length <= 4_500_000 && /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(url);
    });
  });
}

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return jsonError("Cross-origin requests are not accepted.", 403);
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > 5_000_000) return jsonError("The request is too large. Keep image attachments under 3 MB.", 413);

  let payload: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 5_000_000) return jsonError("The request is too large. Keep image attachments under 3 MB.", 413);
    payload = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return jsonError("The request body must be valid JSON.", 400);
  }

  let baseUrl: string;
  try {
    baseUrl = normalizeBaseUrl(payload.baseUrl);
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "Enter a valid model endpoint URL.", 400);
  }

  const model = typeof payload.model === "string" ? payload.model.trim() : "";
  const apiKey = typeof payload.apiKey === "string" ? payload.apiKey.trim() : "";
  const systemPrompt = typeof payload.systemPrompt === "string" ? payload.systemPrompt.trim() : "";
  const enableTools = payload.enableTools === true;
  const maxTokens = payload.maxTokens;
  if (!model || model.length > 300) return jsonError("Enter a model ID in the connection settings.", 400);
  if (apiKey.length > 4096) return jsonError("The API key is too long.", 400);
  if (maxTokens !== undefined && (typeof maxTokens !== "number" || !Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 2048)) {
    return jsonError("The response token limit must be a whole number between 1 and 2048.", 400);
  }
  if (!validMessages(payload.messages)) return jsonError("The conversation is empty or contains an unsupported message.", 400);

  const messages: ProviderMessage[] = [];
  if (systemPrompt) messages.push({ role: "system", content: systemPrompt.slice(0, 18_000) });
  messages.push(...payload.messages);

  try {
    const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "text/event-stream, application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const origin = request.headers.get("origin");
    if (origin) {
      headers["HTTP-Referer"] = origin;
      headers["X-Title"] = "Nexus Agent Workspace";
    }

    const upstream = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        ...(typeof maxTokens === "number" ? { max_tokens: maxTokens } : {}),
        ...(enableTools ? { tools: agentTools, tool_choice: "auto", parallel_tool_calls: false } : {}),
      }),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(90_000),
    });

    if (!upstream.ok) {
      const providerMessage = (await upstream.text()).slice(0, 3_500);
      const safeMessage = apiKey ? providerMessage.replaceAll(apiKey, "[redacted]") : providerMessage;
      if (enableTools && /no endpoints support tool use|tools?\s+(?:are\s+)?not supported|unsupported\s+tools?|tool calls?\s+not supported/i.test(safeMessage)) {
        return jsonError("The selected model endpoint does not support function calling. Choose a model marked ‘Agent tools supported’ or disable agent tools for a chat-only run.", 422);
      }
      return jsonError(safeMessage || `Model provider returned ${upstream.status}.`, upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502);
    }
    if (!upstream.body) return jsonError("The model provider returned an empty response.", 502);

    return new Response(upstream.body, {
      status: 200,
      headers: {
        "Content-Type": upstream.headers.get("content-type") ?? "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") return jsonError("The model request timed out. Check the endpoint and try again.", 504);
    if (error instanceof Error && error.name === "AbortError") return jsonError("The model request was stopped.", 499);
    const message = error instanceof Error ? error.message : "The model endpoint could not be reached.";
    return jsonError(message.slice(0, 500), 502);
  }
}
