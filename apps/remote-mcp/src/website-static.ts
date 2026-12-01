import { access, readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import type { ServerResponse } from "node:http";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json"
};

/**
 * Optional marketing site root. When unset, gateway does not serve `/`.
 * Local/prod alpha: point at `apps/website/dist` so Sign in → `/auth/` stays same-origin.
 */
export function resolveWebsiteRoot(): string | null {
  const configured = process.env.AROKO_WEBSITE_DIR?.trim();
  return configured && configured.length > 0 ? configured : null;
}

export async function tryServeWebsite(
  res: ServerResponse,
  pathname: string,
  websiteRoot: string
): Promise<boolean> {
  const root = normalize(websiteRoot);
  let relative = pathname === "/" ? "index.html" : pathname.replace(/^\//, "");
  if (relative.endsWith("/")) relative += "index.html";
  if (!relative || relative.includes("\0") || relative.split(/[/\\]/).includes("..")) {
    return false;
  }
  const candidate = normalize(join(root, relative));
  if (candidate !== root && !candidate.startsWith(root + sep)) {
    return false;
  }
  try {
    await access(candidate);
    const body = await readFile(candidate);
    res.writeHead(200, {
      "content-type": MIME[extname(candidate)] ?? "application/octet-stream",
      "cache-control": "public, max-age=60"
    });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}
