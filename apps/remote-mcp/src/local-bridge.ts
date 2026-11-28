import {
  executeRemoteDeviceTool,
  type RemoteMcpScope
} from "@pairmesh/mcp/server";
import type { SessionManager } from "@pairmesh/client";
import type { DeviceHub } from "./device-hub.js";
import type { DeviceRpcRequest } from "./types.js";

/**
 * In-process device executor for tests / local-bridge mode.
 * Reuses SessionManager tool handlers with remote allowlist + grant checks.
 */
export function attachLocalBridgeDevice(options: {
  hub: DeviceHub;
  deviceId: string;
  sessionManager: SessionManager;
  deviceScopes?: RemoteMcpScope[];
}): () => void {
  const deviceScopes = options.deviceScopes;

  return options.hub.registerLocalBridge(options.deviceId, async (req: DeviceRpcRequest) => {
    return executeRemoteDeviceTool({
      sessionManager: options.sessionManager,
      toolName: req.toolName,
      args: req.args,
      grant: req.grant,
      deviceScopes
    });
  });
}
