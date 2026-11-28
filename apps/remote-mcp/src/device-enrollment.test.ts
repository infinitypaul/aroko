import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { connectRemoteMcpDevice, saveDeviceCredentials } from "@pairmesh/client";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startRemoteMcpGateway } from "./http-server.js";
import { executeRemoteDeviceTool } from "@pairmesh/mcp/server";

describe("S24-5C device enrollment and connector", () => {
  const previousEnv = process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH;
  const previousHome = process.env.AROKO_HOME;

  beforeEach(() => {
    process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH = "1";
  });

  afterEach(() => {
    if (previousEnv === undefined) delete process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH;
    else process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH = previousEnv;
    if (previousHome === undefined) delete process.env.AROKO_HOME;
    else process.env.AROKO_HOME = previousHome;
  });

  it(
    "enrolls via device-code flow and connects outbound WS",
    async () => {
      const gateway = await startRemoteMcpGateway({ host: "127.0.0.1", port: 0 });
      const home = await mkdtemp(join(tmpdir(), "aroko-enroll-"));
      process.env.AROKO_HOME = home;

      try {
        const begin = await fetch(`${gateway.baseUrl}/device/enroll/begin`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ label: "lab-device" })
        });
        expect(begin.status).toBe(200);
        const started = (await begin.json()) as {
          deviceCode: string;
          userCode: string;
          verification_uri: string;
        };

      const login = await fetch(`${gateway.baseUrl}/api/portal/dev-login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ subject: "user_lab" })
      });
      const cookie = login.headers.get("set-cookie") ?? "";
      expect(cookie).toContain("aroko_portal_session=");

      const unauthVerify = await fetch(started.verification_uri, { redirect: "manual" });
      expect(unauthVerify.status).toBe(302);
      expect(unauthVerify.headers.get("location") ?? "").toContain("/portal/");

      const verifyPage = await fetch(started.verification_uri, { headers: { cookie } });
      expect(verifyPage.status).toBe(200);
      expect(await verifyPage.text()).toContain("Authorize this device");

      const spoof = await fetch(`${gateway.baseUrl}/device/enroll/verify`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", cookie },
        body: new URLSearchParams({
          user_code: started.userCode,
          subject: "gh_victim",
          decision: "approve"
        })
      });
      expect(spoof.status).toBe(200);

      const pollSpoof = await fetch(`${gateway.baseUrl}/device/enroll/poll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ device_code: started.deviceCode })
      });
      const spoofBody = (await pollSpoof.json()) as { subject?: string };
      // Form subject must be ignored — bound to portal session only.
      expect(spoofBody.subject).toBe("user_lab");

      const enrolled = spoofBody as {
        status: string;
        deviceId: string;
        deviceToken: string;
        subject: string;
      };
      expect(enrolled.status).toBe("approved");
      expect(enrolled.deviceId).toBeTruthy();
      expect(enrolled.deviceToken).toBeTruthy();

      // Credentials returned once.
      const replay = await fetch(`${gateway.baseUrl}/device/enroll/poll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ device_code: started.deviceCode })
      });
      expect(replay.status).toBe(400);

        await saveDeviceCredentials({
          gatewayUrl: gateway.baseUrl,
          deviceId: enrolled.deviceId,
          deviceToken: enrolled.deviceToken,
          subject: enrolled.subject,
          label: "lab-device",
          enrolledAt: new Date().toISOString()
        });

        const ac = new AbortController();
        let online = false;
        const connectPromise = connectRemoteMcpDevice({
          credentials: {
            gatewayUrl: gateway.baseUrl,
            deviceId: enrolled.deviceId,
            deviceToken: enrolled.deviceToken,
            subject: enrolled.subject,
            label: "lab-device",
            enrolledAt: new Date().toISOString()
          },
          signal: ac.signal,
          onOnline: () => {
            online = true;
          },
          onInvoke: async () => ({ ok: true })
        });

        await waitFor(() => gateway.hub.isOnline(enrolled.deviceId) && online, 5_000);

        // Bad token rejected (upgrade may briefly open before server closes 4401)
        const badUrl = new URL("/device", gateway.baseUrl.replace(/^http/, "ws"));
        badUrl.searchParams.set("deviceId", enrolled.deviceId);
        badUrl.searchParams.set("deviceToken", "wrong");
        const closeCode = await new Promise<number>((resolve, reject) => {
          const socket = new WebSocket(badUrl);
          const timer = setTimeout(() => reject(new Error("bad-token close timeout")), 2_000);
          socket.once("close", (code) => {
            clearTimeout(timer);
            resolve(code);
          });
          socket.once("error", () => {
            clearTimeout(timer);
            resolve(4401);
          });
        });
        expect(closeCode).toBe(4401);
        expect(gateway.hub.isOnline(enrolled.deviceId)).toBe(true);

        ac.abort();
        await connectPromise;
      } finally {
        await gateway.close();
        await rm(home, { recursive: true, force: true });
      }
    },
    20_000
  );

  it("direct enroll is blocked when production env disables dev auth", async () => {
    process.env.AROKO_REMOTE_MCP_ENV = "production";
    const gateway = await startRemoteMcpGateway({ host: "127.0.0.1", port: 0 });
    try {
      const response = await fetch(`${gateway.baseUrl}/device/enroll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ subject: "user_x", label: "x" })
      });
      expect(response.status).toBe(403);
    } finally {
      await gateway.close();
      delete process.env.AROKO_REMOTE_MCP_ENV;
    }
  });

  it("local executor rejects non-allowlisted tools even if grant says otherwise", async () => {
    await expect(
      executeRemoteDeviceTool({
        sessionManager: {} as never,
        toolName: "pairmesh_execute_process",
        args: {},
        grant: { peerAllowlist: [], scopes: ["mcp:ask"] }
      })
    ).rejects.toThrow(/tool_not_remotable/);
  });
});

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("timeout waiting for condition");
}
