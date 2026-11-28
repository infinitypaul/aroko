import { afterEach, describe, expect, it } from "vitest";
import { LocalStateStore, SessionManager } from "@pairmesh/client";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachLocalBridgeDevice } from "./local-bridge.js";
import { createPkcePair } from "./oauth.js";
import { startRemoteMcpGateway, type RemoteMcpGateway } from "./http-server.js";
import { isRemoteMcpToolAllowed, REMOTE_MCP_TOOL_DENYLIST } from "@pairmesh/mcp/server";

const gateways: RemoteMcpGateway[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (gateways.length > 0) {
    const gateway = gateways.pop();
    await gateway?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function boot(): Promise<RemoteMcpGateway> {
  const gateway = await startRemoteMcpGateway({ host: "127.0.0.1", port: 0 });
  gateways.push(gateway);
  return gateway;
}

async function makeManager(): Promise<SessionManager> {
  const dir = await mkdtemp(join(tmpdir(), "aroko-rmcp-"));
  tempDirs.push(dir);
  const store = new LocalStateStore({ stateFilePath: join(dir, "state.json") });
  return new SessionManager({ stateStore: store, workspaceRoot: dir });
}

describe("remote allowlist", () => {
  it("denies execute_process remotely", () => {
    expect(isRemoteMcpToolAllowed("pairmesh_execute_process")).toBe(false);
    expect(REMOTE_MCP_TOOL_DENYLIST).toContain("pairmesh_execute_process");
  });
});

describe("Plane B Remote MCP gateway", () => {
  it("requires bearer auth and publishes PRM", async () => {
    const gateway = await boot();
    const unauth = await fetch(`${gateway.baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate") ?? "").toContain("resource_metadata");

    const prm = await fetch(`${gateway.baseUrl}/.well-known/oauth-protected-resource`);
    expect(prm.status).toBe(200);
    const prmJson = (await prm.json()) as { resource: string; authorization_servers: string[] };
    expect(prmJson.resource).toBe(`${gateway.baseUrl}/mcp`);
    expect(prmJson.authorization_servers).toEqual([gateway.baseUrl]);
  });

  it("issues tokens via PKCE and rejects auth code replay", async () => {
    const gateway = await boot();
    const seeded = gateway.oauth.seedTestPrincipal({ peers: ["agent-b"] });
    const pkce = createPkcePair();
    const authorize = new URL(`${gateway.baseUrl}/oauth/authorize`);
    authorize.searchParams.set("response_type", "code");
    authorize.searchParams.set("client_id", "aroko-dev-public");
    authorize.searchParams.set("redirect_uri", "http://127.0.0.1/callback");
    authorize.searchParams.set("code_challenge", pkce.challenge);
    authorize.searchParams.set("code_challenge_method", "S256");
    authorize.searchParams.set("grant_id", seeded.grantId);
    authorize.searchParams.set("subject", seeded.subject);
    authorize.searchParams.set("scope", "mcp:status mcp:peers");
    const redirected = await fetch(authorize, { redirect: "manual" });
    expect(redirected.status).toBe(302);
    const location = redirected.headers.get("location");
    expect(location).toBeTruthy();
    const code = new URL(location!).searchParams.get("code");
    expect(code).toBeTruthy();

    const tokenBody = new URLSearchParams({
      grant_type: "authorization_code",
      code: code!,
      redirect_uri: "http://127.0.0.1/callback",
      client_id: "aroko-dev-public",
      code_verifier: pkce.verifier
    });
    const tokenRes = await fetch(`${gateway.baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: tokenBody
    });
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as { access_token: string; refresh_token: string };
    expect(tokens.access_token).toBeTruthy();

    const replay = await fetch(`${gateway.baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: tokenBody
    });
    expect(replay.status).toBe(400);
  });

  it("lists allowlisted tools and enforces peer grant + revoke", async () => {
    const gateway = await boot();
    const manager = await makeManager();
    const seeded = gateway.oauth.seedTestPrincipal({ peers: ["agent-b"] });
    const detach = attachLocalBridgeDevice({
      hub: gateway.hub,
      deviceId: seeded.deviceId,
      sessionManager: manager
    });
    try {
      const pkce = createPkcePair();
      const code = gateway.oauth.issueAuthorizationCode({
        subject: seeded.subject,
        clientId: "aroko-dev-public",
        redirectUri: "http://127.0.0.1/callback",
        codeChallenge: pkce.challenge,
        grantId: seeded.grantId,
        scopes: ["mcp:status", "mcp:peers", "mcp:ask"]
      });
      const tokenRes = await fetch(`${gateway.baseUrl}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: "http://127.0.0.1/callback",
          client_id: "aroko-dev-public",
          code_verifier: pkce.verifier
        })
      });
      const tokens = (await tokenRes.json()) as { access_token: string };

      const init = await fetch(`${gateway.baseUrl}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokens.access_token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream"
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "test", version: "0" }
          }
        })
      });
      expect(init.status).toBeLessThan(500);

      const list = await fetch(`${gateway.baseUrl}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokens.access_token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })
      });
      const listText = await list.text();
      expect(listText).toContain("pairmesh_list_peers");
      expect(listText).not.toContain("pairmesh_execute_process");

      await expect(
        gateway.hub.invoke({
          deviceId: seeded.deviceId,
          toolName: "pairmesh_ask",
          args: { peer: "mallory", request: "x", intent: "inspect" },
          grant: gateway.store.getActiveGrant(seeded.grantId)!
        })
      ).rejects.toThrow(/peer_denied/);

      gateway.oauth.revoke(tokens.access_token);
      const afterRevoke = await fetch(`${gateway.baseUrl}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokens.access_token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} })
      });
      expect(afterRevoke.status).toBe(401);
    } finally {
      detach();
    }
  });

  it("isolates grants across subjects", async () => {
    const gateway = await boot();
    const a = gateway.oauth.seedTestPrincipal({ subject: "user_a", peers: ["peer-a"] });
    const b = gateway.oauth.seedTestPrincipal({ subject: "user_b", peers: ["peer-b"] });
    expect(a.grantId).not.toBe(b.grantId);
    expect(gateway.store.getActiveGrant(a.grantId)?.subject).toBe("user_a");
    expect(gateway.store.getActiveGrant(b.grantId)?.subject).toBe("user_b");
    gateway.store.grants.get(a.grantId)!.revokedAt = new Date().toISOString();
    expect(gateway.store.getActiveGrant(a.grantId)).toBeUndefined();
    expect(gateway.store.getActiveGrant(b.grantId)).toBeTruthy();
  });
});
