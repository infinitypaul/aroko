/**
 * Provider-agnostic transactional email transport.
 * Prefer Resend or SMTP when configured.
 * Local default: file sink under AROKO_REMOTE_MCP_EMAIL_DIR (or dataDir/mail).
 * Production: file sink is DISABLED unless AROKO_EMAIL_ALLOW_FILE_SINK=1
 * (safe non-delivery / lab mode only — never claim live delivery).
 */

import { mkdir, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { isRemoteMcpProduction } from "../env.js";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailTransport {
  readonly name: string;
  send(message: EmailMessage): Promise<{ id: string }>;
}

export function createEmailTransport(options?: { dataDir?: string }): EmailTransport {
  const from = process.env.AROKO_EMAIL_FROM?.trim() || "Aroko <auth@aroko.dev>";
  const resendKey = process.env.AROKO_EMAIL_RESEND_API_KEY?.trim();
  if (resendKey) {
    return new ResendTransport(resendKey, from);
  }
  const smtpUrl = process.env.AROKO_EMAIL_SMTP_URL?.trim();
  if (smtpUrl) {
    return new SmtpTransport(smtpUrl, from);
  }

  const allowFile = process.env.AROKO_EMAIL_ALLOW_FILE_SINK === "1" || !isRemoteMcpProduction();
  if (!allowFile) {
    return new DisabledEmailTransport(
      "email_unconfigured: set AROKO_EMAIL_RESEND_API_KEY or AROKO_EMAIL_SMTP_URL (file sink disabled in production)"
    );
  }

  const dir =
    process.env.AROKO_REMOTE_MCP_EMAIL_DIR?.trim() ||
    (options?.dataDir ? join(options.dataDir, "mail") : join(process.cwd(), ".aroko-mail"));
  return new FileEmailTransport(dir);
}

/** Fail-closed transport used when production has no provider. */
class DisabledEmailTransport implements EmailTransport {
  readonly name = "disabled";
  constructor(private readonly reason: string) {}
  async send(_message: EmailMessage): Promise<{ id: string }> {
    throw new Error(this.reason);
  }
}

class FileEmailTransport implements EmailTransport {
  readonly name = "file";
  constructor(private readonly dir: string) {}

  async send(message: EmailMessage): Promise<{ id: string }> {
    await mkdir(this.dir, { recursive: true });
    const id = `mail_${Date.now().toString(16)}_${randomBytes(4).toString("hex")}`;
    const path = join(this.dir, `${id}.json`);
    // Never persist raw magic tokens in filenames; body may contain links for local testing only.
    await writeFile(
      path,
      `${JSON.stringify({ id, at: new Date().toISOString(), ...message }, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 }
    );
    return { id };
  }
}

class ResendTransport implements EmailTransport {
  readonly name = "resend";
  constructor(
    private readonly apiKey: string,
    private readonly from: string
  ) {}

  async send(message: EmailMessage): Promise<{ id: string }> {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text
      })
    });
    if (!response.ok) {
      throw new Error(`resend_failed:${response.status}`);
    }
    const body = (await response.json()) as { id?: string };
    return { id: body.id ?? `resend_${Date.now().toString(16)}` };
  }
}

/** Minimal SMTP client for submission (AUTH LOGIN) — works with Brevo/compatible relays. */
class SmtpTransport implements EmailTransport {
  readonly name = "smtp";
  constructor(
    private readonly smtpUrl: string,
    private readonly from: string
  ) {}

  async send(message: EmailMessage): Promise<{ id: string }> {
    const url = new URL(this.smtpUrl);
    const host = url.hostname;
    const port = Number(url.port || 587);
    const user = decodeURIComponent(url.username);
    const pass = decodeURIComponent(url.password);
    const id = `smtp_${createHash("sha256").update(`${message.to}:${Date.now()}`).digest("hex").slice(0, 16)}`;
    await smtpSend({
      host,
      port,
      user,
      pass,
      from: this.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      messageId: id
    });
    return { id };
  }
}

async function smtpSend(input: {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  messageId: string;
}): Promise<void> {
  const socket = createConnection({ host: input.host, port: input.port });
  const lines: string[] = [];
  await new Promise<void>((resolve, reject) => {
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const idx = buffer.indexOf("\r\n");
        if (idx < 0) break;
        lines.push(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 2);
      }
    });
    socket.on("error", reject);
    socket.on("connect", () => resolve());
  });

  const readCode = async (): Promise<string> => {
    const start = Date.now();
    while (Date.now() - start < 15_000) {
      const line = lines.shift();
      if (line) return line;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("smtp_timeout");
  };

  const write = async (cmd: string) => {
    socket.write(`${cmd}\r\n`);
  };

  const expect = async (prefix: string) => {
    const line = await readCode();
    if (!line.startsWith(prefix)) throw new Error(`smtp_unexpected:${line}`);
    return line;
  };

  await expect("220");
  await write(`EHLO aroko.local`);
  // Drain multi-line EHLO
  for (;;) {
    const line = await readCode();
    if (/^\d{3} /.test(line)) break;
  }
  if (input.user) {
    await write("AUTH LOGIN");
    await expect("334");
    await write(Buffer.from(input.user).toString("base64"));
    await expect("334");
    await write(Buffer.from(input.pass).toString("base64"));
    await expect("235");
  }
  const fromAddr = extractAddress(input.from);
  await write(`MAIL FROM:<${fromAddr}>`);
  await expect("250");
  await write(`RCPT TO:<${input.to}>`);
  await expect("250");
  await write("DATA");
  await expect("354");
  const boundary = `aroko_${input.messageId}`;
  const payload = [
    `From: ${input.from}`,
    `To: ${input.to}`,
    `Subject: ${input.subject}`,
    `Message-ID: <${input.messageId}@aroko.local>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    input.text,
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "",
    input.html,
    `--${boundary}--`,
    "."
  ].join("\r\n");
  socket.write(`${payload}\r\n`);
  await expect("250");
  await write("QUIT");
  socket.end();
}

function extractAddress(from: string): string {
  const match = from.match(/<([^>]+)>/);
  return match?.[1] ?? from;
}
