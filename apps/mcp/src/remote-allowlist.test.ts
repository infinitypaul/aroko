import { describe, expect, it } from "vitest";
import {
  REMOTE_MCP_TOOL_ALLOWLIST,
  REMOTE_MCP_TOOL_DENYLIST,
  isRemoteMcpToolAllowed
} from "./remote-allowlist.js";

describe("remote MCP allowlist", () => {
  it("allows core collaboration tools", () => {
    expect(isRemoteMcpToolAllowed("pairmesh_list_peers")).toBe(true);
    expect(isRemoteMcpToolAllowed("pairmesh_ask")).toBe(true);
    expect(isRemoteMcpToolAllowed("pairmesh_propose_change")).toBe(true);
    expect(REMOTE_MCP_TOOL_ALLOWLIST.length).toBeGreaterThan(10);
  });

  it("never allows execute_process or receiver admin tools", () => {
    expect(isRemoteMcpToolAllowed("pairmesh_execute_process")).toBe(false);
    for (const name of REMOTE_MCP_TOOL_DENYLIST) {
      expect(isRemoteMcpToolAllowed(name)).toBe(false);
    }
  });
});
