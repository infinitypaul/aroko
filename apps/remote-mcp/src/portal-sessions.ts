import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export interface PortalSession {
  sessionId: string;
  subject: string;
  login?: string;
  createdAt: string;
  expiresAt: string;
}

const COOKIE_NAME = "aroko_portal_session";
const TTL_MS = 12 * 60 * 60 * 1000;

export class PortalSessionStore {
  private readonly sessions = new Map<string, PortalSession>();
  private readonly rawByHash = new Map<string, string>();

  create(input: { subject: string; login?: string }): { session: PortalSession; rawToken: string } {
    this.purge();
    const rawToken = randomBytes(32).toString("base64url");
    const sessionId = `sess_${randomBytes(12).toString("hex")}`;
    const now = Date.now();
    const session: PortalSession = {
      sessionId,
      subject: input.subject,
      login: input.login,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + TTL_MS).toISOString()
    };
    this.sessions.set(sessionId, session);
    this.rawByHash.set(hashToken(rawToken), sessionId);
    return { session, rawToken };
  }

  resolve(rawToken: string | undefined): PortalSession | undefined {
    if (!rawToken) return undefined;
    this.purge();
    const sessionId = this.rawByHash.get(hashToken(rawToken));
    if (!sessionId) return undefined;
    const session = this.sessions.get(sessionId);
    if (!session) return undefined;
    if (Date.parse(session.expiresAt) <= Date.now()) {
      this.destroy(rawToken);
      return undefined;
    }
    return session;
  }

  destroy(rawToken: string | undefined): void {
    if (!rawToken) return;
    const hash = hashToken(rawToken);
    const sessionId = this.rawByHash.get(hash);
    this.rawByHash.delete(hash);
    if (sessionId) this.sessions.delete(sessionId);
  }

  /** Revoke every portal session for a subject (account recovery / sign-out everywhere). */
  destroyAllForSubject(subject: string): number {
    let count = 0;
    for (const [hash, sessionId] of [...this.rawByHash.entries()]) {
      const session = this.sessions.get(sessionId);
      if (session?.subject === subject) {
        this.rawByHash.delete(hash);
        this.sessions.delete(sessionId);
        count += 1;
      }
    }
    return count;
  }

  private purge(): void {
    const now = Date.now();
    for (const [hash, sessionId] of this.rawByHash) {
      const session = this.sessions.get(sessionId);
      if (!session || Date.parse(session.expiresAt) <= now) {
        this.rawByHash.delete(hash);
        this.sessions.delete(sessionId);
      }
    }
  }
}

export function readPortalCookie(req: IncomingMessage): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE_NAME) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

function cookieDomainAttribute(): string | undefined {
  const raw = process.env.AROKO_PORTAL_COOKIE_DOMAIN?.trim();
  if (!raw) return undefined;
  // Require leading dot for subdomain sharing (e.g. .aroko.dev).
  return raw.startsWith(".") ? raw : `.${raw}`;
}

export function setPortalCookie(res: ServerResponse, rawToken: string, secure: boolean): void {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.floor(TTL_MS / 1000)}`
  ];
  if (secure) parts.push("Secure");
  const domain = cookieDomainAttribute();
  if (domain) parts.push(`Domain=${domain}`);
  res.setHeader("set-cookie", parts.join("; "));
}

export function clearPortalCookie(res: ServerResponse, secure: boolean): void {
  const parts = [`${COOKIE_NAME}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (secure) parts.push("Secure");
  const domain = cookieDomainAttribute();
  if (domain) parts.push(`Domain=${domain}`);
  res.setHeader("set-cookie", parts.join("; "));
}

function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
