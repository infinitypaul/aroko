import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ALL_REMOTE_MCP_SCOPES, type RemoteMcpScope } from "@pairmesh/mcp/server";
import { isDevAuthAllowed } from "./durable-store.js";
import type { DeviceHub } from "./device-hub.js";
import type { OAuthService } from "./oauth.js";
import {
  clearPortalCookie,
  PortalSessionStore,
  readPortalCookie,
  setPortalCookie,
  type PortalSession
} from "./portal-sessions.js";
import { newId, type RemoteMcpStore } from "./store.js";
import type { RemoteMcpGrant } from "./types.js";
import type { MagicLinkService } from "./auth/magic-link.js";
import { sanitizeRedirectPath } from "./auth/magic-link.js";

const PORTAL_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "../portal-web");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml"
};

export interface PortalRuntime {
  sessions: PortalSessionStore;
  store: RemoteMcpStore;
  hub: DeviceHub;
  oauth: OAuthService;
  baseUrl: string;
  githubConfigured: boolean;
  magicLinks: MagicLinkService;
  magicLinkEnabled: boolean;
}

export function createPortalRuntime(input: Omit<PortalRuntime, "sessions">): PortalRuntime {
  return { ...input, sessions: new PortalSessionStore() };
}

function clientIp(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) {
    return forwarded.split(",")[0]?.trim() || "unknown";
  }
  return req.socket.remoteAddress ?? "unknown";
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
    ...extraHeaders
  });
  res.end(payload);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function requireSession(runtime: PortalRuntime, req: IncomingMessage): PortalSession {
  const session = runtime.sessions.resolve(readPortalCookie(req));
  if (!session) {
    throw Object.assign(new Error("unauthorized"), { status: 401 });
  }
  return session;
}

function secureCookie(baseUrl: string): boolean {
  return baseUrl.startsWith("https://");
}

export async function handlePortalRequest(
  runtime: PortalRuntime,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL
): Promise<boolean> {
  try {
    if (url.pathname === "/api/portal/public-config" && req.method === "GET") {
      sendJson(res, 200, {
        githubConfigured: runtime.githubConfigured,
        magicLinkEnabled: runtime.magicLinkEnabled,
        devLoginAllowed: isDevAuthAllowed()
      });
      return true;
    }

    if (url.pathname === "/auth" || url.pathname === "/auth/") {
      await servePortalFile(res, "auth.html");
      return true;
    }
    if (url.pathname === "/auth/magic/confirm" && req.method === "GET") {
      await servePortalFile(res, "magic-confirm.html");
      return true;
    }

    if (url.pathname === "/auth/magic/request" && req.method === "POST") {
      const body = await readJson(req);
      // Linking only via authenticated /api/portal/link/email — never auto-link from sign-in.
      await runtime.magicLinks.request({
        email: String(body.email ?? ""),
        baseUrl: runtime.baseUrl,
        ip: clientIp(req),
        redirectPath: sanitizeRedirectPath(body.redirect ? String(body.redirect) : undefined)
      });
      // Enumeration-safe constant response.
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (url.pathname === "/auth/magic/peek" && req.method === "GET") {
      const peek = runtime.magicLinks.peek({
        id: url.searchParams.get("id") ?? "",
        token: url.searchParams.get("token") ?? ""
      });
      sendJson(res, 200, peek);
      return true;
    }

    if (url.pathname === "/auth/magic/confirm" && req.method === "POST") {
      const body = await readJson(req);
      try {
        const result = runtime.magicLinks.confirm({
          id: String(body.id ?? ""),
          token: String(body.token ?? "")
        });
        const { rawToken } = runtime.sessions.create({
          subject: result.subject,
          login: result.login
        });
        setPortalCookie(res, rawToken, secureCookie(runtime.baseUrl));
        sendJson(res, 200, {
          ok: true,
          redirect: result.redirectPath,
          created: result.created,
          linked: result.linked
        });
      } catch (error) {
        const status = (error as { status?: number }).status ?? 400;
        sendJson(res, status, {
          error: error instanceof Error ? error.message : "confirm_failed"
        });
      }
      return true;
    }

    if (url.pathname === "/api/portal/dev-login" && req.method === "POST") {
      if (!isDevAuthAllowed()) {
        sendJson(res, 403, { error: "dev_login_disabled" });
        return true;
      }
      const body = await readJson(req);
      const subject = String(body.subject ?? "").trim();
      if (!subject) {
        sendJson(res, 400, { error: "subject_required" });
        return true;
      }
      const { rawToken } = runtime.sessions.create({ subject, login: subject });
      setPortalCookie(res, rawToken, secureCookie(runtime.baseUrl));
      runtime.store.record({ type: "auth.dev_login", subject });
      sendJson(res, 200, { ok: true, subject });
      return true;
    }

    if (url.pathname === "/api/portal/logout" && req.method === "POST") {
      runtime.sessions.destroy(readPortalCookie(req));
      clearPortalCookie(res, secureCookie(runtime.baseUrl));
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (url.pathname === "/api/portal/sessions/revoke-all" && req.method === "POST") {
      const session = requireSession(runtime, req);
      const revoked = runtime.sessions.destroyAllForSubject(session.subject);
      clearPortalCookie(res, secureCookie(runtime.baseUrl));
      runtime.store.record({
        type: "auth.sessions_revoked",
        subject: session.subject,
        detail: String(revoked)
      });
      sendJson(res, 200, { ok: true, revoked });
      return true;
    }

    if (url.pathname === "/api/portal/me" && req.method === "GET") {
      const session = requireSession(runtime, req);
      const user = runtime.store.users.get(session.subject);
      sendJson(res, 200, {
        subject: session.subject,
        login: session.login ?? session.subject,
        email: user?.email,
        emailVerifiedAt: user?.emailVerifiedAt,
        githubId: user?.githubId,
        githubLogin: user?.githubLogin,
        methods: {
          github: Boolean(user?.githubId),
          email: Boolean(user?.email)
        }
      });
      return true;
    }

    if (url.pathname === "/api/portal/link/email" && req.method === "POST") {
      const session = requireSession(runtime, req);
      const body = await readJson(req);
      await runtime.magicLinks.request({
        email: String(body.email ?? ""),
        baseUrl: runtime.baseUrl,
        ip: clientIp(req),
        redirectPath: "/portal/",
        linkSubject: session.subject
      });
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (url.pathname === "/api/portal/link/github" && req.method === "GET") {
      requireSession(runtime, req);
      sendJson(res, 200, {
        url: `/oauth/github/login?link=1&redirect=${encodeURIComponent("/portal/")}`
      });
      return true;
    }

    if (url.pathname === "/api/portal/overview" && req.method === "GET") {
      const session = requireSession(runtime, req);
      const devices = [...runtime.store.devices.values()].filter(
        (d) => d.subject === session.subject
      );
      const grants = [...runtime.store.grants.values()].filter(
        (g) => g.subject === session.subject
      );
      const events = runtime.store.audit.filter((e) => e.subject === session.subject).slice(-20);
      sendJson(res, 200, {
        subject: session.subject,
        login: session.login ?? session.subject,
        deviceCount: devices.length,
        onlineDeviceCount: devices.filter((d) => !d.revokedAt && runtime.hub.isOnline(d.deviceId))
          .length,
        grantCount: grants.filter((g) => !g.revokedAt).length,
        recentEvents: events.length
      });
      return true;
    }

    if (url.pathname === "/api/portal/devices" && req.method === "GET") {
      const session = requireSession(runtime, req);
      const devices = [...runtime.store.devices.values()]
        .filter((d) => d.subject === session.subject)
        .map((d) => ({
          deviceId: d.deviceId,
          label: d.label,
          createdAt: d.createdAt,
          lastSeenAt: d.lastSeenAt,
          revokedAt: d.revokedAt,
          online: !d.revokedAt && runtime.hub.isOnline(d.deviceId)
        }));
      sendJson(res, 200, { devices });
      return true;
    }

    if (url.pathname === "/api/portal/devices/revoke" && req.method === "POST") {
      const session = requireSession(runtime, req);
      const body = await readJson(req);
      const device = runtime.store.devices.get(String(body.deviceId ?? ""));
      if (!device || device.subject !== session.subject) {
        sendJson(res, 404, { error: "device_not_found" });
        return true;
      }
      device.revokedAt = new Date().toISOString();
      runtime.store.record({
        type: "device.revoked",
        subject: session.subject,
        deviceId: device.deviceId
      });
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (url.pathname === "/api/portal/grants" && req.method === "GET") {
      const session = requireSession(runtime, req);
      const grants = [...runtime.store.grants.values()]
        .filter((g) => g.subject === session.subject)
        .map((g) => ({
          grantId: g.grantId,
          deviceId: g.deviceId,
          scopes: g.scopes,
          peerAllowlist: g.peerAllowlist,
          createdAt: g.createdAt,
          expiresAt: g.expiresAt,
          revokedAt: g.revokedAt,
          clientId: g.clientId ?? findClientForGrant(runtime.store, g.grantId)
        }));
      sendJson(res, 200, { grants });
      return true;
    }

    if (url.pathname === "/api/portal/grants/revoke" && req.method === "POST") {
      const session = requireSession(runtime, req);
      const body = await readJson(req);
      const grant = runtime.store.grants.get(String(body.grantId ?? ""));
      if (!grant || grant.subject !== session.subject) {
        sendJson(res, 404, { error: "grant_not_found" });
        return true;
      }
      grant.revokedAt = new Date().toISOString();
      for (const token of runtime.store.accessTokens.values()) {
        if (token.grantId === grant.grantId) token.revokedAt = grant.revokedAt;
      }
      for (const token of runtime.store.refreshTokens.values()) {
        if (token.grantId === grant.grantId) token.revokedAt = grant.revokedAt;
      }
      runtime.store.record({
        type: "grant.revoked",
        subject: session.subject,
        grantId: grant.grantId
      });
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (url.pathname === "/api/portal/activity" && req.method === "GET") {
      const session = requireSession(runtime, req);
      const events = runtime.store.audit
        .filter((e) => e.subject === session.subject)
        .slice(-50)
        .reverse();
      sendJson(res, 200, { events });
      return true;
    }

    if (url.pathname === "/oauth/consent" && req.method === "POST") {
      const session = requireSession(runtime, req);
      const body = await readJson(req);
      const decision = String(body.decision ?? "deny");
      const redirectUri = String(body.redirect_uri ?? "");
      const state = String(body.state ?? "");
      if (decision !== "approve") {
        const target = new URL(redirectUri);
        target.searchParams.set("error", "access_denied");
        if (state) target.searchParams.set("state", state);
        sendJson(res, 200, { redirect: target.toString() });
        return true;
      }

      const deviceId = String(body.device_id ?? "");
      const device = runtime.store.devices.get(deviceId);
      if (!device || device.subject !== session.subject || device.revokedAt) {
        sendJson(res, 400, { error: "invalid_device" });
        return true;
      }
      const requestedScopes = String(body.scope ?? "")
        .split(/\s+/)
        .filter(Boolean) as RemoteMcpScope[];
      const scopes =
        requestedScopes.length > 0
          ? requestedScopes.filter((scope) => ALL_REMOTE_MCP_SCOPES.includes(scope))
          : [...ALL_REMOTE_MCP_SCOPES];
      const allowAllPeers =
        body.allow_all_peers === true ||
        body.allow_all_peers === "true" ||
        body.allow_all_peers === "on";
      const peers = String(body.peers ?? "")
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
      if (!allowAllPeers && peers.length === 0) {
        sendJson(res, 400, {
          error: "peers_required",
          message: "Select at least one peer, or explicitly allow all peers."
        });
        return true;
      }
      const peerAllowlist = allowAllPeers ? ["*"] : peers;
      const grantId = newId("grant");
      const clientId = String(body.client_id ?? "");
      await runtime.oauth.resolveClient(clientId);
      runtime.oauth.assertResourceParameter(body.resource ? String(body.resource) : undefined);
      const grant: RemoteMcpGrant = {
        grantId,
        subject: session.subject,
        deviceId,
        peerAllowlist,
        scopes,
        createdAt: new Date().toISOString(),
        clientId
      };
      runtime.store.grants.set(grantId, grant);
      runtime.store.record({
        type: "grant.consented",
        subject: session.subject,
        grantId,
        deviceId,
        detail: `client:${clientId}`
      });

      const code = runtime.oauth.issueAuthorizationCode({
        subject: session.subject,
        clientId,
        redirectUri,
        codeChallenge: String(body.code_challenge ?? ""),
        grantId,
        scopes,
        resource: body.resource ? String(body.resource) : undefined
      });
      const target = new URL(redirectUri);
      target.searchParams.set("code", code);
      if (state) target.searchParams.set("state", state);
      sendJson(res, 200, { redirect: target.toString() });
      return true;
    }

    if (url.pathname === "/portal" || url.pathname === "/portal/") {
      // Prefer unified auth entry when unauthenticated and next is set.
      await servePortalFile(res, "index.html");
      return true;
    }
    if (url.pathname === "/portal/auth" || url.pathname === "/portal/auth/") {
      res.writeHead(302, { location: "/auth/" }).end();
      return true;
    }
    if (url.pathname === "/portal/consent" || url.pathname === "/oauth/consent/ui") {
      await servePortalFile(res, "consent.html");
      return true;
    }
    if (url.pathname.startsWith("/portal/")) {
      const relative = url.pathname.slice("/portal/".length);
      if (!relative || relative.includes("..")) {
        sendJson(res, 404, { error: "not_found" });
        return true;
      }
      await servePortalFile(res, relative);
      return true;
    }

    return false;
  } catch (error) {
    const status = (error as { status?: number }).status ?? 500;
    sendJson(res, status, {
      error: error instanceof Error ? error.message : "portal_error"
    });
    return true;
  }
}

export function establishPortalSession(
  runtime: PortalRuntime,
  res: ServerResponse,
  input: { subject: string; login?: string }
): void {
  const { rawToken } = runtime.sessions.create(input);
  setPortalCookie(res, rawToken, secureCookie(runtime.baseUrl));
}

async function servePortalFile(res: ServerResponse, relative: string): Promise<void> {
  const path = join(PORTAL_ROOT, relative);
  if (!path.startsWith(PORTAL_ROOT)) {
    sendJson(res, 404, { error: "not_found" });
    return;
  }
  try {
    const body = await readFile(path);
    res.writeHead(200, {
      "content-type": MIME[extname(path)] ?? "application/octet-stream",
      "cache-control": "no-store"
    });
    res.end(body);
  } catch {
    sendJson(res, 404, { error: "not_found" });
  }
}

function findClientForGrant(store: RemoteMcpStore, grantId: string): string | undefined {
  for (const token of store.accessTokens.values()) {
    if (token.grantId === grantId) return token.clientId;
  }
  for (const event of store.audit) {
    if (event.grantId === grantId && event.detail?.startsWith("client:")) {
      return event.detail.slice("client:".length);
    }
  }
  return undefined;
}
