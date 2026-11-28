import { createHash, randomBytes } from "node:crypto";
import type { RemoteMcpScope } from "@pairmesh/mcp/server";
import { ALL_REMOTE_MCP_SCOPES } from "@pairmesh/mcp/server";
import { isDevAuthAllowed } from "./durable-store.js";
import { newId, newSecret, sha256, type RemoteMcpStore } from "./store.js";

export interface OAuthConfig {
  issuer: string;
  resource: string;
  accessTokenTtlSec: number;
  refreshTokenTtlSec: number;
}

interface AuthCodeRecord {
  codeHash: string;
  subject: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  grantId: string;
  scopes: RemoteMcpScope[];
  expiresAt: number;
}

function b64url(buf: Buffer): string {
  return buf.toString("base64url");
}

function pkceS256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export class OAuthService {
  private readonly authCodes = new Map<string, AuthCodeRecord>();

  constructor(
    private readonly store: RemoteMcpStore,
    private readonly config: OAuthConfig
  ) {
    // Pre-register a public test client for protocol suites / ChatGPT CIMD-style flows later.
    this.store.clients.set("aroko-dev-public", {
      redirectUris: [
        "http://127.0.0.1/callback",
        "http://localhost/callback",
        "https://chatgpt.com/connector/oauth/{uuid}/callback",
        "https://chat.openai.com/aip/oauth/callback"
      ],
      tokenEndpointAuthMethod: "none"
    });
  }

  protectedResourceMetadata(): Record<string, unknown> {
    return {
      resource: this.config.resource,
      authorization_servers: [this.config.issuer],
      scopes_supported: [...ALL_REMOTE_MCP_SCOPES],
      bearer_methods_supported: ["header"],
      resource_documentation: `${this.config.issuer}/docs/remote-mcp`
    };
  }

  authorizationServerMetadata(): Record<string, unknown> {
    return {
      issuer: this.config.issuer,
      authorization_endpoint: `${this.config.issuer}/oauth/authorize`,
      token_endpoint: `${this.config.issuer}/oauth/token`,
      revocation_endpoint: `${this.config.issuer}/oauth/revoke`,
      registration_endpoint: `${this.config.issuer}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "private_key_jwt"],
      scopes_supported: [...ALL_REMOTE_MCP_SCOPES],
      revocation_endpoint_auth_methods_supported: ["none", "client_secret_post"],
      // ChatGPT prefers CIMD when advertised (OpenAI remote MCP auth guide).
      client_id_metadata_document_supported: true
    };
  }

  /** Accept ChatGPT resource identifiers for this gateway (with or without /mcp). */
  assertResourceParameter(resource: string | null | undefined): void {
    if (!resource) return;
    const allowed = new Set([
      this.config.resource,
      this.config.issuer,
      `${this.config.issuer}/mcp`
    ]);
    if (!allowed.has(resource)) {
      throw new Error("invalid_resource");
    }
  }

  /**
   * Resolve a registered client or fetch a Client ID Metadata Document (CIMD)
   * when client_id is an https URL (ChatGPT remote MCP).
   */
  async resolveClient(clientId: string): Promise<{
    redirectUris: string[];
    tokenEndpointAuthMethod: string;
  }> {
    const existing = this.store.clients.get(clientId);
    if (existing) return existing;
    if (!isHttpsClientMetadataUrl(clientId) && !isDevLoopbackClientMetadataUrl(clientId)) {
      throw new Error("invalid_client");
    }
    const response = await fetch(clientId, {
      headers: { accept: "application/json", "user-agent": "aroko-remote-mcp" }
    });
    if (!response.ok) {
      throw new Error("invalid_client_metadata");
    }
    const doc = (await response.json()) as {
      client_id?: string;
      redirect_uris?: string[];
      token_endpoint_auth_method?: string;
      token_endpoint_auth_methods_supported?: string[];
    };
    if (doc.client_id && doc.client_id !== clientId) {
      throw new Error("invalid_client_metadata");
    }
    const redirectUris = doc.redirect_uris ?? [];
    if (redirectUris.length === 0) {
      throw new Error("invalid_client_metadata");
    }
    const method =
      doc.token_endpoint_auth_method ??
      doc.token_endpoint_auth_methods_supported?.[0] ??
      "none";
    const client = {
      redirectUris,
      tokenEndpointAuthMethod: method
    };
    this.store.clients.set(clientId, client);
    this.store.record({ type: "oauth.cimd_client_resolved", detail: clientId });
    return client;
  }

  /** Dev/test helper: create subject + device + grant without browser. */
  seedTestPrincipal(options?: {
    subject?: string;
    deviceLabel?: string;
    peers?: string[];
    scopes?: RemoteMcpScope[];
  }): { subject: string; deviceId: string; deviceToken: string; grantId: string } {
    if (!isDevAuthAllowed()) {
      throw new Error("dev_auth_disabled");
    }
    const subject = options?.subject ?? `user_${newSecret(8)}`;
    const deviceToken = newSecret();
    const deviceId = newId("dev");
    this.store.devices.set(deviceId, {
      deviceId,
      subject,
      label: options?.deviceLabel ?? "test-device",
      deviceSecretHash: sha256(deviceToken),
      createdAt: new Date().toISOString()
    });
    const grantId = newId("grant");
    this.store.grants.set(grantId, {
      grantId,
      subject,
      deviceId,
      peerAllowlist: options?.peers ?? [],
      scopes: options?.scopes ?? [...ALL_REMOTE_MCP_SCOPES],
      createdAt: new Date().toISOString()
    });
    this.store.record({ type: "grant.seeded", subject, deviceId, grantId });
    return { subject, deviceId, deviceToken, grantId };
  }

  issueAuthorizationCode(input: {
    subject: string;
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    grantId: string;
    scopes: RemoteMcpScope[];
    resource?: string;
  }): string {
    this.assertResourceParameter(input.resource);
    const client = this.store.clients.get(input.clientId);
    if (!client) {
      throw new Error("invalid_client");
    }
    if (
      !client.redirectUris.includes(input.redirectUri) &&
      !this.isLoopbackRedirect(input.redirectUri) &&
      !this.isChatGptRedirect(input.redirectUri)
    ) {
      throw new Error("invalid_redirect_uri");
    }
    const grant = this.store.getActiveGrant(input.grantId);
    if (!grant || grant.subject !== input.subject) {
      throw new Error("invalid_grant");
    }
    const code = newSecret();
    this.authCodes.set(sha256(code), {
      codeHash: sha256(code),
      subject: input.subject,
      clientId: input.clientId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      codeChallengeMethod: "S256",
      grantId: input.grantId,
      scopes: input.scopes,
      expiresAt: Date.now() + 5 * 60_000
    });
    this.store.record({
      type: "oauth.auth_code_issued",
      subject: input.subject,
      grantId: input.grantId
    });
    return code;
  }

  exchangeAuthorizationCode(input: {
    code: string;
    clientId: string;
    redirectUri: string;
    codeVerifier: string;
  }): { accessToken: string; refreshToken: string; expiresIn: number; scope: string } {
    if (this.store.usedAuthCodes.has(sha256(input.code))) {
      throw new Error("invalid_grant_replay");
    }
    const record = this.authCodes.get(sha256(input.code));
    if (!record || record.expiresAt <= Date.now()) {
      throw new Error("invalid_grant");
    }
    if (record.clientId !== input.clientId || record.redirectUri !== input.redirectUri) {
      throw new Error("invalid_grant");
    }
    if (
      record.codeChallengeMethod !== "S256" ||
      pkceS256(input.codeVerifier) !== record.codeChallenge
    ) {
      throw new Error("invalid_pkce");
    }
    this.authCodes.delete(sha256(input.code));
    this.store.usedAuthCodes.add(sha256(input.code));
    return this.issueTokenPair({
      subject: record.subject,
      clientId: record.clientId,
      grantId: record.grantId,
      scopes: record.scopes
    });
  }

  refresh(input: { refreshToken: string; clientId: string }): {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    scope: string;
  } {
    const existing = this.store.findRefreshByRawToken(input.refreshToken);
    if (!existing || existing.revokedAt || existing.clientId !== input.clientId) {
      throw new Error("invalid_grant");
    }
    if (Date.parse(existing.expiresAt) <= Date.now()) {
      throw new Error("invalid_grant");
    }
    // Refresh rotation + reuse detection
    existing.revokedAt = new Date().toISOString();
    const access = this.store.accessTokens.get(existing.accessTokenId);
    if (access) {
      access.revokedAt = new Date().toISOString();
    }
    const grant = this.store.getActiveGrant(existing.grantId);
    if (!grant) {
      throw new Error("invalid_grant");
    }
    const pair = this.issueTokenPair({
      subject: existing.subject,
      clientId: existing.clientId,
      grantId: existing.grantId,
      scopes: grant.scopes,
      rotatedFrom: existing.tokenId
    });
    this.store.record({
      type: "oauth.refresh_rotated",
      subject: existing.subject,
      grantId: existing.grantId
    });
    return pair;
  }

  revoke(rawToken: string): void {
    const access = this.store.findAccessByRawToken(rawToken);
    if (access) {
      access.revokedAt = new Date().toISOString();
      this.store.record({
        type: "oauth.access_revoked",
        subject: access.subject,
        grantId: access.grantId
      });
      return;
    }
    const refresh = this.store.findRefreshByRawToken(rawToken);
    if (refresh) {
      refresh.revokedAt = new Date().toISOString();
      const accessToken = this.store.accessTokens.get(refresh.accessTokenId);
      if (accessToken) {
        accessToken.revokedAt = new Date().toISOString();
      }
      this.store.record({
        type: "oauth.refresh_revoked",
        subject: refresh.subject,
        grantId: refresh.grantId
      });
    }
  }

  verifyAccessToken(raw: string): {
    subject: string;
    grantId: string;
    scopes: RemoteMcpScope[];
    clientId: string;
  } {
    const token = this.store.findAccessByRawToken(raw);
    if (!token || token.revokedAt) {
      throw new Error("invalid_token");
    }
    if (Date.parse(token.expiresAt) <= Date.now()) {
      throw new Error("token_expired");
    }
    if (token.audience !== this.config.resource) {
      throw new Error("invalid_audience");
    }
    const grant = this.store.getActiveGrant(token.grantId);
    if (!grant) {
      throw new Error("grant_revoked");
    }
    return {
      subject: token.subject,
      grantId: token.grantId,
      scopes: token.scopes,
      clientId: token.clientId
    };
  }

  private issueTokenPair(input: {
    subject: string;
    clientId: string;
    grantId: string;
    scopes: RemoteMcpScope[];
    rotatedFrom?: string;
  }): { accessToken: string; refreshToken: string; expiresIn: number; scope: string } {
    const accessRaw = newSecret();
    const refreshRaw = newSecret();
    const accessId = newId("atk");
    const refreshId = newId("rtk");
    const now = Date.now();
    this.store.accessTokens.set(accessId, {
      tokenId: accessId,
      tokenHash: sha256(accessRaw),
      subject: input.subject,
      grantId: input.grantId,
      clientId: input.clientId,
      scopes: input.scopes,
      audience: this.config.resource,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.config.accessTokenTtlSec * 1000).toISOString()
    });
    this.store.refreshTokens.set(refreshId, {
      tokenId: refreshId,
      tokenHash: sha256(refreshRaw),
      accessTokenId: accessId,
      subject: input.subject,
      grantId: input.grantId,
      clientId: input.clientId,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.config.refreshTokenTtlSec * 1000).toISOString(),
      ...(input.rotatedFrom ? { rotatedFrom: input.rotatedFrom } : {})
    });
    this.store.record({
      type: "oauth.token_issued",
      subject: input.subject,
      grantId: input.grantId
    });
    return {
      accessToken: accessRaw,
      refreshToken: refreshRaw,
      expiresIn: this.config.accessTokenTtlSec,
      scope: input.scopes.join(" ")
    };
  }

  private isLoopbackRedirect(uri: string): boolean {
    try {
      const url = new URL(uri);
      return url.hostname === "127.0.0.1" || url.hostname === "localhost";
    } catch {
      return false;
    }
  }

  private isChatGptRedirect(uri: string): boolean {
    try {
      const url = new URL(uri);
      return (
        (url.hostname === "chatgpt.com" || url.hostname === "chat.openai.com") &&
        (url.pathname.includes("/oauth") || url.pathname.includes("/connector"))
      );
    } catch {
      return false;
    }
  }
}

function isHttpsClientMetadataUrl(clientId: string): boolean {
  try {
    const url = new URL(clientId);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

function isDevLoopbackClientMetadataUrl(clientId: string): boolean {
  if (!isDevAuthAllowed()) return false;
  try {
    const url = new URL(clientId);
    return (
      url.protocol === "http:" &&
      (url.hostname === "127.0.0.1" || url.hostname === "localhost")
    );
  } catch {
    return false;
  }
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: pkceS256(verifier) };
}
