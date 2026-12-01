import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startRemoteMcpGateway } from "./http-server.js";
import { createPkcePair } from "./oauth.js";

describe("S24-5D account portal and consent", () => {
  const previousEnv = process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH;
  const previousDataDir = process.env.AROKO_REMOTE_MCP_DATA_DIR;

  beforeEach(() => {
    process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH = "1";
    // Do not reuse maintainer durable state during unit tests.
    delete process.env.AROKO_REMOTE_MCP_DATA_DIR;
  });

  afterEach(() => {
    if (previousEnv === undefined) delete process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH;
    else process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH = previousEnv;
    if (previousDataDir === undefined) delete process.env.AROKO_REMOTE_MCP_DATA_DIR;
    else process.env.AROKO_REMOTE_MCP_DATA_DIR = previousDataDir;
  });

  it("serves portal UI and authenticated device/grant APIs", async () => {
    const gateway = await startRemoteMcpGateway({ host: "127.0.0.1", port: 0 });
    try {
      const page = await fetch(`${gateway.baseUrl}/portal/`);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("Account portal");

      const unauth = await fetch(`${gateway.baseUrl}/api/portal/me`);
      expect(unauth.status).toBe(401);

      const login = await fetch(`${gateway.baseUrl}/api/portal/dev-login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ subject: "user_portal" })
      });
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie") ?? "";
      expect(cookie).toContain("aroko_portal_session=");

      const enrolled = gateway.enrollment.enrollDirect({
        subject: "user_portal",
        label: "portal-device"
      });

      const devices = await fetch(`${gateway.baseUrl}/api/portal/devices`, {
        headers: { cookie }
      });
      expect(devices.status).toBe(200);
      const deviceBody = (await devices.json()) as { devices: Array<{ deviceId: string }> };
      expect(deviceBody.devices.some((d) => d.deviceId === enrolled.deviceId)).toBe(true);

      const overview = await fetch(`${gateway.baseUrl}/api/portal/overview`, {
        headers: { cookie }
      });
      expect(overview.status).toBe(200);
      const overviewBody = (await overview.json()) as { deviceCount: number; subject: string };
      expect(overviewBody.subject).toBe("user_portal");
      expect(overviewBody.deviceCount).toBeGreaterThanOrEqual(1);
    } finally {
      await gateway.close();
    }
  });

  it("completes interactive OAuth consent and issues a usable token", async () => {
    const gateway = await startRemoteMcpGateway({ host: "127.0.0.1", port: 0 });
    try {
      const login = await fetch(`${gateway.baseUrl}/api/portal/dev-login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ subject: "user_consent" })
      });
      const cookie = login.headers.get("set-cookie") ?? "";
      const enrolled = gateway.enrollment.enrollDirect({
        subject: "user_consent",
        label: "consent-device"
      });

      const redirectUri = "http://127.0.0.1/cb";
      const clientRes = await fetch(`${gateway.baseUrl}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: "none"
        })
      });
      const client = (await clientRes.json()) as { client_id: string };
      const pkce = createPkcePair();

      const authorize = await fetch(
        `${gateway.baseUrl}/oauth/authorize?${new URLSearchParams({
          client_id: client.client_id,
          redirect_uri: redirectUri,
          response_type: "code",
          code_challenge: pkce.challenge,
          code_challenge_method: "S256",
          scope: "mcp:status mcp:peers",
          state: "xyz"
        }).toString()}`,
        { redirect: "manual" }
      );
      expect(authorize.status).toBe(302);
      const consentLocation = authorize.headers.get("location") ?? "";
      expect(consentLocation).toContain("/portal/consent");

      const consent = await fetch(`${gateway.baseUrl}/oauth/consent`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie
        },
        body: JSON.stringify({
          decision: "approve",
          client_id: client.client_id,
          redirect_uri: redirectUri,
          code_challenge: pkce.challenge,
          code_challenge_method: "S256",
          state: "xyz",
          scope: "mcp:status mcp:peers",
          device_id: enrolled.deviceId,
          peers: "agent-b",
          allow_all_peers: false
        })
      });
      expect(consent.status).toBe(200);
      const consentBody = (await consent.json()) as { redirect: string };
      const redirected = new URL(consentBody.redirect);
      expect(redirected.searchParams.get("state")).toBe("xyz");
      const code = redirected.searchParams.get("code");
      expect(code).toBeTruthy();

      const tokenRes = await fetch(`${gateway.baseUrl}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: code!,
          client_id: client.client_id,
          redirect_uri: redirectUri,
          code_verifier: pkce.verifier
        })
      });
      expect(tokenRes.status).toBe(200);
      const tokens = (await tokenRes.json()) as { access_token: string };
      expect(tokens.access_token).toBeTruthy();

      const grants = await fetch(`${gateway.baseUrl}/api/portal/grants`, {
        headers: { cookie }
      });
      const grantBody = (await grants.json()) as {
        grants: Array<{ grantId: string; clientId?: string; peerAllowlist: string[] }>;
      };
      expect(grantBody.grants[0]?.clientId).toBe(client.client_id);
      expect(grantBody.grants[0]?.peerAllowlist).toEqual(["agent-b"]);
      const grantId = grantBody.grants[0]?.grantId ?? [...gateway.store.grants.keys()][0];
      expect(grantId).toBeTruthy();

      const revoke = await fetch(`${gateway.baseUrl}/api/portal/grants/revoke`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ grantId })
      });
      expect(revoke.status).toBe(200);
    } finally {
      await gateway.close();
    }
  });

  it("isolates portal data across subjects", async () => {
    const gateway = await startRemoteMcpGateway({ host: "127.0.0.1", port: 0 });
    try {
      gateway.enrollment.enrollDirect({ subject: "user_a", label: "a" });
      gateway.enrollment.enrollDirect({ subject: "user_b", label: "b" });

      const loginA = await fetch(`${gateway.baseUrl}/api/portal/dev-login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ subject: "user_a" })
      });
      const cookieA = loginA.headers.get("set-cookie") ?? "";
      const devicesA = await fetch(`${gateway.baseUrl}/api/portal/devices`, {
        headers: { cookie: cookieA }
      });
      const bodyA = (await devicesA.json()) as { devices: Array<{ label: string }> };
      expect(bodyA.devices.every((d) => d.label === "a")).toBe(true);
      expect(bodyA.devices).toHaveLength(1);
    } finally {
      await gateway.close();
    }
  });
});
