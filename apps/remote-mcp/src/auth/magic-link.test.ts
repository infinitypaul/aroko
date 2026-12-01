import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startRemoteMcpGateway } from "../http-server.js";
import { RemoteMcpStore } from "../store.js";
import {
  createEmailTransport,
  type EmailMessage,
  type EmailTransport
} from "../email/transport.js";
import { MagicLinkService, sanitizeRedirectPath } from "./magic-link.js";

class CaptureMailer implements EmailTransport {
  readonly name = "capture";
  messages: EmailMessage[] = [];
  async send(message: EmailMessage): Promise<{ id: string }> {
    this.messages.push(message);
    return { id: `cap_${this.messages.length}` };
  }
}

function extractLink(text: string): { id: string; token: string } {
  const match = text.match(/\/auth\/magic\/confirm\?id=([^&\s]+)&token=([^\s]+)/);
  if (!match) throw new Error("link_not_found");
  return { id: decodeURIComponent(match[1]!), token: decodeURIComponent(match[2]!) };
}

describe("sanitizeRedirectPath", () => {
  it("blocks open redirects", () => {
    expect(sanitizeRedirectPath("https://evil.example/phish")).toBe("/portal/");
    expect(sanitizeRedirectPath("//evil.example")).toBe("/portal/");
    expect(sanitizeRedirectPath("/portal/devices")).toBe("/portal/devices");
  });
});

describe("MagicLinkService", () => {
  it("registers, confirms once, rejects replay and expired tokens", async () => {
    const store = new RemoteMcpStore();
    const mailer = new CaptureMailer();
    const service = new MagicLinkService(store, mailer);

    await service.request({
      email: "Dev@Example.com",
      baseUrl: "http://127.0.0.1:9",
      ip: "127.0.0.1",
      redirectPath: "/portal/"
    });
    expect(mailer.messages).toHaveLength(1);
    const { id, token } = extractLink(mailer.messages[0]!.text);

    const peek = service.peek({ id, token });
    expect(peek.status).toBe("ok");

    const first = service.confirm({ id, token });
    expect(first.created).toBe(true);
    expect(first.email).toBe("dev@example.com");
    expect(first.subject.startsWith("em_")).toBe(true);

    expect(service.peek({ id, token }).status).toBe("consumed");
    expect(() => service.confirm({ id, token })).toThrow(/token_replay/);

    const again = await service.request({
      email: "dev@example.com",
      baseUrl: "http://127.0.0.1:9",
      ip: "127.0.0.1"
    });
    expect(again.ok).toBe(true);
    const second = extractLink(mailer.messages[1]!.text);
    const record = (
      service as unknown as { pending: Map<string, { expiresAt: string }> }
    ).pending.get(second.id);
    expect(record).toBeTruthy();
    record!.expiresAt = new Date(Date.now() - 1000).toISOString();
    expect(service.peek(second).status).toBe("expired");
    expect(() => service.confirm(second)).toThrow(/token_expired/);
  });

  it("prevents account takeover via duplicate email and unverified auto-link", async () => {
    const store = new RemoteMcpStore();
    const mailer = new CaptureMailer();
    const service = new MagicLinkService(store, mailer);

    const ghSubject = store.upsertGithubUser({ githubId: "42", login: "octo" });
    await service.request({
      email: "shared@example.com",
      baseUrl: "http://127.0.0.1:9",
      ip: "10.0.0.1"
    });
    const a = extractLink(mailer.messages[0]!.text);
    const emailUser = service.confirm(a);
    expect(emailUser.subject).not.toBe(ghSubject);

    expect(() =>
      store.linkVerifiedEmail({ subject: ghSubject, email: "shared@example.com" })
    ).toThrow(/email_in_use/);

    await service.request({
      email: "fresh@example.com",
      baseUrl: "http://127.0.0.1:9",
      ip: "10.0.0.2",
      linkSubject: ghSubject
    });
    const linked = service.confirm(extractLink(mailer.messages[1]!.text));
    expect(linked.linked).toBe(true);
    expect(linked.subject).toBe(ghSubject);
    expect(store.users.get(ghSubject)?.email).toBe("fresh@example.com");
  });

  it("is enumeration-safe on invalid email and rate limits quietly", async () => {
    const store = new RemoteMcpStore();
    const mailer = new CaptureMailer();
    const service = new MagicLinkService(store, mailer);
    expect(
      await service.request({ email: "not-an-email", baseUrl: "http://x", ip: "1.1.1.1" })
    ).toEqual({
      ok: true
    });
    expect(mailer.messages).toHaveLength(0);

    for (let i = 0; i < 8; i += 1) {
      await service.request({
        email: `user${i}@example.com`,
        baseUrl: "http://x",
        ip: "9.9.9.9"
      });
    }
    expect(mailer.messages).toHaveLength(8);
    // IP limiter: 8/hour — ninth request stays enumeration-safe and does not send.
    const limited = await service.request({
      email: "more@example.com",
      baseUrl: "http://x",
      ip: "9.9.9.9"
    });
    expect(limited).toEqual({ ok: true });
    expect(mailer.messages).toHaveLength(8);
  });
});

describe("S24-5I passwordless auth HTTP", () => {
  const previousEmailDir = process.env.AROKO_REMOTE_MCP_EMAIL_DIR;
  const previousDev = process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH;
  const previousResend = process.env.AROKO_EMAIL_RESEND_API_KEY;
  const previousSmtp = process.env.AROKO_EMAIL_SMTP_URL;
  const previousDataDir = process.env.AROKO_REMOTE_MCP_DATA_DIR;
  let emailDir = "";

  beforeEach(async () => {
    emailDir = await mkdtemp(join(tmpdir(), "aroko-mail-"));
    process.env.AROKO_REMOTE_MCP_EMAIL_DIR = emailDir;
    process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH = "1";
    // Isolate unit tests from maintainer live Resend/SMTP credentials in the shell env.
    delete process.env.AROKO_EMAIL_RESEND_API_KEY;
    delete process.env.AROKO_EMAIL_SMTP_URL;
    delete process.env.AROKO_REMOTE_MCP_DATA_DIR;
  });

  afterEach(() => {
    if (previousEmailDir === undefined) delete process.env.AROKO_REMOTE_MCP_EMAIL_DIR;
    else process.env.AROKO_REMOTE_MCP_EMAIL_DIR = previousEmailDir;
    if (previousDev === undefined) delete process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH;
    else process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH = previousDev;
    if (previousResend === undefined) delete process.env.AROKO_EMAIL_RESEND_API_KEY;
    else process.env.AROKO_EMAIL_RESEND_API_KEY = previousResend;
    if (previousSmtp === undefined) delete process.env.AROKO_EMAIL_SMTP_URL;
    else process.env.AROKO_EMAIL_SMTP_URL = previousSmtp;
    if (previousDataDir === undefined) delete process.env.AROKO_REMOTE_MCP_DATA_DIR;
    else process.env.AROKO_REMOTE_MCP_DATA_DIR = previousDataDir;
  });

  async function latestMailLink(): Promise<{ id: string; token: string }> {
    const files = (await readdir(emailDir)).filter((f) => f.endsWith(".json")).sort();
    expect(files.length).toBeGreaterThan(0);
    const raw = await readFile(join(emailDir, files.at(-1)!), "utf8");
    const parsed = JSON.parse(raw) as { text: string };
    return extractLink(parsed.text);
  }

  it("serves unified auth UI and completes magic-link sign-in with session", async () => {
    const gateway = await startRemoteMcpGateway({ host: "127.0.0.1", port: 0 });
    try {
      const authPage = await fetch(`${gateway.baseUrl}/auth/`);
      expect(authPage.status).toBe(200);
      expect(await authPage.text()).toContain("Continue with GitHub");

      const cfg = await fetch(`${gateway.baseUrl}/api/portal/public-config`).then((r) => r.json());
      expect(cfg.magicLinkEnabled).toBe(true);

      const request = await fetch(`${gateway.baseUrl}/auth/magic/request`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "alice@example.com", redirect: "//evil.example" })
      });
      expect(request.status).toBe(200);
      expect(await request.json()).toEqual({ ok: true });

      const { id, token } = await latestMailLink();
      const peek = await fetch(
        `${gateway.baseUrl}/auth/magic/peek?id=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}`
      ).then((r) => r.json());
      expect(peek.status).toBe("ok");

      const confirm = await fetch(`${gateway.baseUrl}/auth/magic/confirm`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, token })
      });
      expect(confirm.status).toBe(200);
      const confirmBody = (await confirm.json()) as { redirect: string; created: boolean };
      expect(confirmBody.created).toBe(true);
      expect(confirmBody.redirect).toBe("/portal/");
      const cookie = confirm.headers.get("set-cookie") ?? "";
      expect(cookie).toContain("aroko_portal_session=");

      const me = await fetch(`${gateway.baseUrl}/api/portal/me`, { headers: { cookie } });
      expect(me.status).toBe(200);
      const meBody = (await me.json()) as {
        email: string;
        methods: { email: boolean; github: boolean };
      };
      expect(meBody.email).toBe("alice@example.com");
      expect(meBody.methods.email).toBe(true);
      expect(meBody.methods.github).toBe(false);

      const replay = await fetch(`${gateway.baseUrl}/auth/magic/confirm`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, token })
      });
      expect(replay.status).toBe(400);
    } finally {
      await gateway.close();
    }
  });

  it("links verified email onto a GitHub-backed account and supports session revoke-all", async () => {
    const gateway = await startRemoteMcpGateway({ host: "127.0.0.1", port: 0 });
    try {
      const subject = gateway.store.upsertGithubUser({ githubId: "99", login: "linker" });
      const login = await fetch(`${gateway.baseUrl}/api/portal/dev-login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ subject })
      });
      const cookie = login.headers.get("set-cookie") ?? "";

      const link = await fetch(`${gateway.baseUrl}/api/portal/link/email`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ email: "linker@example.com" })
      });
      expect(link.status).toBe(200);

      const { id, token } = await latestMailLink();
      const confirm = await fetch(`${gateway.baseUrl}/auth/magic/confirm`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, token })
      });
      expect(confirm.status).toBe(200);
      const linkedCookie = confirm.headers.get("set-cookie") ?? "";
      const me = await fetch(`${gateway.baseUrl}/api/portal/me`, {
        headers: { cookie: linkedCookie }
      }).then((r) => r.json());
      expect(me.subject).toBe(subject);
      expect(me.email).toBe("linker@example.com");
      expect(me.methods.github).toBe(true);

      const revoke = await fetch(`${gateway.baseUrl}/api/portal/sessions/revoke-all`, {
        method: "POST",
        headers: { cookie: linkedCookie, "content-type": "application/json" },
        body: "{}"
      });
      expect(revoke.status).toBe(200);
      const after = await fetch(`${gateway.baseUrl}/api/portal/me`, {
        headers: { cookie: linkedCookie }
      });
      expect(after.status).toBe(401);
    } finally {
      await gateway.close();
    }
  });

  it("uses file email transport for local testing without paid services", async () => {
    const transport = createEmailTransport({ dataDir: emailDir });
    expect(transport.name).toBe("file");
    const sent = await transport.send({
      to: "local@example.com",
      subject: "test",
      text: "hello",
      html: "<p>hello</p>"
    });
    expect(sent.id).toMatch(/^mail_/);
    const files = await readdir(emailDir);
    expect(files.some((f) => f.endsWith(".json"))).toBe(true);
  });

  it("disables file email sink in production unless explicitly allowed", async () => {
    const previousEnv = process.env.AROKO_REMOTE_MCP_ENV;
    const previousAllow = process.env.AROKO_EMAIL_ALLOW_FILE_SINK;
    const previousResend = process.env.AROKO_EMAIL_RESEND_API_KEY;
    const previousSmtp = process.env.AROKO_EMAIL_SMTP_URL;
    try {
      process.env.AROKO_REMOTE_MCP_ENV = "production";
      delete process.env.AROKO_EMAIL_ALLOW_FILE_SINK;
      delete process.env.AROKO_EMAIL_RESEND_API_KEY;
      delete process.env.AROKO_EMAIL_SMTP_URL;
      const disabled = createEmailTransport({ dataDir: emailDir });
      expect(disabled.name).toBe("disabled");
      await expect(
        disabled.send({ to: "x@y.z", subject: "s", text: "t", html: "<p>t</p>" })
      ).rejects.toThrow(/email_unconfigured/);

      process.env.AROKO_EMAIL_ALLOW_FILE_SINK = "1";
      expect(createEmailTransport({ dataDir: emailDir }).name).toBe("file");
    } finally {
      if (previousEnv === undefined) delete process.env.AROKO_REMOTE_MCP_ENV;
      else process.env.AROKO_REMOTE_MCP_ENV = previousEnv;
      if (previousAllow === undefined) delete process.env.AROKO_EMAIL_ALLOW_FILE_SINK;
      else process.env.AROKO_EMAIL_ALLOW_FILE_SINK = previousAllow;
      if (previousResend === undefined) delete process.env.AROKO_EMAIL_RESEND_API_KEY;
      else process.env.AROKO_EMAIL_RESEND_API_KEY = previousResend;
      if (previousSmtp === undefined) delete process.env.AROKO_EMAIL_SMTP_URL;
      else process.env.AROKO_EMAIL_SMTP_URL = previousSmtp;
    }
  });
});
