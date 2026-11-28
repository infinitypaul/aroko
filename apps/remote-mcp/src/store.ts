import { createHash, randomBytes } from "node:crypto";
import type {
  AuditEvent,
  RemoteMcpAccessToken,
  RemoteMcpDevice,
  RemoteMcpGrant,
  RemoteMcpRefreshToken
} from "./types.js";

export function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(16).toString("hex")}`;
}

export function newSecret(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** In-memory durable store for isolated/dev gateway. S24-5B replaces with encrypted persistence. */
export class RemoteMcpStore {
  readonly devices = new Map<string, RemoteMcpDevice>();
  readonly grants = new Map<string, RemoteMcpGrant>();
  readonly accessTokens = new Map<string, RemoteMcpAccessToken>();
  readonly refreshTokens = new Map<string, RemoteMcpRefreshToken>();
  readonly usedAuthCodes = new Set<string>();
  readonly audit: AuditEvent[] = [];
  /** OAuth clients: clientId → redirect URIs */
  readonly clients = new Map<string, { redirectUris: string[]; tokenEndpointAuthMethod: string }>();

  record(event: Omit<AuditEvent, "at">): void {
    this.audit.push({ at: new Date().toISOString(), ...event });
    this.touch();
  }

  /** Hook for durable backends. */
  touch(): void {
    // no-op in memory
  }

  getActiveGrant(grantId: string): RemoteMcpGrant | undefined {
    const grant = this.grants.get(grantId);
    if (!grant || grant.revokedAt) {
      return undefined;
    }
    if (grant.expiresAt && Date.parse(grant.expiresAt) <= Date.now()) {
      return undefined;
    }
    return grant;
  }

  findAccessByRawToken(raw: string): RemoteMcpAccessToken | undefined {
    const hash = sha256(raw);
    for (const token of this.accessTokens.values()) {
      if (token.tokenHash === hash) {
        return token;
      }
    }
    return undefined;
  }

  findRefreshByRawToken(raw: string): RemoteMcpRefreshToken | undefined {
    const hash = sha256(raw);
    for (const token of this.refreshTokens.values()) {
      if (token.tokenHash === hash) {
        return token;
      }
    }
    return undefined;
  }
}
