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

export interface PortalUser {
  subject: string;
  githubId?: string;
  githubLogin?: string;
  /** Normalized verified email only. */
  email?: string;
  emailVerifiedAt?: string;
  login?: string;
  createdAt: string;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** In-memory store for isolated/dev gateway; DurableRemoteMcpStore persists to disk. */
export class RemoteMcpStore {
  readonly devices = new Map<string, RemoteMcpDevice>();
  readonly grants = new Map<string, RemoteMcpGrant>();
  readonly accessTokens = new Map<string, RemoteMcpAccessToken>();
  readonly refreshTokens = new Map<string, RemoteMcpRefreshToken>();
  readonly usedAuthCodes = new Set<string>();
  readonly audit: AuditEvent[] = [];
  /** OAuth clients: clientId → redirect URIs */
  readonly clients = new Map<string, { redirectUris: string[]; tokenEndpointAuthMethod: string }>();
  readonly users = new Map<string, PortalUser>();

  record(event: Omit<AuditEvent, "at">): void {
    this.audit.push({ at: new Date().toISOString(), ...event });
    this.touch();
  }

  upsertGithubUser(input: { githubId: string; login: string }): string {
    for (const user of this.users.values()) {
      if (user.githubId === input.githubId) {
        user.githubLogin = input.login;
        user.login = user.login ?? input.login;
        this.touch();
        return user.subject;
      }
    }
    const subject = `gh_${input.githubId}`;
    this.users.set(subject, {
      subject,
      githubId: input.githubId,
      githubLogin: input.login,
      login: input.login,
      createdAt: new Date().toISOString()
    });
    this.touch();
    return subject;
  }

  upsertVerifiedEmailUser(input: { email: string }): {
    subject: string;
    email: string;
    login: string;
    created: boolean;
  } {
    const email = normalizeEmail(input.email);
    for (const user of this.users.values()) {
      if (user.email === email) {
        return {
          subject: user.subject,
          email,
          login: user.login ?? email,
          created: false
        };
      }
    }
    const subject = `em_${newId("u").slice(2)}`;
    this.users.set(subject, {
      subject,
      email,
      emailVerifiedAt: new Date().toISOString(),
      login: email,
      createdAt: new Date().toISOString()
    });
    this.touch();
    return { subject, email, login: email, created: true };
  }

  linkVerifiedEmail(input: { subject: string; email: string }): PortalUser {
    const email = normalizeEmail(input.email);
    const target = this.users.get(input.subject);
    if (!target) throw Object.assign(new Error("user_not_found"), { status: 404 });
    for (const user of this.users.values()) {
      if (user.email === email && user.subject !== input.subject) {
        throw Object.assign(new Error("email_in_use"), { status: 409 });
      }
    }
    target.email = email;
    target.emailVerifiedAt = new Date().toISOString();
    target.login = target.login ?? email;
    this.touch();
    return target;
  }

  linkGithub(input: { subject: string; githubId: string; login: string }): PortalUser {
    const target = this.users.get(input.subject);
    if (!target) throw Object.assign(new Error("user_not_found"), { status: 404 });
    for (const user of this.users.values()) {
      if (user.githubId === input.githubId && user.subject !== input.subject) {
        throw Object.assign(new Error("github_in_use"), { status: 409 });
      }
    }
    target.githubId = input.githubId;
    target.githubLogin = input.login;
    target.login = target.login ?? input.login;
    this.touch();
    return target;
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
