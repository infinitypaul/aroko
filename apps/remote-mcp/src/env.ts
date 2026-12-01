/**
 * Load local gateway credentials from a dotenv-style file without printing values.
 * Search order (first existing wins):
 * 1. AROKO_REMOTE_MCP_ENV_FILE
 * 2. $AROKO_HOME/remote-mcp.env
 * 3. $HOME/.aroko-remote-mcp.env
 * 4. apps/remote-mcp/.env (cwd-relative when developing)
 *
 * Existing process.env wins — file never overrides already-set variables.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function candidateEnvFiles(): string[] {
  const out: string[] = [];
  const explicit = process.env.AROKO_REMOTE_MCP_ENV_FILE?.trim();
  if (explicit) out.push(explicit);
  const home = process.env.AROKO_HOME?.trim();
  if (home) out.push(join(home, "remote-mcp.env"));
  out.push(join(homedir(), ".aroko-remote-mcp.env"));
  out.push(join(process.cwd(), ".env"));
  out.push(join(process.cwd(), "apps/remote-mcp/.env"));
  return out;
}

export function loadRemoteMcpEnvFile(): { path?: string; loaded: number } {
  for (const path of candidateEnvFiles()) {
    if (!existsSync(path)) continue;
    const raw = readFileSync(path, "utf8");
    let loaded = 0;
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      if (process.env[key] === undefined) {
        process.env[key] = value;
        loaded += 1;
      }
    }
    return { path, loaded };
  }
  return { loaded: 0 };
}

export function isRemoteMcpProduction(): boolean {
  return process.env.AROKO_REMOTE_MCP_ENV === "production" || process.env.NODE_ENV === "production";
}
