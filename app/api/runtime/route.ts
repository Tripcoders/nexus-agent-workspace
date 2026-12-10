import { spawn } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 32_000;
const MAX_OUTPUT_BYTES = 512_000;
const COMMAND_TIMEOUT_MS = 120_000;

function localRequest(request: NextRequest, requireOrigin = false) {
  const host = request.headers.get("host");
  if (!host) return false;
  let hostname = "";
  try {
    hostname = new URL(`http://${host}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname)) return false;

  const origin = request.headers.get("origin");
  if (!origin) return !requireOrigin;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function streamResponse(request: NextRequest, command: string, workingDirectory: string) {
  const shell = process.env.NEXUS_POWERSHELL_PATH?.trim() || (process.platform === "win32" ? "powershell.exe" : "pwsh");
  const child = spawn(/*turbopackIgnore: true*/ shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], {
    cwd: workingDirectory,
    env: process.env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let outputBytes = 0;
      let timeout: ReturnType<typeof setTimeout> | undefined;

      const send = (event: Record<string, unknown>) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          closed = true;
        }
      };

      const close = () => {
        if (closed) return;
        closed = true;
        if (timeout) clearTimeout(timeout);
        request.signal.removeEventListener("abort", abort);
        try { controller.close(); } catch { /* The client may have disconnected. */ }
      };

      const abort = () => {
        send({ type: "cancelled", text: "The command was stopped." });
        child.kill();
        close();
      };

      const pushOutput = (channel: "stdout" | "stderr", value: Buffer) => {
        if (closed || outputBytes >= MAX_OUTPUT_BYTES) return;
        const remaining = MAX_OUTPUT_BYTES - outputBytes;
        const clipped = value.byteLength > remaining ? value.subarray(0, remaining) : value;
        outputBytes += clipped.byteLength;
        if (clipped.byteLength) send({ type: "output", channel, text: clipped.toString("utf8") });
        if (value.byteLength > clipped.byteLength || outputBytes >= MAX_OUTPUT_BYTES) {
          send({ type: "output_limit", text: "Output was limited to 512 KB." });
          child.kill();
        }
      };

      send({ type: "started", shell, workingDirectory });
      timeout = setTimeout(() => {
        send({ type: "timeout", text: "The command exceeded the two minute limit." });
        child.kill();
      }, COMMAND_TIMEOUT_MS);
      request.signal.addEventListener("abort", abort, { once: true });
      if (request.signal.aborted) abort();

      child.stdout.on("data", (chunk: Buffer) => pushOutput("stdout", chunk));
      child.stderr.on("data", (chunk: Buffer) => pushOutput("stderr", chunk));
      child.on("error", (error) => {
        send({ type: "error", text: error.message });
        close();
      });
      child.on("close", (code, signal) => {
        send({ type: "exit", code, signal });
        close();
      });
    },
    cancel() {
      child.kill();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function POST(request: NextRequest) {
  if (!localRequest(request, true)) return Response.json({ error: "Local computer actions are available only from this workspace on localhost." }, { status: 403 });

  let payload: { command?: unknown; workingDirectory?: unknown };
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) return Response.json({ error: "The command request is too large." }, { status: 413 });
    payload = JSON.parse(raw) as { command?: unknown; workingDirectory?: unknown };
  } catch {
    return Response.json({ error: "The command request must be valid JSON." }, { status: 400 });
  }

  if (typeof payload.command !== "string" || !payload.command.trim() || payload.command.length > 24_000) {
    return Response.json({ error: "Enter a PowerShell command up to 24,000 characters." }, { status: 400 });
  }

  let workingDirectory = process.cwd();
  if (payload.workingDirectory !== undefined) {
    if (typeof payload.workingDirectory !== "string" || payload.workingDirectory.length > 2_000) {
      return Response.json({ error: "Choose a valid working directory." }, { status: 400 });
    }
    try {
      workingDirectory = await realpath(path.resolve(payload.workingDirectory));
      const details = await stat(/*turbopackIgnore: true*/ workingDirectory);
      if (!details.isDirectory()) return Response.json({ error: "The working directory must be an existing folder." }, { status: 400 });
    } catch {
      return Response.json({ error: "The working directory does not exist or cannot be opened." }, { status: 400 });
    }
  }

  return streamResponse(request, payload.command, workingDirectory);
}
