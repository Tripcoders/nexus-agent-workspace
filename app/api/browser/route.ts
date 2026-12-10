import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type BrowserAction = "open" | "navigate" | "read" | "click" | "type" | "press" | "screenshot";
type BrowserGlobal = typeof globalThis & {
  __nexusBrowserContext?: BrowserContext;
  __nexusBrowserLaunch?: Promise<BrowserContext>;
  __nexusBrowserPage?: Page;
};

const browserGlobal = globalThis as BrowserGlobal;
const BROWSER_PROFILE = path.join(process.cwd(), "data", "chromium-profile");
const MAX_TEXT = 12_000;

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

function normalizePageUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2_000) throw new Error("Enter a valid HTTP or HTTPS address.");
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error("Enter a valid HTTP or HTTPS address."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Chromium can open HTTP or HTTPS addresses without embedded credentials.");
  return url.href;
}

async function getContext(create: boolean) {
  if (browserGlobal.__nexusBrowserContext) {
    try {
      browserGlobal.__nexusBrowserContext.pages();
      return browserGlobal.__nexusBrowserContext;
    } catch {
      browserGlobal.__nexusBrowserContext = undefined;
      browserGlobal.__nexusBrowserPage = undefined;
    }
  }
  if (!create) throw new Error("Open Chromium before using browser actions.");
  if (!browserGlobal.__nexusBrowserLaunch) {
    browserGlobal.__nexusBrowserLaunch = (async () => {
      await mkdir(BROWSER_PROFILE, { recursive: true });
      const executablePath = process.env.NEXUS_CHROMIUM_PATH?.trim();
      const context = await chromium.launchPersistentContext(BROWSER_PROFILE, {
        ...(executablePath ? { executablePath } : { channel: "chrome" }),
        headless: false,
        viewport: { width: 1360, height: 840 },
        args: ["--start-maximized"],
      });
      browserGlobal.__nexusBrowserContext = context;
      context.on("close", () => {
        if (browserGlobal.__nexusBrowserContext === context) {
          browserGlobal.__nexusBrowserContext = undefined;
          browserGlobal.__nexusBrowserPage = undefined;
        }
      });
      const existing = context.pages()[0];
      browserGlobal.__nexusBrowserPage = existing ?? await context.newPage();
      browserGlobal.__nexusBrowserPage.setDefaultTimeout(15_000);
      return context;
    })();
  }
  try {
    return await browserGlobal.__nexusBrowserLaunch;
  } finally {
    browserGlobal.__nexusBrowserLaunch = undefined;
  }
}

async function getPage(create: boolean) {
  const context = await getContext(create);
  let page = browserGlobal.__nexusBrowserPage;
  if (!page || page.isClosed()) page = context.pages().find((candidate) => !candidate.isClosed()) ?? await context.newPage();
  browserGlobal.__nexusBrowserPage = page;
  page.setDefaultTimeout(15_000);
  return page;
}

async function capture(page: Page) {
  const [title, screenshot] = await Promise.all([
    page.title().catch(() => "Chromium page"),
    page.screenshot({ type: "jpeg", quality: 58, animations: "disabled", timeout: 10_000 }),
  ]);
  return {
    title,
    url: page.url(),
    screenshot: `data:image/jpeg;base64,${screenshot.toString("base64")}`,
  };
}

function argumentString(value: unknown, name: string, maximum = 2_000) {
  if (typeof value !== "string" || !value.trim() || value.length > maximum) throw new Error(`Enter a valid ${name}.`);
  return value;
}

export async function GET(request: NextRequest) {
  if (!localRequest(request)) return Response.json({ error: "Chromium control is available only from this workspace on localhost." }, { status: 403 });
  try {
    const page = await getPage(false);
    return Response.json({ ok: true, ...(await capture(page)) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ ok: false, error: "The agent-controlled Chromium session is not open." }, { headers: { "Cache-Control": "no-store" } });
  }
}

export async function POST(request: NextRequest) {
  if (!localRequest(request, true)) return Response.json({ error: "Chromium control is available only from this workspace on localhost." }, { status: 403 });
  let payload: { action?: unknown; url?: unknown; selector?: unknown; text?: unknown; key?: unknown };
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > 32_000) return Response.json({ error: "The browser action request is too large." }, { status: 413 });
    payload = JSON.parse(raw) as typeof payload;
  } catch {
    return Response.json({ error: "The browser action request must be valid JSON." }, { status: 400 });
  }

  const action = payload.action as BrowserAction;
  if (!["open", "navigate", "read", "click", "type", "press", "screenshot"].includes(action)) return Response.json({ error: "Choose a supported browser action." }, { status: 400 });

  try {
    const page = await getPage(action === "open" || action === "navigate");
    const cancelAction = () => { void page.close({ runBeforeUnload: false }).catch(() => undefined); };
    request.signal.addEventListener("abort", cancelAction, { once: true });
    if (request.signal.aborted) cancelAction();
    try {
      let result = "";
      if (action === "open" || action === "navigate") {
        const url = normalizePageUrl(payload.url);
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
        result = `Opened ${page.url()}`;
      } else if (action === "read") {
        const text = await page.locator("body").innerText({ timeout: 10_000 }).catch(() => "");
        result = `Page: ${await page.title().catch(() => "Untitled page")}\nAddress: ${page.url()}\n\n${text.slice(0, MAX_TEXT) || "The page has no readable text."}`;
      } else if (action === "click") {
        const selector = argumentString(payload.selector, "CSS selector");
        await page.locator(selector).first().click({ timeout: 15_000 });
        await page.waitForTimeout(350);
        result = `Clicked ${selector}`;
      } else if (action === "type") {
        const selector = argumentString(payload.selector, "CSS selector");
        if (typeof payload.text !== "string" || payload.text.length > 12_000) throw new Error("Text to enter must be under 12,000 characters.");
        await page.locator(selector).first().fill(payload.text, { timeout: 15_000 });
        result = `Entered text in ${selector}`;
      } else if (action === "press") {
        const key = argumentString(payload.key, "key name", 80);
        if (!/^[a-zA-Z0-9+_.-]+$/.test(key)) throw new Error("Use a supported key name such as Enter or Control+A.");
        await page.keyboard.press(key);
        result = `Pressed ${key}`;
      } else {
        result = `Captured ${page.url()}`;
      }
      return Response.json({ ok: true, result, ...(await capture(page)) }, { headers: { "Cache-Control": "no-store" } });
    } finally {
      request.signal.removeEventListener("abort", cancelAction);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "The Chromium action failed.";
    return Response.json({ error: message.slice(0, 700) }, { status: 500 });
  }
}
