import { WebSocket, WebSocketServer } from "ws";
import type { Server } from "node:http";
import { sha256 } from "./store.js";
import type { DeviceRpcRequest, DeviceRpcResponse, RemoteMcpGrant } from "./types.js";
import type { RemoteMcpStore } from "./store.js";

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface ConnectedDevice {
  deviceId: string;
  socket: WebSocket;
  pending: Map<string, PendingCall>;
}

export class DeviceHub {
  private readonly devices = new Map<string, ConnectedDevice>();
  private wss?: WebSocketServer;

  constructor(private readonly store: RemoteMcpStore) {}

  attach(server: Server, path = "/device"): void {
    this.wss = new WebSocketServer({ server, path });
    this.wss.on("connection", (socket, req) => {
      void this.onConnection(socket, req.url ?? "");
    });
  }

  isOnline(deviceId: string): boolean {
    const entry = this.devices.get(deviceId);
    return Boolean(entry && entry.socket.readyState === WebSocket.OPEN);
  }

  close(): void {
    for (const entry of this.devices.values()) {
      for (const pending of entry.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("hub_closed"));
      }
      try {
        entry.socket.close(1001, "hub_closed");
      } catch {
        // ignore
      }
    }
    this.devices.clear();
    this.wss?.close();
    this.wss = undefined;
  }

  async invoke(options: {
    deviceId: string;
    toolName: string;
    args: Record<string, unknown>;
    grant: RemoteMcpGrant;
    timeoutMs?: number;
  }): Promise<unknown> {
    const entry = this.devices.get(options.deviceId);
    if (!entry || entry.socket.readyState !== WebSocket.OPEN) {
      throw new Error(`device_offline:${options.deviceId}`);
    }
    const requestId = `rpc_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const payload: DeviceRpcRequest = {
      type: "invoke",
      requestId,
      toolName: options.toolName,
      args: options.args,
      grant: {
        grantId: options.grant.grantId,
        peerAllowlist: options.grant.peerAllowlist,
        scopes: options.grant.scopes
      }
    };
    const timeoutMs = options.timeoutMs ?? 120_000;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        entry.pending.delete(requestId);
        reject(new Error(`device_timeout:${requestId}`));
      }, timeoutMs);
      entry.pending.set(requestId, { resolve, reject, timer });
      entry.socket.send(JSON.stringify(payload));
    });
  }

  /** Local-bridge: register an in-process handler without WebSocket. */
  registerLocalBridge(
    deviceId: string,
    handler: (req: DeviceRpcRequest) => Promise<unknown>
  ): () => void {
    const fakeSocket = {
      readyState: WebSocket.OPEN,
      send: (data: string) => {
        const req = JSON.parse(data) as DeviceRpcRequest;
        const entry = this.devices.get(deviceId);
        if (!entry) return;
        void handler(req)
          .then((result) => {
            const pending = entry.pending.get(req.requestId);
            if (!pending) return;
            clearTimeout(pending.timer);
            entry.pending.delete(req.requestId);
            pending.resolve(result);
          })
          .catch((error: unknown) => {
            const pending = entry.pending.get(req.requestId);
            if (!pending) return;
            clearTimeout(pending.timer);
            entry.pending.delete(req.requestId);
            pending.reject(error instanceof Error ? error : new Error(String(error)));
          });
      }
    } as unknown as WebSocket;
    this.devices.set(deviceId, { deviceId, socket: fakeSocket, pending: new Map() });
    this.store.record({ type: "device.bridge_online", deviceId });
    return () => {
      this.devices.delete(deviceId);
      this.store.record({ type: "device.bridge_offline", deviceId });
    };
  }

  private async onConnection(socket: WebSocket, url: string): Promise<void> {
    const parsed = new URL(url, "http://localhost");
    const deviceId = parsed.searchParams.get("deviceId") ?? "";
    const deviceToken = parsed.searchParams.get("deviceToken") ?? "";
    const device = this.store.devices.get(deviceId);
    if (!device || device.revokedAt || device.deviceSecretHash !== sha256(deviceToken)) {
      this.store.record({
        type: "device.auth_failed",
        deviceId,
        detail: "invalid_device_credentials"
      });
      socket.close(4401, "unauthorized");
      return;
    }
    const prior = this.devices.get(deviceId);
    if (prior) {
      for (const pending of prior.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("device_replaced"));
      }
      prior.socket.close(4400, "replaced");
    }
    const entry: ConnectedDevice = { deviceId, socket, pending: new Map() };
    this.devices.set(deviceId, entry);
    device.lastSeenAt = new Date().toISOString();
    this.store.record({ type: "device.online", deviceId, subject: device.subject });

    socket.on("message", (raw) => {
      let message: DeviceRpcResponse;
      try {
        message = JSON.parse(String(raw)) as DeviceRpcResponse;
      } catch {
        return;
      }
      const pending = entry.pending.get(message.requestId);
      if (!pending) return;
      clearTimeout(pending.timer);
      entry.pending.delete(message.requestId);
      if (message.type === "error") {
        pending.reject(new Error(message.error?.message ?? "device_error"));
        return;
      }
      pending.resolve(message.result);
    });

    socket.on("close", () => {
      if (this.devices.get(deviceId)?.socket === socket) {
        for (const pending of entry.pending.values()) {
          clearTimeout(pending.timer);
          pending.reject(new Error("device_disconnected"));
        }
        this.devices.delete(deviceId);
        this.store.record({ type: "device.offline", deviceId });
      }
    });
  }
}
