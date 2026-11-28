import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  writeCursorMcpSetup,
  inspectCursorMcpSetup,
  cursorMcpConfigPath
} from "../cursor-mcp/index.js";
import {
  classifyAgainstProposed,
  readJsonMcpFile,
  removeJsonMcpServer,
  writeJsonMcpServer
} from "./mcp-json-file.js";
import { resolveRegistrationLaunchConfig } from "./resolve-launch.js";
import type {
  McpIntegrationId,
  McpIntegrationInspection,
  McpIntegrationProvider,
  McpIntegrationWriteOptions,
  McpIntegrationWriteResult
} from "./types.js";

async function commandOnPath(command: string): Promise<boolean> {
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(":")) {
    if (!dir) continue;
    try {
      await access(join(dir, command));
      return true;
    } catch {
      // continue
    }
  }
  return false;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function claudeDesktopConfigPath(): string {
  if (process.platform === "darwin") {
    return join(homedir(), "Library/Application Support/Claude/claude_desktop_config.json");
  }
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || join(homedir(), "AppData/Roaming");
    return join(appData, "Claude/claude_desktop_config.json");
  }
  return join(homedir(), ".config/Claude/claude_desktop_config.json");
}

function makeJsonProvider(input: {
  id: McpIntegrationId;
  label: string;
  description: string;
  scope: "project" | "user";
  receiverAgent: boolean;
  relativeOrAbsoluteTarget: (workspace: string) => string;
  preferredShape: "mcpServers" | "servers";
  detect: () => Promise<boolean>;
  restartHint: string;
  guiSafeDefault?: boolean;
}): McpIntegrationProvider {
  return {
    id: input.id,
    label: input.label,
    description: input.description,
    scope: input.scope,
    requesterMcp: true,
    receiverAgent: input.receiverAgent,
    describeTarget: input.relativeOrAbsoluteTarget,
    detectInstalled: input.detect,
    async inspect(workspace) {
      const targetPath = input.relativeOrAbsoluteTarget(workspace);
      const proposed = await resolveRegistrationLaunchConfig({
        workspace,
        guiSafe: input.guiSafeDefault
      });
      const state = await readJsonMcpFile(targetPath, input.preferredShape);
      if (state.invalid) {
        return {
          id: input.id,
          status: "invalid",
          targetPath,
          scope: input.scope,
          proposed,
          message: `Invalid JSON at ${targetPath}.`,
          restartHint: input.restartHint
        };
      }
      const status = classifyAgainstProposed(state, proposed);
      return {
        id: input.id,
        status,
        targetPath,
        scope: input.scope,
        proposed,
        message:
          status === "missing"
            ? `Not configured (${targetPath}).`
            : status === "configured"
              ? `Configured (${targetPath}).`
              : `Conflict or drift at ${targetPath}.`,
        restartHint: input.restartHint
      };
    },
    async register(options) {
      const targetPath = input.relativeOrAbsoluteTarget(options.workspace);
      const proposed = await resolveRegistrationLaunchConfig({
        workspace: options.workspace,
        guiSafe: options.guiSafe ?? input.guiSafeDefault
      });
      if (!options.write) {
        return {
          id: input.id,
          changed: false,
          status: "missing",
          targetPath,
          message: `Would write Aroko MCP to ${targetPath}.`,
          restartHint: input.restartHint
        };
      }
      const result = await writeJsonMcpServer({
        targetPath,
        proposed,
        preferredShape: input.preferredShape,
        force: options.force
      });
      return {
        id: input.id,
        changed: result.changed,
        status: result.status,
        targetPath,
        message: result.message,
        restartHint: input.restartHint
      };
    },
    async remove(options) {
      const targetPath = input.relativeOrAbsoluteTarget(options.workspace);
      const result = await removeJsonMcpServer({
        targetPath,
        preferredShape: input.preferredShape,
        write: options.write
      });
      return {
        id: input.id,
        changed: result.changed,
        status: result.changed ? "missing" : "configured",
        targetPath,
        message: result.message,
        restartHint: input.restartHint
      };
    }
  };
}

const cursorProvider: McpIntegrationProvider = {
  id: "cursor",
  label: "Cursor",
  description:
    "Project `.cursor/mcp.json` (MCP requester). Cursor can also run as a coding-agent receiver.",
  scope: "project",
  requesterMcp: true,
  receiverAgent: true,
  describeTarget: (workspace) => cursorMcpConfigPath(workspace),
  detectInstalled: async () =>
    (await commandOnPath("agent")) ||
    (await pathExists("/Applications/Cursor.app")) ||
    (await pathExists(join(homedir(), "Applications/Cursor.app"))),
  async inspect(workspace) {
    const inspection = await inspectCursorMcpSetup(workspace);
    const proposed = await resolveRegistrationLaunchConfig({ workspace, guiSafe: true });
    return {
      id: "cursor",
      status: inspection.status === "missing" ? "missing" : inspection.status,
      targetPath: inspection.targetPath,
      scope: "project",
      proposed,
      message:
        inspection.status === "missing"
          ? `Not configured (${inspection.targetPath}).`
          : inspection.status === "configured"
            ? `Configured (${inspection.targetPath}).`
            : `Needs attention (${inspection.targetPath}).`,
      restartHint: "Reload the Cursor window (or restart Cursor) after registration."
    };
  },
  async register(options) {
    // Prefer shared writer so cursor setup remains the single Cursor path.
    // Force gui-safe by temporarily setting env for resolve inside writeCursorMcpSetup —
    // writeCursorMcpSetup uses resolveMcpLaunchConfig; call writeJson via registration launch when guiSafe.
    if (options.guiSafe !== false) {
      const proposed = await resolveRegistrationLaunchConfig({
        workspace: options.workspace,
        guiSafe: true
      });
      const targetPath = cursorMcpConfigPath(options.workspace);
      if (!options.write) {
        return {
          id: "cursor",
          changed: false,
          status: "missing",
          targetPath,
          message: `Would write Aroko MCP to ${targetPath}.`,
          restartHint: "Reload the Cursor window (or restart Cursor) after registration."
        };
      }
      const result = await writeJsonMcpServer({
        targetPath,
        proposed,
        preferredShape: "mcpServers",
        force: options.force,
        backupSuffix: ".pairmesh-backup"
      });
      return {
        id: "cursor",
        changed: result.changed,
        status: result.status,
        targetPath,
        message: result.message,
        restartHint: "Reload the Cursor window (or restart Cursor) after registration."
      };
    }
    const result = await writeCursorMcpSetup({
      workspace: options.workspace,
      write: options.write,
      force: options.force
    });
    return {
      id: "cursor",
      changed: result.changed,
      status: result.status === "missing" ? "missing" : result.status,
      targetPath: result.targetPath,
      message: result.message,
      restartHint: "Reload the Cursor window (or restart Cursor) after registration."
    };
  },
  async remove(options) {
    const targetPath = cursorMcpConfigPath(options.workspace);
    const result = await removeJsonMcpServer({
      targetPath,
      preferredShape: "mcpServers",
      write: options.write
    });
    return {
      id: "cursor",
      changed: result.changed,
      status: result.changed ? "missing" : "configured",
      targetPath,
      message: result.message,
      restartHint: "Reload the Cursor window after removal."
    };
  }
};

export const MCP_INTEGRATION_PROVIDERS: McpIntegrationProvider[] = [
  cursorProvider,
  makeJsonProvider({
    id: "claude-desktop",
    label: "Claude Desktop",
    description:
      "User-level Claude Desktop config (local stdio MCP requester only — not remote connectors).",
    scope: "user",
    receiverAgent: false,
    relativeOrAbsoluteTarget: () => claudeDesktopConfigPath(),
    preferredShape: "mcpServers",
    guiSafeDefault: true,
    restartHint: "Fully quit Claude Desktop (Cmd+Q) and reopen after registration.",
    detect: async () =>
      (await pathExists("/Applications/Claude.app")) ||
      (await pathExists(claudeDesktopConfigPath()))
  }),
  makeJsonProvider({
    id: "claude-code",
    label: "Claude Code",
    description:
      "Project `.mcp.json` as MCP requester. (Receiver observational tools remain: `aroko claude setup`.)",
    scope: "project",
    receiverAgent: true,
    relativeOrAbsoluteTarget: (workspace) => join(resolve(workspace), ".mcp.json"),
    preferredShape: "mcpServers",
    guiSafeDefault: true,
    restartHint: "Restart Claude Code in this project after registration.",
    detect: async () => commandOnPath("claude")
  }),
  makeJsonProvider({
    id: "gemini-cli",
    label: "Gemini CLI",
    description:
      "Project `.gemini/settings.json` mcpServers (requester). Propose remains unsupported as receiver.",
    scope: "project",
    receiverAgent: true,
    relativeOrAbsoluteTarget: (workspace) => join(resolve(workspace), ".gemini/settings.json"),
    preferredShape: "mcpServers",
    guiSafeDefault: true,
    restartHint: "Restart Gemini CLI / reload the session after registration.",
    detect: async () => commandOnPath("gemini")
  }),
  makeJsonProvider({
    id: "vscode-copilot",
    label: "VS Code Copilot",
    description:
      "Project `.mcp.json` (`mcpServers`) for the Copilot harness. Shares the file with Claude Code requester registration. Legacy `.vscode/mcp.json` (`servers`) is not written.",
    scope: "project",
    receiverAgent: false,
    relativeOrAbsoluteTarget: (workspace) => join(resolve(workspace), ".mcp.json"),
    preferredShape: "mcpServers",
    guiSafeDefault: true,
    restartHint: "Reload VS Code / Copilot chat after registration.",
    detect: async () =>
      (await commandOnPath("code")) ||
      (await commandOnPath("code-insiders")) ||
      (await pathExists("/Applications/Visual Studio Code.app"))
  }),
  makeJsonProvider({
    id: "windsurf",
    label: "Windsurf / Devin Desktop",
    description:
      "User-level Cascade MCP config (`~/.config/devin/mcp_config.json`). Explicit consent required — not project-scoped.",
    scope: "user",
    receiverAgent: false,
    relativeOrAbsoluteTarget: () => {
      const xdg = process.env.XDG_CONFIG_HOME;
      if (process.platform === "win32") {
        const appData = process.env.APPDATA || join(homedir(), "AppData/Roaming");
        return join(appData, "devin/mcp_config.json");
      }
      const base = xdg && xdg.length > 0 ? xdg : join(homedir(), ".config");
      return join(base, "devin/mcp_config.json");
    },
    preferredShape: "mcpServers",
    guiSafeDefault: true,
    restartHint:
      "Refresh Cascade MCP servers (or restart Windsurf / Devin Desktop) after registration.",
    detect: async () =>
      (await commandOnPath("windsurf")) ||
      (await commandOnPath("devin")) ||
      (await pathExists("/Applications/Windsurf.app")) ||
      (await pathExists("/Applications/Devin.app")) ||
      (await pathExists(join(homedir(), ".config/devin"))) ||
      (await pathExists(join(homedir(), ".codeium/windsurf")))
  }),
  makeJsonProvider({
    id: "codex",
    label: "Codex CLI",
    description:
      "Project `.codex/config.toml` MCP table is not auto-written yet — use `aroko mcp --print-config` and `codex mcp add` (documented).",
    scope: "project",
    receiverAgent: false,
    relativeOrAbsoluteTarget: (workspace) => join(resolve(workspace), ".codex/config.toml"),
    preferredShape: "mcpServers",
    guiSafeDefault: true,
    restartHint: "Restart Codex after adding the server.",
    detect: async () => commandOnPath("codex")
  })
];

/** Codex: mark unsupported for silent write; print-config guidance only. */
const codex = MCP_INTEGRATION_PROVIDERS.find((p) => p.id === "codex");
if (codex) {
  const baseInspect = codex.inspect.bind(codex);
  codex.inspect = async (workspace) => {
    const base = await baseInspect(workspace);
    return {
      ...base,
      status: "unsupported",
      message:
        "Codex uses TOML (`codex mcp add` / `.codex/config.toml`). Auto-write is deferred — print launch config with `aroko mcp --print-config --client generic`."
    };
  };
  codex.register = async (options) => {
    const targetPath = join(resolve(options.workspace), ".codex/config.toml");
    return {
      id: "codex",
      changed: false,
      status: "unsupported",
      targetPath,
      message:
        "Codex MCP auto-registration is not implemented (TOML). Use:\n" +
        "  aroko mcp --print-config --client generic\n" +
        "  codex mcp add aroko -- <command> <args…>\n" +
        "with AROKO_PROJECT_ROOT set in the server env.",
      restartHint: "Restart Codex after manual registration."
    };
  };
  codex.remove = async (options) => ({
    id: "codex",
    changed: false,
    status: "unsupported",
    targetPath: join(resolve(options.workspace), ".codex/config.toml"),
    message: "Remove the `[mcp_servers.aroko]` table from Codex config manually.",
    restartHint: "Restart Codex after removal."
  });
}

export function getMcpIntegrationProvider(id: string): McpIntegrationProvider | undefined {
  return MCP_INTEGRATION_PROVIDERS.find((provider) => provider.id === id);
}

export async function detectMcpIntegrations(workspace: string) {
  const out = [];
  for (const provider of MCP_INTEGRATION_PROVIDERS) {
    const installed = await provider.detectInstalled();
    const inspection = await provider.inspect(workspace);
    out.push({
      id: provider.id,
      label: provider.label,
      description: provider.description,
      scope: provider.scope,
      installed,
      inspection
    });
  }
  return out;
}

export async function registerMcpIntegrations(options: {
  workspace: string;
  ids: McpIntegrationId[];
  write: boolean;
  force?: boolean;
  guiSafe?: boolean;
}): Promise<McpIntegrationWriteResult[]> {
  const results: McpIntegrationWriteResult[] = [];
  for (const id of options.ids) {
    const provider = getMcpIntegrationProvider(id);
    if (!provider) {
      results.push({
        id: id as McpIntegrationId,
        changed: false,
        status: "unsupported",
        targetPath: "",
        message: `Unknown integration: ${id}`
      });
      continue;
    }
    results.push(
      await provider.register({
        workspace: options.workspace,
        write: options.write,
        force: options.force,
        guiSafe: options.guiSafe
      })
    );
  }
  return results;
}

export type { McpIntegrationWriteOptions, McpIntegrationInspection };
