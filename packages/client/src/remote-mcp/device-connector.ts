import { WebSocket } from "ws";
import type { StoredDeviceCredential } from "./device-credentials.js";

export interface DeviceInvokeRequest {
  type: "invoke";
  requestId: string;
  toolName: string;
  args: Record<string, unknown>;
  grant: {
    grantId: string;
    peerAllowlist: string[];
    scopes: string[];
  };
}

export interface ConnectRemoteMcpDeviceOptions {
  credentials: StoredDeviceCredential;
  onInvoke: (request: DeviceInvokeRequest) => Promise<unknown>;
  onOnline?: () => void;
  onOffline?: (reason: string) => void;
  signal?: AbortSignal;
}

/**
 * Outbound authenticated WebSocket to the Remote MCP gateway device hub.
 * Credentials travel as query params over the TLS/local channel established by the gateway URL.
 */
export async function connectRemoteMcpDevice(
  options: ConnectRemoteMcpDeviceOptions
): Promise<void> {
  if (options.signal?.aborted) {
    options.onOffline?.("aborted");
    return;
  }

  const { credentials } = options;
  const wsUrl = new URL("/device", credentials.gatewayUrl.replace(/^http/, "ws"));
  wsUrl.searchParams.set("deviceId", credentials.deviceId);
  wsUrl.searchParams.set("deviceToken", credentials.deviceToken);

  const socket = new WebSocket(wsUrl);

  await new Promise<void>((resolve, reject) => {
    if (options.signal?.aborted) {
      socket.close();
      reject(new Error("aborted"));
      return;
    }
    const onAbort = () => {
      socket.close();
      reject(new Error("aborted"));
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    socket.once("open", () => {
      options.signal?.removeEventListener("abort", onAbort);
      resolve();
    });
    socket.once("error", (error) => {
      options.signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
  });

  options.onOnline?.();

  socket.on("message", (raw) => {
    void (async () => {
      let request: DeviceInvokeRequest;
      try {
        request = JSON.parse(String(raw)) as DeviceInvokeRequest;
      } catch {
        return;
      }
      if (request.type !== "invoke" || !request.requestId) return;
      try {
        const result = await options.onInvoke(request);
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "result", requestId: request.requestId, result }));
        }
      } catch (error) {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(
            JSON.stringify({
              type: "error",
              requestId: request.requestId,
              error: {
                code: "device_reject",
                message: error instanceof Error ? error.message : String(error)
              }
            })
          );
        }
      }
    })();
  });

  await new Promise<void>((resolve) => {
    let settled = false;
    const shutdown = (reason: string) => {
      if (settled) return;
      settled = true;
      options.onOffline?.(reason);
      options.signal?.removeEventListener("abort", onAbort);
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close();
      }
      resolve();
    };
    const onAbort = () => shutdown("aborted");
    if (options.signal?.aborted) {
      shutdown("aborted");
      return;
    }
    options.signal?.addEventListener("abort", onAbort);
    socket.once("close", () => shutdown("closed"));
    socket.once("error", () => shutdown("error"));
  });
}
