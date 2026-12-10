import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type DatabaseHealth = {
  status: "healthy" | "migration-needed" | "unavailable";
  engine: "SQLite";
  location: "Local project data";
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

async function inspectDatabase(): Promise<DatabaseHealth> {
  const empty: DatabaseHealth = {
    status: "unavailable",
    engine: "SQLite",
    location: "Local project data",
    workspaces: 0,
    sessions: 0,
    providers: 0,
    agents: 0,
    messages: 0,
    actions: 0,
    appliedMigrations: 0,
    expectedMigrations: 0,
    pendingMigrations: 0,
    failedMigrations: 0,
  };

  try {
    await prisma.$queryRaw<Array<{ result: number }>>`SELECT 1 AS result`;
    const [workspaces, sessions, providers, agents, messages, actions, migrationTable] = await Promise.all([
      prisma.workspace.count(),
      prisma.chatSession.count(),
      prisma.providerConfig.count(),
      prisma.agent.count(),
      prisma.chatMessage.count(),
      prisma.agentAction.count(),
      prisma.$queryRaw<Array<{ name: string }>>`SELECT "name" FROM "sqlite_master" WHERE "type" = 'table' AND "name" = '_prisma_migrations'`,
    ]);
    const migrationRows = migrationTable.length
      ? await prisma.$queryRaw<Array<{ applied: number; failed: number }>>`
        SELECT
          SUM(CASE WHEN "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL THEN 1 ELSE 0 END) AS applied,
          SUM(CASE WHEN "finished_at" IS NULL AND "rolled_back_at" IS NULL THEN 1 ELSE 0 END) AS failed
        FROM "_prisma_migrations"
      `
      : [];
    const appliedMigrations = Number(migrationRows[0]?.applied ?? 0);
    const failedMigrations = Number(migrationRows[0]?.failed ?? 0);
    let expectedMigrations = 0;
    try {
      const entries = await readdir(join(process.cwd(), "prisma", "migrations"), { withFileTypes: true });
      expectedMigrations = entries.filter((entry) => entry.isDirectory()).length;
    } catch {
      expectedMigrations = appliedMigrations;
    }
    const pendingMigrations = Math.max(0, expectedMigrations - appliedMigrations);

    return {
      ...empty,
      status: failedMigrations > 0 ? "unavailable" : pendingMigrations > 0 ? "migration-needed" : "healthy",
      workspaces,
      sessions,
      providers,
      agents,
      messages,
      actions,
      appliedMigrations,
      expectedMigrations,
      pendingMigrations,
      failedMigrations,
    };
  } catch {
    return empty;
  }
}

async function inspectOpenRouter() {
  const startedAt = Date.now();
  try {
    const response = await fetch("https://openrouter.ai/api/v1/models", {
      headers: { Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(7_000),
    });
    await response.body?.cancel().catch(() => undefined);
    return {
      // Any HTTP response proves DNS, TLS, and the route to OpenRouter worked.
      // Keep its status separate so an HTTP denial is not mislabeled as a network failure.
      status: "reachable" as const,
      httpStatus: response.status,
      latencyMs: Date.now() - startedAt,
      message: response.ok ? null : `OpenRouter replied with HTTP ${response.status}; this public check does not authenticate a key.`,
    };
  } catch (error) {
    const cause = error instanceof Error && "cause" in error ? error.cause : null;
    const causeCode = cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string" ? cause.code : "";
    const message = error instanceof Error ? error.message : "";
    const networkMessage = (error instanceof Error && error.name === "TimeoutError") || causeCode === "ETIMEDOUT" || causeCode === "UND_ERR_CONNECT_TIMEOUT"
      ? "The public OpenRouter request timed out."
      : causeCode === "ENOTFOUND" || causeCode === "EAI_AGAIN"
        ? "DNS could not resolve openrouter.ai."
        : causeCode === "ECONNREFUSED" || causeCode === "ENETUNREACH" || causeCode === "EHOSTUNREACH"
          ? "The network refused or could not route the connection to OpenRouter."
          : causeCode === "ECONNRESET"
            ? "The connection to OpenRouter closed before it replied."
            : message.toLowerCase().includes("certificate") || message.toLowerCase().includes("tls")
              ? "The secure connection to OpenRouter could not be verified."
              : "The server could not establish a connection to OpenRouter.";
    return {
      status: "unavailable" as const,
      httpStatus: null,
      latencyMs: Date.now() - startedAt,
      message: networkMessage,
    };
  }
}

export async function GET() {
  const [database, openrouter] = await Promise.all([inspectDatabase(), inspectOpenRouter()]);
  const ok = database.status === "healthy";
  const proxyEnvironmentConfigured = process.env.NODE_USE_ENV_PROXY === "1"
    && Boolean(process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy);
  return Response.json({
    ok,
    checkedAt: new Date().toISOString(),
    network: { outboundTransport: proxyEnvironmentConfigured ? "proxy" : "direct" },
    database,
    openrouter,
  }, {
    status: ok ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
