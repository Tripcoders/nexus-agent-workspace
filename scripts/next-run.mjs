import { spawnSync } from "node:child_process";
import path from "node:path";

const command = process.argv[2];
if (command !== "dev" && command !== "build" && command !== "start") {
  throw new Error("Use this launcher with the dev, build, or start command.");
}

function envValue(names) {
  for (const name of names) {
    if (process.env[name]?.trim()) return process.env[name].trim();
  }
  return "";
}

function windowsSystemProxy() {
  if (process.platform !== "win32") return "";
  const script = "$target = [Uri]'https://openrouter.ai/api/v1/models'; $proxy = [System.Net.WebRequest]::DefaultWebProxy.GetProxy($target); if ($null -ne $proxy -and $proxy.AbsoluteUri -ne $target.AbsoluteUri) { $proxy.AbsoluteUri }";
  const result = spawnSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  if (result.status !== 0 || result.error) return "";
  const candidate = result.stdout.trim();
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

const systemProxy = windowsSystemProxy();
if (systemProxy) {
  if (!envValue(["HTTPS_PROXY", "https_proxy"])) process.env.HTTPS_PROXY = systemProxy;
  if (!envValue(["HTTP_PROXY", "http_proxy"])) process.env.HTTP_PROXY = systemProxy;
}

const noProxy = new Set(envValue(["NO_PROXY", "no_proxy"]).split(",").map((value) => value.trim()).filter(Boolean));
["localhost", "127.0.0.1", "::1"].forEach((host) => noProxy.add(host));
process.env.NO_PROXY = [...noProxy].join(",");
if (envValue(["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"])) process.env.NODE_USE_ENV_PROXY = "1";
const env = { ...process.env };
if (command !== "dev") env.NEXUS_NEXT_DIST_DIR = ".next-production";

const nextCli = path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next");
const result = spawnSync(process.execPath, [nextCli, command, ...process.argv.slice(3)], {
  env,
  stdio: "inherit",
});

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
