import {
  detectMcpIntegrations,
  getMcpIntegrationProvider,
  MCP_INTEGRATION_PROVIDERS,
  registerMcpIntegrations,
  type McpIntegrationId
} from "@pairmesh/client";
import { flagValue } from "../args.js";
import { cliBinaryLabel, productDisplayName } from "../cli-brand.js";
import { resolveCommandWorkspace } from "../workspace.js";

function hasFlag(flags: Record<string, string>, name: string): boolean {
  return flags[name] === "true";
}

function parseIds(raw: string | undefined): McpIntegrationId[] {
  if (!raw?.trim()) {
    return [];
  }
  return raw
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean) as McpIntegrationId[];
}

export async function runIntegrationsCommand(
  action: string,
  flags: Record<string, string> = {}
): Promise<void> {
  const workspace = await resolveCommandWorkspace(flagValue(flags, "workspace"));
  const bin = cliBinaryLabel();
  const product = productDisplayName();
  const write = hasFlag(flags, "write");
  const force = hasFlag(flags, "force");

  if (action === "list" || action === "status") {
    console.log(`${product} MCP integrations`);
    console.log("");
    console.log(`Workspace: ${workspace}`);
    console.log("");
    const detected = await detectMcpIntegrations(workspace);
    for (const row of detected) {
      const mark = row.installed ? "detected" : "not detected";
      console.log(
        `- ${row.label} (${row.id}) [${row.scope}] — host ${mark}; MCP ${row.inspection.status}`
      );
      console.log(`    ${row.inspection.targetPath}`);
      if (row.inspection.status === "unsupported") {
        console.log(`    ${row.inspection.message}`);
      }
    }
    console.log("");
    console.log(
      "Requester MCP ≠ coding-agent receiver. Receiver setup: `aroko claude setup` (Claude Code)."
    );
    console.log(`Register: ${bin} integrations setup --providers cursor --write`);
    return;
  }

  if (action === "setup") {
    const ids = parseIds(flagValue(flags, "providers") ?? flagValue(flags, "provider"));
    if (ids.length === 0) {
      console.log("Specify providers to register.");
      console.log("");
      console.log(`  ${bin} integrations setup --providers cursor --write`);
      console.log(
        `  Supported: ${MCP_INTEGRATION_PROVIDERS.map((provider) => provider.id).join(", ")}`
      );
      process.exitCode = 1;
      return;
    }
    for (const id of ids) {
      if (!getMcpIntegrationProvider(id)) {
        console.log(`Unknown provider: ${id}`);
        process.exitCode = 1;
        return;
      }
    }
    const results = await registerMcpIntegrations({ workspace, ids, write, force, guiSafe: true });
    for (const result of results) {
      console.log(`[${result.id}] ${result.message}`);
      if (result.restartHint && result.changed) {
        console.log(`  Next: ${result.restartHint}`);
      }
      if (!write) {
        console.log(`  Dry run — add --write to apply.`);
      }
      if (result.status === "conflict") {
        process.exitCode = 1;
      }
    }
    return;
  }

  if (action === "remove") {
    const ids = parseIds(flagValue(flags, "providers") ?? flagValue(flags, "provider"));
    if (ids.length === 0) {
      console.log(`  ${bin} integrations remove --providers cursor --write`);
      process.exitCode = 1;
      return;
    }
    for (const id of ids) {
      const provider = getMcpIntegrationProvider(id);
      if (!provider) {
        console.log(`Unknown provider: ${id}`);
        process.exitCode = 1;
        continue;
      }
      const result = await provider.remove({ workspace, write, force });
      console.log(`[${result.id}] ${result.message}`);
    }
    return;
  }

  console.log(`Unknown integrations action. Usage:`);
  console.log(`  ${bin} integrations list`);
  console.log(`  ${bin} integrations setup --providers cursor[,claude-desktop] --write`);
  console.log(`  ${bin} integrations remove --providers cursor --write`);
  process.exitCode = 1;
}
