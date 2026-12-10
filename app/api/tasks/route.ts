import { mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const workspacePath = process.cwd();
const tasksPath = path.join(workspacePath, "data", "agent-tasks");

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

async function ensureTaskDirectory() {
  await mkdir(tasksPath, { recursive: true });
  const actual = await realpath(tasksPath);
  const relative = path.relative(workspacePath, actual);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("The task folder must stay inside this workspace.");
  }
  return actual;
}

export async function GET(request: NextRequest) {
  if (!sameOrigin(request)) return Response.json({ error: "Cross-origin requests are not accepted." }, { status: 403 });
  try {
    const directory = await ensureTaskDirectory();
    const requestedName = request.nextUrl.searchParams.get("name");
    if (requestedName) {
      const name = path.basename(requestedName);
      if (name !== requestedName || !name.toLowerCase().endsWith(".md")) {
        return Response.json({ error: "Choose a Markdown file from the task folder." }, { status: 400 });
      }
      const filePath = path.resolve(directory, name);
      if (!filePath.startsWith(`${directory}${path.sep}`)) return Response.json({ error: "Choose a Markdown file from the task folder." }, { status: 400 });
      const actualFilePath = await realpath(filePath);
      if (!actualFilePath.startsWith(`${directory}${path.sep}`)) return Response.json({ error: "Choose a Markdown file from the task folder." }, { status: 400 });
      const details = await stat(actualFilePath);
      if (!details.isFile() || details.size > 256_000) return Response.json({ error: "The task file is too large to attach." }, { status: 413 });
      const content = await readFile(actualFilePath, "utf8");
      return Response.json({ name, content });
    }
    const entries = await readdir(directory, { withFileTypes: true });
    const files = await Promise.all(entries.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md")).map(async (entry) => {
      const details = await stat(path.join(directory, entry.name));
      return { name: entry.name, path: `data/agent-tasks/${entry.name}`, size: details.size, modifiedAt: details.mtime.toISOString() };
    }));
    files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    return Response.json({ files });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Task files could not be listed.";
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return Response.json({ error: "Cross-origin requests are not accepted." }, { status: 403 });
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > 300_000) return Response.json({ error: "Markdown files must be smaller than 256 KB." }, { status: 413 });

  let body: { name?: unknown; content?: unknown };
  try {
    const raw = await request.text();
    if (raw.length > 300_000) return Response.json({ error: "Markdown files must be smaller than 256 KB." }, { status: 413 });
    body = JSON.parse(raw) as { name?: unknown; content?: unknown };
  } catch {
    return Response.json({ error: "The request body must be valid JSON." }, { status: 400 });
  }

  if (typeof body.content !== "string" || !body.content.trim()) return Response.json({ error: "Add Markdown content before saving." }, { status: 400 });
  if (Buffer.byteLength(body.content, "utf8") > 256_000) return Response.json({ error: "Markdown files must be smaller than 256 KB." }, { status: 413 });

  const requestedName = typeof body.name === "string" ? body.name.trim() : "task-instructions";
  const stem = requestedName.replace(/\.md$/i, "").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 72);
  if (!stem || stem === "." || stem === "..") return Response.json({ error: "Choose a valid file name." }, { status: 400 });

  try {
    const directory = await ensureTaskDirectory();
    const name = `${stem}.md`;
    const filePath = path.resolve(directory, name);
    if (!filePath.startsWith(`${directory}${path.sep}`)) return Response.json({ error: "Choose a valid file name." }, { status: 400 });
    try {
      await writeFile(filePath, body.content, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "EEXIST") {
        return Response.json({ error: `${name} already exists. Choose a different name.` }, { status: 409 });
      }
      throw error;
    }
    const details = await stat(filePath);
    return Response.json({ file: { name, path: `data/agent-tasks/${name}`, size: details.size, modifiedAt: details.mtime.toISOString() } }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The Markdown file could not be saved.";
    return Response.json({ error: message }, { status: 500 });
  }
}
