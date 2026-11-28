import { createServer } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startRemoteMcpGateway } from "./http-server.js";

describe("S24-5F ChatGPT remote MCP compatibility hooks", () => {
  const previousEnv = process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH;

  beforeEach(() => {
    process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH = "1";
  });

  afterEach(() => {
    if (previousEnv === undefined) delete process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH;
    else process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH = previousEnv;
  });

  it("advertises CIMD support in authorization server metadata", async () => {
    const gateway = await startRemoteMcpGateway({ host: "127.0.0.1", port: 0 });
    try {
      const res = await fetch(`${gateway.baseUrl}/.well-known/oauth-authorization-server`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.client_id_metadata_document_supported).toBe(true);
      expect(body.code_challenge_methods_supported).toEqual(["S256"]);
      expect(body.registration_endpoint).toBe(`${gateway.baseUrl}/oauth/register`);
    } finally {
      await gateway.close();
    }
  });

  it("resolves https client_id metadata documents and accepts ChatGPT redirect URIs", async () => {
    const metadata = createServer((req, res) => {
      if (req.url === "/oauth/client.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            client_id: `http://127.0.0.1:${(metadata.address() as { port: number }).port}/oauth/client.json`,
            redirect_uris: ["https://chatgpt.com/connector/oauth/demo/callback"],
            token_endpoint_auth_method: "none"
          })
        );
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => metadata.listen(0, "127.0.0.1", () => resolve()));
    const metaPort = (metadata.address() as { port: number }).port;
    const clientId = `http://127.0.0.1:${metaPort}/oauth/client.json`;

    const gateway = await startRemoteMcpGateway({ host: "127.0.0.1", port: 0 });
    try {
      // Rewrite document client_id to match fetch URL (http loopback for test).
      const resolved = await gateway.oauth.resolveClient(clientId);
      expect(resolved.redirectUris).toContain(
        "https://chatgpt.com/connector/oauth/demo/callback"
      );

      const seeded = gateway.oauth.seedTestPrincipal({ subject: "user_chatgpt" });
      gateway.store.clients.set(clientId, resolved);
      const code = gateway.oauth.issueAuthorizationCode({
        subject: seeded.subject,
        clientId,
        redirectUri: "https://chatgpt.com/connector/oauth/demo/callback",
        codeChallenge: "x".repeat(43),
        grantId: seeded.grantId,
        scopes: ["mcp:status"],
        resource: `${gateway.baseUrl}/mcp`
      });
      expect(code).toBeTruthy();

      expect(() =>
        gateway.oauth.assertResourceParameter("https://evil.example/mcp")
      ).toThrow(/invalid_resource/);
    } finally {
      await gateway.close();
      await new Promise<void>((resolve, reject) =>
        metadata.close((error) => (error ? reject(error) : resolve()))
      );
    }
  });
});
