import { readBrandedEnv } from "@pairmesh/shared";
import {
  isInstalledPairMeshExecution,
  mcpStdioEnv,
  resolveDefaultMcpLaunchMode,
  resolveGuiSafeInstalledMcpLaunchConfig,
  resolveMcpLaunchConfig,
  type McpLaunchConfig
} from "../cursor-mcp/mcp-launch.js";

/**
 * Launch config for writing into AI-client MCP files.
 * Installed packages default to GUI-safe absolute node + CLI entry so Dock/GUI hosts work.
 * Development monorepo keeps pnpm --dir launch.
 */
export async function resolveRegistrationLaunchConfig(options: {
  workspace: string;
  guiSafe?: boolean;
}): Promise<McpLaunchConfig> {
  const mode = await resolveDefaultMcpLaunchMode();
  // Explicit guiSafe (integrations / init consent path) always prefers absolute
  // node + CLI entry so Dock/GUI hosts resolve without relying on interactive PATH.
  // Installed packages also default to gui-safe when guiSafe is left unspecified.
  const preferGuiSafe =
    options.guiSafe === true ||
    (options.guiSafe !== false && (mode === "installed" || isInstalledPairMeshExecution()));

  if (preferGuiSafe) {
    const nodeBin =
      readBrandedEnv({ aroko: "AROKO_NODE_BIN", pairmesh: "PAIRMESH_NODE_BIN" }) ||
      process.execPath;
    const cliEntryPath =
      readBrandedEnv({ aroko: "AROKO_CLI_ENTRY", pairmesh: "PAIRMESH_CLI_ENTRY" }) ||
      process.argv[1]?.replaceAll("\\", "/") ||
      "";
    if (cliEntryPath && (cliEntryPath.endsWith(".js") || cliEntryPath.includes("node_modules"))) {
      const gui = resolveGuiSafeInstalledMcpLaunchConfig({
        workspace: options.workspace,
        nodeBin,
        cliEntryPath
      });
      return {
        ...gui,
        env: { ...mcpStdioEnv(options.workspace), ...(gui.env ?? {}) }
      };
    }
  }

  return resolveMcpLaunchConfig({ workspace: options.workspace, mode });
}
