import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { sha256, newId } from "../store.js";
import type { EmailTransport } from "../email/transport.js";
import { magicLinkEmail } from "../email/templates.js";
import { SlidingWindowRateLimiter } from "../rate-limit.js";
import type { PortalUser, RemoteMcpStore } from "../store.js";

const TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_PER_EMAIL = 3;

interface MagicLinkRecord {
  id: string;
  emailHash: string;
  /** In-memory only until consumed — never written to durable store. */
  email: string;
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  consumedAt?: string;
  redirectPath: string;
  /** When set, successful confirm links email onto this subject instead of upserting. */
  linkSubject?: string;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function hashEmail(email: string): string {
  return sha256(normalizeEmail(email));
}

function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function equalHex(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function isPlausibleEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

export function sanitizeRedirectPath(path: string | undefined): string {
  if (!path || !path.startsWith("/") || path.startsWith("//") || path.includes("://")) {
    return "/portal/";
  }
  return path;
}

export class MagicLinkService {
  private readonly pending = new Map<string, MagicLinkRecord>();
  private readonly ipLimiter = new SlidingWindowRateLimiter(8, 60 * 60_000);
  private readonly emailLimiter = new SlidingWindowRateLimiter(5, 60 * 60_000);

  constructor(
    private readonly store: RemoteMcpStore,
    private readonly mailer: EmailTransport
  ) {}

  /**
   * Enumeration-safe: always returns ok. Sends mail only when rate limits allow.
   */
  async request(input: {
    email: string;
    baseUrl: string;
    ip: string;
    redirectPath?: string;
    linkSubject?: string;
  }): Promise<{ ok: true }> {
    const email = normalizeEmail(input.email);
    if (!isPlausibleEmail(email)) return { ok: true };
    if (
      !this.ipLimiter.allow(`ip:${input.ip}`) ||
      !this.emailLimiter.allow(`em:${hashEmail(email)}`)
    ) {
      this.store.record({ type: "auth.magic_rate_limited", detail: input.ip });
      return { ok: true };
    }

    let outstanding = 0;
    for (const record of this.pending.values()) {
      if (record.emailHash === hashEmail(email) && !record.consumedAt) outstanding += 1;
    }
    if (outstanding >= MAX_PENDING_PER_EMAIL) return { ok: true };

    const rawToken = randomBytes(32).toString("base64url");
    const id = newId("ml");
    const now = Date.now();
    this.pending.set(id, {
      id,
      emailHash: hashEmail(email),
      email,
      tokenHash: hashToken(rawToken),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + TTL_MS).toISOString(),
      redirectPath: sanitizeRedirectPath(input.redirectPath),
      linkSubject: input.linkSubject
    });
    this.store.record({ type: "auth.magic_requested", detail: hashEmail(email).slice(0, 12) });

    const link = `${input.baseUrl}/auth/magic/confirm?id=${encodeURIComponent(id)}&token=${encodeURIComponent(rawToken)}`;
    const content = magicLinkEmail({
      link,
      expiresMinutes: Math.floor(TTL_MS / 60_000)
    });
    try {
      await this.mailer.send({
        to: email,
        subject: content.subject,
        text: content.text,
        html: content.html
      });
    } catch {
      // Enumeration-safe: do not reveal delivery failure to the client.
      this.store.record({ type: "auth.magic_send_failed", detail: hashEmail(email).slice(0, 12) });
      this.pending.delete(id);
    }
    return { ok: true };
  }

  /** GET preview for scanners — does not consume. */
  peek(input: { id: string; token: string }): {
    status: "ok" | "invalid" | "expired" | "consumed";
    redirectPath?: string;
  } {
    const record = this.pending.get(input.id);
    if (!record || !equalHex(record.tokenHash, hashToken(input.token))) {
      return { status: "invalid" };
    }
    if (record.consumedAt) return { status: "consumed" };
    if (Date.parse(record.expiresAt) <= Date.now()) return { status: "expired" };
    return { status: "ok", redirectPath: record.redirectPath };
  }

  /** POST confirm — single-use consume. */
  confirm(input: { id: string; token: string }): {
    subject: string;
    email: string;
    login: string;
    redirectPath: string;
    created: boolean;
    linked: boolean;
  } {
    const record = this.pending.get(input.id);
    if (!record || !equalHex(record.tokenHash, hashToken(input.token))) {
      throw Object.assign(new Error("invalid_token"), { status: 400 });
    }
    if (record.consumedAt) {
      throw Object.assign(new Error("token_replay"), { status: 400 });
    }
    if (Date.parse(record.expiresAt) <= Date.now()) {
      throw Object.assign(new Error("token_expired"), { status: 400 });
    }

    record.consumedAt = new Date().toISOString();
    const email = record.email;
    record.email = "";

    if (record.linkSubject) {
      const user = this.store.linkVerifiedEmail({
        subject: record.linkSubject,
        email
      });
      this.store.record({ type: "auth.email_linked", subject: user.subject });
      return {
        subject: user.subject,
        email,
        login: user.login ?? email,
        redirectPath: record.redirectPath,
        created: false,
        linked: true
      };
    }

    const result = this.store.upsertVerifiedEmailUser({ email });
    this.store.record({
      type: "auth.magic_consumed",
      subject: result.subject,
      detail: record.emailHash.slice(0, 12)
    });
    return {
      subject: result.subject,
      email: result.email,
      login: result.login,
      redirectPath: record.redirectPath,
      created: result.created,
      linked: false
    };
  }
}

export type { PortalUser };
