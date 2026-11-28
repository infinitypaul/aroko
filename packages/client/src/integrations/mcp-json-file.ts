import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { MCP_SERVER_KEY_CANONICAL, MCP_SERVER_KEY_LEGACY } from "@pairmesh/shared";
import {
  formatMcpLaunchSummary,
  launchConfigToCursorEntry,
  mcpLaunchConfigsEqual,
  type McpLaunchConfig
} from "../cursor-mcp/index.js";
import type { CursorMcpServerEntry } from "../cursor-mcp/cursor-config.js";

export type JsonMcpFileShape = "mcpServers" | "servers";

export interface JsonMcpFileState {
  fileExists: boolean;
  invalid: boolean;
  rawRoot: Record<string, unknown>;
  servers: Record<string, CursorMcpServerEntry>;
  shape: JsonMcpFileShape;
  aroko?: CursorMcpServerEntry;
  legacyPairmesh?: CursorMcpServerEntry;
}

export async function readJsonMcpFile(
  targetPath: string,
  preferredShape: JsonMcpFileShape = "mcpServers"
): Promise<JsonMcpFileState> {
  try {
    await access(targetPath);
  } catch {
    return {
      fileExists: false,
      invalid: false,
      rawRoot: {},
      servers: {},
      shape: preferredShape
    };
  }

  try {
    const raw = JSON.parse(await readFile(targetPath, "utf8")) as Record<string, unknown>;
    const hasMcpServers = raw.mcpServers && typeof raw.mcpServers === "object";
    const hasServers = raw.servers && typeof raw.servers === "object";
    const shape: JsonMcpFileShape = hasMcpServers
      ? "mcpServers"
      : hasServers
        ? "servers"
        : preferredShape;
    const bag = (shape === "mcpServers" ? raw.mcpServers : raw.servers) as
      Record<string, CursorMcpServerEntry> | undefined;
    const servers = { ...(bag ?? {}) };
    return {
      fileExists: true,
      invalid: false,
      rawRoot: raw,
      servers,
      shape,
      ...(servers[MCP_SERVER_KEY_CANONICAL] ? { aroko: servers[MCP_SERVER_KEY_CANONICAL] } : {}),
      ...(servers[MCP_SERVER_KEY_LEGACY] ? { legacyPairmesh: servers[MCP_SERVER_KEY_LEGACY] } : {})
    };
  } catch {
    return {
      fileExists: true,
      invalid: true,
      rawRoot: {},
      servers: {},
      shape: preferredShape
    };
  }
}

export function classifyAgainstProposed(
  state: JsonMcpFileState,
  proposed: McpLaunchConfig
): "missing" | "configured" | "conflict" | "invalid" {
  if (state.invalid) {
    return "invalid";
  }
  const current = state.aroko ?? state.legacyPairmesh;
  if (!current) {
    return "missing";
  }
  const currentLaunch = {
    type: "stdio" as const,
    command: current.command,
    args: current.args ?? [],
    ...(current.cwd ? { cwd: current.cwd } : {}),
    ...(current.env ? { env: current.env } : {})
  };
  if (mcpLaunchConfigsEqual(currentLaunch, proposed) && !(state.aroko && state.legacyPairmesh)) {
    return "configured";
  }
  return "conflict";
}

export async function writeJsonMcpServer(options: {
  targetPath: string;
  proposed: McpLaunchConfig;
  preferredShape: JsonMcpFileShape;
  force?: boolean;
  backupSuffix?: string;
}): Promise<{ changed: boolean; message: string; status: "configured" | "conflict" | "invalid" }> {
  const state = await readJsonMcpFile(options.targetPath, options.preferredShape);
  if (state.invalid) {
    return {
      changed: false,
      status: "invalid",
      message: `Cannot update ${options.targetPath}: invalid JSON. Fix the file and retry.`
    };
  }

  const status = classifyAgainstProposed(state, options.proposed);
  if (status === "configured") {
    return {
      changed: false,
      status: "configured",
      message: `Aroko MCP already configured in ${options.targetPath}.`
    };
  }
  if (status === "conflict" && !options.force) {
    return {
      changed: false,
      status: "conflict",
      message: [
        `Aroko MCP entry already exists in ${options.targetPath}.`,
        "",
        "Proposed:",
        formatMcpLaunchSummary(options.proposed),
        "",
        "Use --force to replace the Aroko entry (other MCP servers are preserved)."
      ].join("\n")
    };
  }

  const nextServers = { ...state.servers };
  nextServers[MCP_SERVER_KEY_CANONICAL] = launchConfigToCursorEntry(options.proposed);
  delete nextServers[MCP_SERVER_KEY_LEGACY];

  const shape = state.fileExists ? state.shape : options.preferredShape;
  const nextRoot: Record<string, unknown> = { ...state.rawRoot };
  if (shape === "mcpServers") {
    nextRoot.mcpServers = nextServers;
    // Avoid dual-shape confusion when migrating
    if (nextRoot.servers && typeof nextRoot.servers === "object") {
      const serversBag = { ...(nextRoot.servers as Record<string, unknown>) };
      delete serversBag[MCP_SERVER_KEY_CANONICAL];
      delete serversBag[MCP_SERVER_KEY_LEGACY];
      if (Object.keys(serversBag).length === 0) {
        delete nextRoot.servers;
      } else {
        nextRoot.servers = serversBag;
      }
    }
  } else {
    nextRoot.servers = nextServers;
  }

  await mkdir(dirname(options.targetPath), { recursive: true });
  if (state.fileExists) {
    const suffix = options.backupSuffix ?? ".aroko-backup";
    await writeFile(
      `${options.targetPath}${suffix}`,
      `${JSON.stringify(state.rawRoot, null, 2)}\n`,
      "utf8"
    );
  }
  const tempPath = `${options.targetPath}.${process.pid}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(nextRoot, null, 2)}\n`, "utf8");
  await rename(tempPath, options.targetPath);
  return {
    changed: true,
    status: "configured",
    message: `Updated ${options.targetPath} (${shape}.aroko). Other MCP servers preserved.`
  };
}

export async function removeJsonMcpServer(options: {
  targetPath: string;
  preferredShape?: JsonMcpFileShape;
  write: boolean;
}): Promise<{ changed: boolean; message: string }> {
  const state = await readJsonMcpFile(options.targetPath, options.preferredShape ?? "mcpServers");
  if (state.invalid) {
    return { changed: false, message: `Cannot update ${options.targetPath}: invalid JSON.` };
  }
  if (!state.aroko && !state.legacyPairmesh) {
    return { changed: false, message: `No Aroko MCP entry in ${options.targetPath}.` };
  }
  if (!options.write) {
    return { changed: false, message: `Would remove Aroko MCP entry from ${options.targetPath}.` };
  }
  const nextServers = { ...state.servers };
  delete nextServers[MCP_SERVER_KEY_CANONICAL];
  delete nextServers[MCP_SERVER_KEY_LEGACY];
  const nextRoot: Record<string, unknown> = { ...state.rawRoot };
  if (state.shape === "mcpServers") {
    if (Object.keys(nextServers).length === 0) {
      delete nextRoot.mcpServers;
    } else {
      nextRoot.mcpServers = nextServers;
    }
  } else if (Object.keys(nextServers).length === 0) {
    delete nextRoot.servers;
  } else {
    nextRoot.servers = nextServers;
  }
  const tempPath = `${options.targetPath}.${process.pid}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(nextRoot, null, 2)}\n`, "utf8");
  await rename(tempPath, options.targetPath);
  return { changed: true, message: `Removed Aroko MCP entry from ${options.targetPath}.` };
}
