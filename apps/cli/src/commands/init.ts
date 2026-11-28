import {
  defaultAgentName,
  detectMcpIntegrations,
  ensurePairMeshGitignore,
  findProjectConfigFile,
  initLocalConfig,
  registerMcpIntegrations,
  type McpIntegrationId,
  type PairMeshLocalConfig
} from "@pairmesh/client";
import { createInterface } from "node:readline";
import { flagValue, parsePortFlag } from "../args.js";
import { cliBinaryLabel } from "../cli-brand.js";
import { resolveInitWorkspacePath } from "../workspace.js";

function hasFlag(flags: Record<string, string>, name: string): boolean {
  return flags[name] === "true";
}

function parseProviderList(raw: string | undefined): McpIntegrationId[] {
  if (!raw?.trim()) {
    return [];
  }
  return raw
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean) as McpIntegrationId[];
}

async function promptLine(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (value) => {
      rl.close();
      resolve(value.trim());
    });
  });
}

/**
 * Interactive MCP registration after init.
 * Non-interactive / --no-mcp: preserve prior behavior (print cursor setup next step only).
 * --mcp-integrations cursor,claude-desktop: explicit non-interactive consent list.
 */
async function maybeRegisterMcpIntegrations(options: {
  workspace: string;
  bin: string;
  flags: Record<string, string>;
}): Promise<void> {
  if (hasFlag(options.flags, "no-mcp") || hasFlag(options.flags, "skip-mcp")) {
    return;
  }

  const explicit = parseProviderList(
    flagValue(options.flags, "mcp-integrations") ?? flagValue(options.flags, "mcp")
  );
  const interactive = process.stdin.isTTY && process.stdout.isTTY;

  if (!interactive && explicit.length === 0) {
    return;
  }

  const detected = await detectMcpIntegrations(options.workspace);
  const candidates = detected.filter(
    (row) => row.id !== "codex" && (row.installed || row.id === "cursor")
  );

  let selected: McpIntegrationId[] = explicit;

  if (interactive && explicit.length === 0) {
    console.log("");
    console.log("MCP integrations (optional)");
    console.log("");
    console.log(
      "Register Aroko as a local MCP server so your AI client can discover peers and collaborate."
    );
    console.log("Approvals stay in the local Inbox — there is no MCP approve tool.");
    console.log("");
    if (candidates.length === 0) {
      console.log("No supported AI environments detected. You can register later:");
      console.log(`  ${options.bin} integrations setup --providers cursor --write`);
      return;
    }
    console.log("Detected / recommended:");
    candidates.forEach((row, index) => {
      const host = row.installed ? "installed" : "recommended";
      console.log(
        `  ${index + 1}. ${row.label} [${row.scope}] (${host}) → ${row.inspection.targetPath}`
      );
      console.log(`     ${row.description}`);
    });
    console.log("");
    console.log("Enter numbers (comma-separated), 'all', or press Enter to skip.");
    const answer = await promptLine("> ");
    if (!answer) {
      console.log("Skipped MCP registration. Later:");
      console.log(`  ${options.bin} cursor setup --write`);
      console.log(`  ${options.bin} integrations list`);
      return;
    }
    if (answer.toLowerCase() === "all") {
      selected = candidates.map((row) => row.id);
    } else {
      selected = answer
        .split(/[,\s]+/)
        .map((part) => Number.parseInt(part, 10))
        .filter((n) => Number.isFinite(n) && n >= 1 && n <= candidates.length)
        .map((n) => candidates[n - 1]!.id);
    }
    if (selected.length === 0) {
      console.log("No valid selection — skipped MCP registration.");
      return;
    }

    const userScoped = selected.filter((id) => {
      const row = candidates.find((c) => c.id === id);
      return row?.scope === "user";
    });
    console.log("");
    console.log("Will modify:");
    for (const id of selected) {
      const row = candidates.find((c) => c.id === id) ?? detected.find((c) => c.id === id);
      console.log(`  - ${row?.label ?? id}: ${row?.inspection.targetPath}`);
    }
    if (userScoped.length > 0) {
      console.log("");
      console.log(
        "Note: Claude Desktop uses a user-level config file (not this repo). Unrelated MCP servers in that file are preserved."
      );
    }
    console.log("");
    const confirm = await promptLine("Proceed with MCP registration? [y/N] ");
    if (confirm.toLowerCase() !== "y" && confirm.toLowerCase() !== "yes") {
      console.log("Cancelled MCP registration.");
      return;
    }
  }

  if (selected.length === 0) {
    return;
  }

  console.log("");
  const results = await registerMcpIntegrations({
    workspace: options.workspace,
    ids: selected,
    write: true,
    force: hasFlag(options.flags, "force"),
    guiSafe: true
  });
  for (const result of results) {
    console.log(`[${result.id}] ${result.message}`);
    if (result.restartHint && (result.changed || result.status === "configured")) {
      console.log(`  ${result.restartHint}`);
    }
  }
}

export async function runInitCommand(flags: Record<string, string>): Promise<void> {
  const workspace = resolveInitWorkspacePath(flagValue(flags, "workspace"));
  const bin = cliBinaryLabel();
  const hasUpdateFlags = Boolean(
    flagValue(flags, "name") ||
    flagValue(flags, "port") ||
    flagValue(flags, "provider") ||
    flagValue(flags, "mode")
  );

  const existingConfigPath = await findProjectConfigFile(workspace);
  if (existingConfigPath && !hasUpdateFlags) {
    console.log("Aroko is already initialized for this project.");
    console.log("");
    console.log("Config:");
    console.log("  .pairmesh/config.json");
    console.log("");
    console.log("Next:");
    console.log(`  ${bin} integrations setup --providers cursor --write`);
    console.log(`  ${bin} connect`);
    await maybeRegisterMcpIntegrations({ workspace, bin, flags });
    return;
  }

  const agentName = flagValue(flags, "name") ?? defaultAgentName(workspace);
  const port = parsePortFlag(flagValue(flags, "port")) ?? "auto";
  const provider = (flagValue(flags, "provider") ??
    "cursor") as PairMeshLocalConfig["codingAgent"]["provider"];
  const mode = (flagValue(flags, "mode") ?? "ask") as PairMeshLocalConfig["codingAgent"]["mode"];

  const config = await initLocalConfig({
    workspace,
    agentName,
    port,
    provider,
    mode
  });

  const gitignore = await ensurePairMeshGitignore(workspace);

  const projectName = workspace.split(/[/\\]/).filter(Boolean).pop() ?? workspace;
  const portLabel = config.agent.port === "auto" ? "auto" : String(config.agent.port);
  const providerLabel =
    config.codingAgent.provider.charAt(0).toUpperCase() + config.codingAgent.provider.slice(1);

  console.log("Aroko initialized");
  console.log("");
  console.log(`Project: ${projectName}`);
  console.log(`Agent: ${config.agent.name}`);
  console.log(`Coding agent: ${providerLabel}`);
  console.log(`Port: ${portLabel}`);
  console.log("");
  console.log("Created:");
  console.log("  .pairmesh/config.json");
  console.log("");
  console.log("Protected local state:");
  console.log("  .pairmesh/");
  if (gitignore.warning) {
    console.log("");
    console.log(gitignore.warning);
  }

  await maybeRegisterMcpIntegrations({ workspace, bin, flags });

  console.log("");
  console.log("Next:");
  if (!process.stdin.isTTY || hasFlag(flags, "no-mcp") || hasFlag(flags, "skip-mcp")) {
    console.log(`  ${bin} integrations setup --providers cursor --write`);
  }
  console.log(`  ${bin} connect`);
}
