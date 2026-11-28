import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isPeerAuthorizedByGrant } from "@pairmesh/mcp/server";
import { startRemoteMcpGateway } from "./http-server.js";

describe("S24-5H security remediation", () => {
  const previousEnv = process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH;
  const previousRemoteEnv = process.env.AROKO_REMOTE_MCP_ENV;

  beforeEach(() => {
    process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH = "1";
    delete process.env.AROKO_REMOTE_MCP_ENV;
  });

  afterEach(() => {
    if (previousEnv === undefined) delete process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH;
    else process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH = previousEnv;
    if (previousRemoteEnv === undefined) delete process.env.AROKO_REMOTE_MCP_ENV;
    else process.env.AROKO_REMOTE_MCP_ENV = previousRemoteEnv;
  });

  it("rejects unauthenticated enrollment approval", async () => {
    const gateway = await startRemoteMcpGateway({ host: "127.0.0.1", port: 0 });
    try {
      const begin = await fetch(`${gateway.baseUrl}/device/enroll/begin`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "x" })
      });
      const started = (await begin.json()) as { userCode: string };
      const approve = await fetch(`${gateway.baseUrl}/device/enroll/verify`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          user_code: started.userCode,
          subject: "gh_victim",
          decision: "approve"
        })
      });
      expect(approve.status).toBe(401);
    } finally {
      await gateway.close();
    }
  });

  it("rejects unauthenticated device revoke", async () => {
    const gateway = await startRemoteMcpGateway({ host: "127.0.0.1", port: 0 });
    try {
      const enrolled = gateway.enrollment.enrollDirect({
        subject: "user_a",
        label: "dev"
      });
      const revoke = await fetch(`${gateway.baseUrl}/device/revoke`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceId: enrolled.deviceId })
      });
      expect(revoke.status).toBe(401);
    } finally {
      await gateway.close();
    }
  });

  it("blocks grant_id authorize shortcut in production", async () => {
    process.env.AROKO_REMOTE_MCP_ENV = "production";
    const gateway = await startRemoteMcpGateway({ host: "127.0.0.1", port: 0 });
    try {
      // seedTestPrincipal also blocked in production — create grant via store after trusted enroll
      const enrolled = gateway.enrollment.enrollDirect({
        subject: "user_prod",
        label: "d",
        trusted: true
      });
      gateway.store.grants.set("grant_prod", {
        grantId: "grant_prod",
        subject: "user_prod",
        deviceId: enrolled.deviceId,
        peerAllowlist: ["agent-b"],
        scopes: ["mcp:status"],
        createdAt: new Date().toISOString()
      });
      const authorize = new URL(`${gateway.baseUrl}/oauth/authorize`);
      authorize.searchParams.set("response_type", "code");
      authorize.searchParams.set("client_id", "aroko-dev-public");
      authorize.searchParams.set("redirect_uri", "http://127.0.0.1/callback");
      authorize.searchParams.set("code_challenge", "a".repeat(43));
      authorize.searchParams.set("code_challenge_method", "S256");
      authorize.searchParams.set("grant_id", "grant_prod");
      authorize.searchParams.set("subject", "user_prod");
      const response = await fetch(authorize, { redirect: "manual" });
      expect(response.status).toBe(403);
    } finally {
      await gateway.close();
    }
  });

  it("uses exact peer matching and denies empty allowlists", () => {
    expect(isPeerAuthorizedByGrant("alice", ["ali"])).toBe(false);
    expect(isPeerAuthorizedByGrant("malicious-alice", ["alice"])).toBe(false);
    expect(isPeerAuthorizedByGrant("alice", ["alice"])).toBe(true);
    expect(isPeerAuthorizedByGrant("alice", [])).toBe(false);
    expect(isPeerAuthorizedByGrant("anyone", ["*"])).toBe(true);
  });
});
