import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initLocalConfig } from "../local-config/index.js";
import {
  classifyAgainstProposed,
  readJsonMcpFile,
  removeJsonMcpServer,
  writeJsonMcpServer
} from "./mcp-json-file.js";
import { registerMcpIntegrations } from "./providers.js";

const previousHome = process.env.AROKO_HOME;
const previousPairHome = process.env.PAIRMESH_HOME;

afterEach(() => {
  if (previousHome === undefined) {
    delete process.env.AROKO_HOME;
  } else {
    process.env.AROKO_HOME = previousHome;
  }
  if (previousPairHome === undefined) {
    delete process.env.PAIRMESH_HOME;
  } else {
    process.env.PAIRMESH_HOME = previousPairHome;
  }
  delete process.env.AROKO_LAUNCH_MODE;
  delete process.env.PAIRMESH_LAUNCH_MODE;
});

async function makeWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "aroko-integrations-"));
  process.env.AROKO_HOME = join(dir, "home");
  process.env.PAIRMESH_HOME = process.env.AROKO_HOME;
  process.env.AROKO_LAUNCH_MODE = "installed";
  process.env.PAIRMESH_LAUNCH_MODE = "installed";
  await initLocalConfig({
    workspace: dir,
    agentName: "test-agent",
    port: "auto",
    provider: "cursor",
    mode: "ask"
  });
  return dir;
}

describe("MCP JSON merge safety", () => {
  it("preserves unrelated MCP servers and is idempotent", async () => {
    const workspace = await makeWorkspace();
    const target = join(workspace, ".cursor", "mcp.json");
    await mkdir(join(workspace, ".cursor"), { recursive: true });
    await writeFile(
      target,
      `${JSON.stringify(
        {
          mcpServers: {
            github: { command: "gh-mcp", args: [] },
            other: { command: "keep-me" }
          }
        },
        null,
        2
      )}\n`,
      "utf8"
    );

    const proposed = {
      type: "stdio" as const,
      command: "aroko",
      args: ["mcp"],
      cwd: ".",
      env: {
        AROKO_PROJECT_ROOT: workspace,
        PAIRMESH_PROJECT_ROOT: workspace
      }
    };

    const first = await writeJsonMcpServer({
      targetPath: target,
      proposed,
      preferredShape: "mcpServers"
    });
    expect(first.changed).toBe(true);

    const parsed = JSON.parse(await readFile(target, "utf8")) as {
      mcpServers: Record<string, { command: string }>;
    };
    expect(parsed.mcpServers.github.command).toBe("gh-mcp");
    expect(parsed.mcpServers.other.command).toBe("keep-me");
    expect(parsed.mcpServers.aroko.command).toBe("aroko");

    const second = await writeJsonMcpServer({
      targetPath: target,
      proposed,
      preferredShape: "mcpServers"
    });
    expect(second.changed).toBe(false);
    expect(second.status).toBe("configured");

    const state = await readJsonMcpFile(target);
    expect(classifyAgainstProposed(state, proposed)).toBe("configured");

    const removed = await removeJsonMcpServer({ targetPath: target, write: true });
    expect(removed.changed).toBe(true);
    const after = JSON.parse(await readFile(target, "utf8")) as {
      mcpServers: Record<string, unknown>;
    };
    expect(after.mcpServers.aroko).toBeUndefined();
    expect(after.mcpServers.github).toBeTruthy();
  });

  it("refuses malformed JSON without clobbering", async () => {
    const workspace = await makeWorkspace();
    const target = join(workspace, ".windsurf", "mcp.json");
    await mkdir(join(workspace, ".windsurf"), { recursive: true });
    await writeFile(target, "{ not-json", "utf8");
    const result = await writeJsonMcpServer({
      targetPath: target,
      proposed: {
        type: "stdio",
        command: "aroko",
        args: ["mcp"],
        env: { AROKO_PROJECT_ROOT: workspace, PAIRMESH_PROJECT_ROOT: workspace }
      },
      preferredShape: "mcpServers"
    });
    expect(result.status).toBe("invalid");
    expect(result.changed).toBe(false);
    expect(await readFile(target, "utf8")).toBe("{ not-json");
  });
});

describe("registerMcpIntegrations", () => {
  it("registers cursor without touching global paths", async () => {
    const workspace = await makeWorkspace();
    const results = await registerMcpIntegrations({
      workspace,
      ids: ["cursor"],
      write: true,
      guiSafe: false
    });
    expect(results).toHaveLength(1);
    expect(results[0]?.changed).toBe(true);
    const raw = await readFile(join(workspace, ".cursor", "mcp.json"), "utf8");
    const parsed = JSON.parse(raw) as { mcpServers: { aroko: { env?: Record<string, string> } } };
    expect(parsed.mcpServers.aroko.env?.AROKO_PROJECT_ROOT).toBe(workspace);
  });

  it("marks codex as unsupported for auto-write", async () => {
    const workspace = await makeWorkspace();
    const results = await registerMcpIntegrations({
      workspace,
      ids: ["codex"],
      write: true
    });
    expect(results[0]?.status).toBe("unsupported");
    expect(results[0]?.changed).toBe(false);
  });
});
