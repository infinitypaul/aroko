import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { authContext } from "./auth-context.js";
import { DeviceEnrollmentService } from "./device-enrollment.js";
import { DeviceHub } from "./device-hub.js";
import { createRemoteMcpHttpHandler } from "./mcp-handler.js";
import { OAuthService, type OAuthConfig } from "./oauth.js";
import { SlidingWindowRateLimiter } from "./rate-limit.js";
import { DurableRemoteMcpStore, isDevAuthAllowed } from "./durable-store.js";
import { beginGithubLogin, completeGithubLogin, readGithubOAuthConfig } from "./github-oauth.js";
import {
  createPortalRuntime,
  establishPortalSession,
  handlePortalRequest,
  type PortalRuntime
} from "./portal-routes.js";
import { readPortalCookie } from "./portal-sessions.js";
import { RemoteMcpStore, sha256 } from "./store.js";
import type { RemoteMcpScope } from "@pairmesh/mcp/server";
import { createEmailTransport } from "./email/transport.js";
import { MagicLinkService } from "./auth/magic-link.js";
import { sanitizeRedirectPath } from "./auth/magic-link.js";
import { resolveWebsiteRoot, tryServeWebsite } from "./website-static.js";

export interface RemoteMcpGateway {
  server: Server;
  store: RemoteMcpStore;
  oauth: OAuthService;
  hub: DeviceHub;
  enrollment: DeviceEnrollmentService;
  portal: PortalRuntime;
  baseUrl: string;
  close: () => Promise<void>;
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers?: Record<string, string>
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
    ...headers
  });
  res.end(payload);
}

export async function startRemoteMcpGateway(options?: {
  host?: string;
  port?: number;
  publicBaseUrl?: string;
  dataDir?: string;
}): Promise<RemoteMcpGateway> {
  const host = options?.host ?? "127.0.0.1";
  const port = options?.port ?? 0;
  const dataDir = options?.dataDir ?? process.env.AROKO_REMOTE_MCP_DATA_DIR;
  const store: RemoteMcpStore = dataDir
    ? await DurableRemoteMcpStore.open(dataDir)
    : new RemoteMcpStore();
  const hub = new DeviceHub(store);
  const enrollment = new DeviceEnrollmentService(store);

  let baseUrl = options?.publicBaseUrl ?? "";
  const oauthConfig: OAuthConfig = {
    issuer: baseUrl || `http://${host}:0`,
    resource: baseUrl ? `${baseUrl}/mcp` : `http://${host}:0/mcp`,
    accessTokenTtlSec: 15 * 60,
    refreshTokenTtlSec: 7 * 24 * 60 * 60
  };
  const oauth = new OAuthService(store, oauthConfig);
  const mcpHandler = createRemoteMcpHttpHandler({
    store,
    oauth,
    hub,
    rateLimiter: new SlidingWindowRateLimiter(180, 60_000)
  });
  const githubConfigured = Boolean(readGithubOAuthConfig());
  const mailer = createEmailTransport({ dataDir });
  const magicLinks = new MagicLinkService(store, mailer);
  const websiteRoot = resolveWebsiteRoot();
  const portal = createPortalRuntime({
    store,
    hub,
    oauth,
    baseUrl: baseUrl || `http://${host}:0`,
    githubConfigured,
    magicLinks,
    // File sink and Resend/SMTP count as enabled; disabled production transport does not.
    magicLinkEnabled: mailer.name !== "disabled"
  });

  const server = createServer((req, res) => {
    void handleRequest(req, res);
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const hostHeader = req.headers.host ?? `${host}:${port}`;
    const url = new URL(req.url ?? "/", `http://${hostHeader}`);
    try {
      if (url.pathname === "/health" || url.pathname === "/ready") {
        sendJson(res, 200, { ok: true, role: "aroko-remote-mcp" });
        return;
      }

      if (await handlePortalRequest(portal, req, res, url)) {
        return;
      }

      if (url.pathname === "/.well-known/oauth-protected-resource") {
        sendJson(res, 200, oauth.protectedResourceMetadata());
        return;
      }
      if (url.pathname === "/.well-known/oauth-authorization-server") {
        sendJson(res, 200, oauth.authorizationServerMetadata());
        return;
      }

      if (url.pathname === "/oauth/register" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)).toString("utf8")) as {
          redirect_uris?: string[];
          token_endpoint_auth_method?: string;
        };
        const clientId = `client_${Date.now().toString(16)}`;
        store.clients.set(clientId, {
          redirectUris: body.redirect_uris ?? [],
          tokenEndpointAuthMethod: body.token_endpoint_auth_method ?? "none"
        });
        sendJson(res, 201, {
          client_id: clientId,
          redirect_uris: body.redirect_uris ?? [],
          token_endpoint_auth_method: body.token_endpoint_auth_method ?? "none"
        });
        return;
      }

      if (url.pathname === "/oauth/token" && req.method === "POST") {
        const raw = (await readBody(req)).toString("utf8");
        const params = new URLSearchParams(raw);
        const grantType = params.get("grant_type");
        try {
          if (grantType === "authorization_code") {
            await oauth.resolveClient(params.get("client_id") ?? "");
            oauth.assertResourceParameter(params.get("resource"));
            const tokens = oauth.exchangeAuthorizationCode({
              code: params.get("code") ?? "",
              clientId: params.get("client_id") ?? "",
              redirectUri: params.get("redirect_uri") ?? "",
              codeVerifier: params.get("code_verifier") ?? ""
            });
            sendJson(res, 200, {
              access_token: tokens.accessToken,
              refresh_token: tokens.refreshToken,
              token_type: "Bearer",
              expires_in: tokens.expiresIn,
              scope: tokens.scope
            });
            return;
          }
          if (grantType === "refresh_token") {
            const tokens = oauth.refresh({
              refreshToken: params.get("refresh_token") ?? "",
              clientId: params.get("client_id") ?? ""
            });
            sendJson(res, 200, {
              access_token: tokens.accessToken,
              refresh_token: tokens.refreshToken,
              token_type: "Bearer",
              expires_in: tokens.expiresIn,
              scope: tokens.scope
            });
            return;
          }
          sendJson(res, 400, { error: "unsupported_grant_type" });
        } catch (error) {
          const message = error instanceof Error ? error.message : "invalid_grant";
          sendJson(res, 400, { error: message });
        }
        return;
      }

      if (url.pathname === "/oauth/revoke" && req.method === "POST") {
        const raw = (await readBody(req)).toString("utf8");
        const params = new URLSearchParams(raw);
        oauth.revoke(params.get("token") ?? "");
        res.writeHead(200).end();
        return;
      }

      if (url.pathname === "/oauth/github/login" && req.method === "GET") {
        const github = readGithubOAuthConfig();
        if (!github) {
          sendJson(res, 503, {
            error: "github_oauth_unconfigured",
            message: "Set GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET."
          });
          return;
        }
        const session = portal.sessions.resolve(readPortalCookie(req));
        const link = url.searchParams.get("link") === "1";
        res
          .writeHead(302, {
            location: beginGithubLogin(baseUrl, github, {
              linkSubject: link ? session?.subject : undefined,
              redirectPath: sanitizeRedirectPath(url.searchParams.get("redirect") ?? undefined)
            })
          })
          .end();
        return;
      }

      if (url.pathname === "/oauth/github/callback" && req.method === "GET") {
        const github = readGithubOAuthConfig();
        if (!github) {
          sendJson(res, 503, { error: "github_oauth_unavailable" });
          return;
        }
        try {
          const result = await completeGithubLogin({
            baseUrl,
            config: github,
            code: url.searchParams.get("code") ?? "",
            state: url.searchParams.get("state") ?? "",
            store
          });
          establishPortalSession(portal, res, {
            subject: result.subject,
            login: result.login
          });
          res.writeHead(302, { location: `${baseUrl}${result.redirectPath}` }).end();
        } catch (error) {
          sendJson(res, 400, {
            error: "github_oauth_failed",
            message: error instanceof Error ? error.message : String(error)
          });
        }
        return;
      }

      if (url.pathname === "/oauth/authorize" && req.method === "GET") {
        const clientId = url.searchParams.get("client_id") ?? "";
        const redirectUri = url.searchParams.get("redirect_uri") ?? "";
        const challenge = url.searchParams.get("code_challenge") ?? "";
        const method = url.searchParams.get("code_challenge_method") ?? "";
        const grantId = url.searchParams.get("grant_id") ?? "";
        const subject = url.searchParams.get("subject") ?? "";
        const scope = (url.searchParams.get("scope") ?? "")
          .split(/\s+/)
          .filter(Boolean) as RemoteMcpScope[];
        if (method !== "S256") {
          sendJson(res, 400, { error: "invalid_request", error_description: "S256 required" });
          return;
        }

        // Dev/test-only: pre-seeded grant_id may issue codes without UI.
        // Production must always use interactive consent.
        if (grantId) {
          if (!isDevAuthAllowed()) {
            sendJson(res, 403, {
              error: "consent_required",
              error_description: "grant_id authorize shortcut disabled in production"
            });
            return;
          }
          try {
            await oauth.resolveClient(clientId);
            oauth.assertResourceParameter(url.searchParams.get("resource"));
            const code = oauth.issueAuthorizationCode({
              subject,
              clientId,
              redirectUri,
              codeChallenge: challenge,
              grantId,
              scopes: scope.length > 0 ? scope : (store.getActiveGrant(grantId)?.scopes ?? []),
              resource: url.searchParams.get("resource") ?? undefined
            });
            const target = new URL(redirectUri);
            target.searchParams.set("code", code);
            const state = url.searchParams.get("state");
            if (state) target.searchParams.set("state", state);
            res.writeHead(302, { location: target.toString() }).end();
          } catch (error) {
            sendJson(res, 400, {
              error: "invalid_request",
              error_description: error instanceof Error ? error.message : String(error)
            });
          }
          return;
        }

        // Interactive consent UI (S24-5D).
        const consent = new URL(`${baseUrl}/portal/consent`);
        for (const key of [
          "client_id",
          "redirect_uri",
          "code_challenge",
          "code_challenge_method",
          "state",
          "scope",
          "resource"
        ]) {
          const value = url.searchParams.get(key);
          if (value) consent.searchParams.set(key, value);
        }
        res.writeHead(302, { location: consent.toString() }).end();
        return;
      }

      if (url.pathname === "/device/enroll/begin" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}") as {
          label?: string;
        };
        const started = enrollment.begin({ label: body.label });
        sendJson(res, 200, {
          ...started,
          verification_uri: `${baseUrl}${started.verificationUri}`,
          verification_uri_complete: `${baseUrl}${started.verificationUri}`
        });
        return;
      }

      if (url.pathname === "/device/enroll/poll" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)).toString("utf8")) as {
          device_code?: string;
        };
        const result = enrollment.poll(body.device_code ?? "");
        const statusCode =
          result.status === "authorization_pending"
            ? 202
            : result.status === "approved"
              ? 200
              : 400;
        sendJson(res, statusCode, result);
        return;
      }

      if (url.pathname === "/device/enroll" && req.method === "POST") {
        // Dev/direct enroll when ALLOW_DEV_AUTH is on (tests and local labs).
        if (!isDevAuthAllowed()) {
          sendJson(res, 403, { error: "dev_enroll_disabled" });
          return;
        }
        const body = JSON.parse((await readBody(req)).toString("utf8")) as {
          subject?: string;
          label?: string;
        };
        try {
          const enrolled = enrollment.enrollDirect({
            subject: body.subject ?? "",
            label: body.label
          });
          sendJson(res, 201, enrolled);
        } catch (error) {
          sendJson(res, 400, {
            error: error instanceof Error ? error.message : "enroll_failed"
          });
        }
        return;
      }

      if (url.pathname === "/device/enroll/verify" && req.method === "GET") {
        const userCode = url.searchParams.get("user_code") ?? "";
        const portalSession = portal.sessions.resolve(readPortalCookie(req));
        if (!portalSession) {
          const next = encodeURIComponent(`${url.pathname}${url.search}`);
          res.writeHead(302, { location: `${baseUrl}/portal/?next=${next}` }).end();
          return;
        }
        const session = enrollment.getByUserCode(userCode);
        const html = renderEnrollmentVerifyPage({
          userCode,
          status: session?.status ?? "invalid",
          label: session?.label,
          account: portalSession.login ?? portalSession.subject,
          baseUrl
        });
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (url.pathname === "/device/enroll/verify" && req.method === "POST") {
        const portalSession = portal.sessions.resolve(readPortalCookie(req));
        if (!portalSession) {
          sendJson(res, 401, { error: "authentication_required" });
          return;
        }
        const raw = (await readBody(req)).toString("utf8");
        const params = new URLSearchParams(raw);
        const userCode = params.get("user_code") ?? "";
        const decision = params.get("decision") ?? "approve";
        try {
          if (decision === "deny") {
            enrollment.deny(userCode);
            res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
            res.end("<html><body><p>Device enrollment denied.</p></body></html>");
            return;
          }
          // Subject always comes from the authenticated portal session — never from the form.
          enrollment.approve({
            userCode,
            subject: portalSession.subject
          });
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(
            "<html><body><p>Device approved. Return to the CLI — enrollment will complete automatically.</p></body></html>"
          );
        } catch (error) {
          sendJson(res, 400, {
            error: error instanceof Error ? error.message : "verify_failed"
          });
        }
        return;
      }

      if (url.pathname === "/device/revoke" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)).toString("utf8")) as {
          deviceId?: string;
          deviceToken?: string;
        };
        const device = store.devices.get(body.deviceId ?? "");
        if (!device || device.revokedAt) {
          sendJson(res, 404, { error: "device_not_found" });
          return;
        }
        const portalSession = portal.sessions.resolve(readPortalCookie(req));
        const tokenOk =
          Boolean(body.deviceToken) && device.deviceSecretHash === sha256(body.deviceToken ?? "");
        const ownerOk = Boolean(portalSession && portalSession.subject === device.subject);
        if (!tokenOk && !ownerOk) {
          sendJson(res, 401, { error: "unauthorized" });
          return;
        }
        device.revokedAt = new Date().toISOString();
        store.record({
          type: "device.revoked",
          deviceId: device.deviceId,
          subject: device.subject
        });
        sendJson(res, 200, { ok: true, deviceId: device.deviceId });
        return;
      }

      if (url.pathname === "/mcp") {
        const authHeader = req.headers.authorization;
        if (!authHeader?.startsWith("Bearer ")) {
          res.writeHead(401, {
            "www-authenticate": `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource", scope="mcp:status"`
          });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        let auth;
        try {
          auth = oauth.verifyAccessToken(authHeader.slice("Bearer ".length));
        } catch {
          res.writeHead(401, {
            "www-authenticate": `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`
          });
          res.end(JSON.stringify({ error: "invalid_token" }));
          return;
        }

        const body = await readBody(req);
        const request = new Request(`${baseUrl}/mcp`, {
          method: req.method,
          headers: req.headers as HeadersInit,
          body: req.method === "GET" || req.method === "HEAD" ? undefined : new Uint8Array(body)
        });

        const response = await authContext.run(auth, () => mcpHandler.fetch(request));
        res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
        const responseBody = Buffer.from(await response.arrayBuffer());
        res.end(responseBody);
        return;
      }

      if (
        websiteRoot &&
        req.method === "GET" &&
        (await tryServeWebsite(res, url.pathname, websiteRoot))
      ) {
        return;
      }

      sendJson(res, 404, { error: "not_found" });
    } catch (error) {
      sendJson(res, 500, {
        error: "internal_error",
        message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  await new Promise<void>((resolve) => {
    server.listen(port, host, () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("failed to bind remote mcp gateway");
  }
  baseUrl = options?.publicBaseUrl ?? `http://${host}:${address.port}`;
  oauthConfig.issuer = baseUrl;
  oauthConfig.resource = `${baseUrl}/mcp`;
  portal.baseUrl = baseUrl;
  hub.attach(server, "/device");

  return {
    server,
    store,
    oauth,
    hub,
    enrollment,
    portal,
    baseUrl,
    close: async () => {
      hub.close();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  };
}

function renderEnrollmentVerifyPage(input: {
  userCode: string;
  status: string;
  label?: string;
  account: string;
  baseUrl: string;
}): string {
  const disabled = input.status !== "pending";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Aroko device enrollment</title>
  <style>
    :root { color-scheme: light; font-family: "IBM Plex Sans", "Segoe UI", sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center;
      background: radial-gradient(circle at top, #eef3f8, #f7f4ef 55%, #ece7df); color: #142033; }
    main { width: min(420px, 92vw); padding: 2rem; border: 1px solid #c9d2de; background: #fffdf9; }
    h1 { font-size: 1.35rem; margin: 0 0 0.5rem; letter-spacing: -0.02em; }
    p { line-height: 1.45; color: #3a4658; }
    code { font-family: "IBM Plex Mono", ui-monospace, monospace; }
    .actions { display: flex; gap: 0.75rem; margin-top: 1.25rem; }
    button { flex: 1; padding: 0.7rem 0.8rem; border: 1px solid #142033; cursor: pointer; }
    button[name="decision"][value="approve"] { background: #142033; color: #fffdf9; }
    button[name="decision"][value="deny"] { background: transparent; }
    .muted { font-size: 0.85rem; color: #667286; }
  </style>
</head>
<body>
  <main>
    <h1>Authorize this device</h1>
    <p>Confirm enrollment for <strong>${escapeHtml(input.label ?? "local-device")}</strong>
      under account <strong>${escapeHtml(input.account)}</strong>.</p>
    <p class="muted">Code: <code>${escapeHtml(input.userCode || "—")}</code> · Status: ${escapeHtml(input.status)}</p>
    <form method="post" action="${escapeHtml(input.baseUrl)}/device/enroll/verify">
      <input type="hidden" name="user_code" value="${escapeHtml(input.userCode)}" />
      <p class="muted">The device is bound to your signed-in account. Subject cannot be chosen in the form.</p>
      <div class="actions">
        <button type="submit" name="decision" value="approve" ${disabled ? "disabled" : ""}>Authorize device</button>
        <button type="submit" name="decision" value="deny" ${disabled ? "disabled" : ""}>Deny</button>
      </div>
    </form>
  </main>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
