import type { NextRequest } from "next/server";
import type { OpenRouterModel } from "@/lib/openrouter-models";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OPENROUTER_AUTH_URL = "https://openrouter.ai/api/v1/auth/key";
const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
const MAX_BODY_BYTES = 16_384;
const MAX_API_KEY_LENGTH = 4_096;

function jsonNoStore(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sameOrigin(request: NextRequest) {
  const host = request.headers.get("host");
  if (!host) return false;
  const origin = request.headers.get("origin");
  if (!origin) return false;

  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

function upstreamDetail(body: string, apiKey: string) {
  let message = "";
  try {
    const payload: unknown = JSON.parse(body);
    if (isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === "string") {
      message = payload.error.message;
    } else if (isRecord(payload) && typeof payload.error === "string") {
      message = payload.error;
    }
  } catch {
    return "";
  }

  return message
    .replaceAll(apiKey, "[redacted]")
    .replace(/sk-or-v1-[A-Za-z0-9_-]+/gi, "[redacted API key]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 280);
}

function upstreamFailure(status: number, phase: "authentication" | "model catalog", body: string, apiKey: string) {
  if (status === 401 || status === 403) {
    return {
      status: 401,
      message: "OpenRouter did not accept this API key. Check that it is active and copied correctly.",
    };
  }
  if (status === 429) {
    return {
      status: 429,
      message: "OpenRouter rate-limited this request. Wait a moment, then try again.",
    };
  }

  const detail = upstreamDetail(body, apiKey);
  return {
    status: status >= 500 ? 502 : status,
    message: detail
      ? `OpenRouter ${phase} failed: ${detail}`
      : `OpenRouter ${phase} failed with HTTP ${status}.`,
  };
}

function parsePrice(value: unknown) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !value.trim()) return null;
  const price = Number(value);
  return Number.isFinite(price) && price >= 0 ? price : null;
}

function parseContextLength(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) return null;
  return value;
}

function normalizeModels(payload: unknown): OpenRouterModel[] | null {
  if (!isRecord(payload) || !Array.isArray(payload.data)) return null;

  const seen = new Set<string>();
  const models: OpenRouterModel[] = [];
  for (const candidate of payload.data) {
    if (!isRecord(candidate) || typeof candidate.id !== "string") continue;
    const id = candidate.id.trim();
    if (!id || id.length > 300 || seen.has(id)) continue;
    seen.add(id);

    const pricing = isRecord(candidate.pricing) ? candidate.pricing : {};
    const promptPrice = parsePrice(pricing.prompt);
    const completionPrice = parsePrice(pricing.completion);
    const free = id.toLowerCase().endsWith(":free") || (promptPrice === 0 && completionPrice === 0);
    const supportedParameters = Array.isArray(candidate.supported_parameters)
      ? candidate.supported_parameters.filter((parameter): parameter is string => typeof parameter === "string")
      : null;

    models.push({
      id,
      name: typeof candidate.name === "string" && candidate.name.trim()
        ? candidate.name.trim().slice(0, 240)
        : id,
      description: typeof candidate.description === "string" ? candidate.description.trim().slice(0, 700) : "",
      contextLength: parseContextLength(candidate.context_length),
      promptPrice,
      completionPrice,
      free,
      supportsTools: supportedParameters ? supportedParameters.includes("tools") : null,
    });
  }

  return models;
}

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) {
    return jsonNoStore({ error: "Cross-origin requests are not accepted." }, 403);
  }

  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MAX_BODY_BYTES) {
    return jsonNoStore({ error: "The OpenRouter request is too large." }, 413);
  }

  let payload: unknown;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
      return jsonNoStore({ error: "The OpenRouter request is too large." }, 413);
    }
    payload = JSON.parse(raw) as unknown;
  } catch {
    return jsonNoStore({ error: "The OpenRouter request must be valid JSON." }, 400);
  }

  const apiKey = isRecord(payload) && typeof payload.apiKey === "string" ? payload.apiKey.trim() : "";
  if (!apiKey) {
    return jsonNoStore({ error: "Paste an OpenRouter API key to authenticate and load models." }, 400);
  }
  if (apiKey.length > MAX_API_KEY_LENGTH) {
    return jsonNoStore({ error: "The OpenRouter API key is too long." }, 400);
  }

  const headers = new Headers({
    Accept: "application/json",
    Authorization: `Bearer ${apiKey}`,
  });
  const origin = request.headers.get("origin");
  if (origin) {
    headers.set("HTTP-Referer", origin);
    headers.set("X-Title", "Nexus Agent Workspace");
  }

  try {
    const authResponse = await fetch(OPENROUTER_AUTH_URL, {
      method: "GET",
      headers,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    const authBody = await authResponse.text();
    if (!authResponse.ok) {
      const failure = upstreamFailure(authResponse.status, "authentication", authBody, apiKey);
      return jsonNoStore({ error: failure.message }, failure.status);
    }

    let authPayload: unknown;
    try {
      authPayload = JSON.parse(authBody) as unknown;
    } catch {
      return jsonNoStore({ error: "OpenRouter returned an invalid authentication response." }, 502);
    }
    if (!isRecord(authPayload) || !isRecord(authPayload.data)) {
      return jsonNoStore({ error: "OpenRouter could not verify this API key." }, 502);
    }

    const modelsResponse = await fetch(OPENROUTER_MODELS_URL, {
      method: "GET",
      headers,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    const modelsBody = await modelsResponse.text();
    if (!modelsResponse.ok) {
      const failure = upstreamFailure(modelsResponse.status, "model catalog", modelsBody, apiKey);
      return jsonNoStore({ error: failure.message }, failure.status);
    }

    let modelsPayload: unknown;
    try {
      modelsPayload = JSON.parse(modelsBody) as unknown;
    } catch {
      return jsonNoStore({ error: "OpenRouter returned an invalid model catalog." }, 502);
    }

    const models = normalizeModels(modelsPayload);
    if (!models) {
      return jsonNoStore({ error: "OpenRouter returned an unexpected model catalog format." }, 502);
    }

    return jsonNoStore({ authenticated: true, models });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      return jsonNoStore({ error: "OpenRouter did not respond within 20 seconds. Try again." }, 504);
    }
    if (error instanceof Error && error.name === "AbortError") {
      return jsonNoStore({ error: "The OpenRouter request was cancelled." }, 499);
    }
    return jsonNoStore({ error: "Could not reach OpenRouter. Check the network connection and try again." }, 502);
  }
}
