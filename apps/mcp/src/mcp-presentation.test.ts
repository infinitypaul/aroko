import { InMemoryTransport, type CallToolResult } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { LocalStateStore, SessionManager } from "@pairmesh/client";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import {
  appendNaturalCollaborationIds,
  createPairMeshMcpServer,
  presentActionWireText
} from "./create-server.js";
import { toolSuccess } from "./errors.js";

function textBlocks(result: CallToolResult): string[] {
  return (result.content ?? [])
    .filter((part): part is { type: "text"; text: string } => part.type === "text")
    .map((part) => part.text);
}

describe("MCP text presentation", () => {
  it("does not dump raw JSON into tool text content", () => {
    const result = toolSuccess({ connected: false, pairmeshBuildId: "x" }, "Not connected.");
    const texts = textBlocks(result);
    expect(texts).toEqual(["Not connected."]);
    expect(result.structuredContent).toMatchObject({ connected: false });
  });

  it("pairmesh_status text stays human and omits JSON blobs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pairmesh-mcp-text-"));
    const manager = new SessionManager({
      stateStore: new LocalStateStore({ stateFilePath: join(dir, "state.json") })
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createPairMeshMcpServer(manager);
    await server.connect(serverTransport);
    const client = new Client({ name: "text-test", version: "0.0.0" });
    await client.connect(clientTransport);
    try {
      const result = await client.callTool({ name: "pairmesh_status", arguments: {} });
      const texts = textBlocks(result as CallToolResult);
      expect(texts).toHaveLength(1);
      expect(texts[0]).toMatch(/Not connected|Connected/);
      expect(texts[0]).not.toMatch(/^\s*\{/);
      expect(texts.join("\n")).not.toContain('"pairmeshBuildId"');
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("presentActionWireText always includes actionId for executing and approval_required", () => {
    const executing = presentActionWireText({
      actionId: "act_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      status: "executing"
    });
    expect(executing).toContain("act_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    expect(executing).toMatch(/wait_for_action|action_status/);
    expect(executing).not.toBe("Action executing.");

    const approval = presentActionWireText({
      actionId: "act_bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee",
      status: "approval_required"
    });
    expect(approval).toContain("act_bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee");
    expect(approval).toMatch(/Approve Once|approval_required/);
    expect(approval).toMatch(/no MCP approve/i);
  });

  it("appendNaturalCollaborationIds adds missing request/thread/action ids once", () => {
    const base = "backend-agent\n\n✓ Completed\n\nSummary here.";
    const withIds = appendNaturalCollaborationIds(base, {
      requestId: "req_11111111-1111-1111-1111-111111111111",
      threadId: "thr_22222222-2222-2222-2222-222222222222"
    });
    expect(withIds).toContain("req_11111111-1111-1111-1111-111111111111");
    expect(withIds).toContain("thr_22222222-2222-2222-2222-222222222222");
    const again = appendNaturalCollaborationIds(withIds, {
      requestId: "req_11111111-1111-1111-1111-111111111111",
      threadId: "thr_22222222-2222-2222-2222-222222222222"
    });
    expect(again).toBe(withIds);
  });
});
