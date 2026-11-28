import {
  clearDeviceCredentials,
  connectRemoteMcpDevice,
  loadDeviceCredentials,
  openControlInboxInBrowser,
  remoteMcpCredentialsPath,
  saveDeviceCredentials
} from "@pairmesh/client";
import { executeRemoteDeviceTool } from "@pairmesh/mcp/server";
import { flagValue } from "../args.js";
import { cliBinaryLabel } from "../cli-brand.js";
import { createSessionManagerFromResolvedConfig } from "../context.js";
import { resolveCommandWorkspace } from "../workspace.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runRemoteMcpCommand(
  action: string | undefined,
  flags: Record<string, string> = {}
): Promise<void> {
  const bin = cliBinaryLabel();
  const command = action ?? "status";

  if (command === "status") {
    const creds = await loadDeviceCredentials();
    if (!creds) {
      console.log("No Remote MCP device credentials found.");
      console.log(`Expected: ${remoteMcpCredentialsPath()}`);
      console.log(`Enroll: ${bin} remote-mcp enroll --gateway <url>`);
      return;
    }
    console.log("Remote MCP device");
    console.log(`  Gateway: ${creds.gatewayUrl}`);
    console.log(`  Device:  ${creds.deviceId} (${creds.label})`);
    console.log(`  Subject: ${creds.subject}`);
    console.log(`  Path:    ${remoteMcpCredentialsPath()}`);
    return;
  }

  if (command === "revoke-local") {
    const cleared = await clearDeviceCredentials();
    console.log(cleared ? "Local Remote MCP credentials cleared." : "No local credentials to clear.");
    return;
  }

  if (command === "enroll") {
    const gateway = flagValue(flags, "gateway");
    if (!gateway) {
      console.log(`Usage: ${bin} remote-mcp enroll --gateway <url> [--label <name>] [--subject <id>]`);
      console.log(`  Browser flow (default): opens verification URL and polls for approval.`);
      console.log(`  Direct (dev):           pass --subject when gateway allows dev auth.`);
      process.exitCode = 1;
      return;
    }
    const gatewayUrl = gateway.replace(/\/$/, "");
    const label = flagValue(flags, "label") ?? "local-device";
    const subject = flagValue(flags, "subject");

    if (subject) {
      const response = await fetch(new URL("/device/enroll", gatewayUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ subject, label })
      });
      if (!response.ok) {
        throw new Error(`Enrollment failed (${response.status}): ${await response.text()}`);
      }
      const body = (await response.json()) as {
        deviceId: string;
        deviceToken: string;
        subject: string;
        label: string;
      };
      const path = await saveDeviceCredentials({
        gatewayUrl,
        deviceId: body.deviceId,
        deviceToken: body.deviceToken,
        subject: body.subject,
        label: body.label,
        enrolledAt: new Date().toISOString()
      });
      console.log("Device enrolled (direct).");
      console.log(`  Device: ${body.deviceId}`);
      console.log(`  Saved:  ${path}`);
      console.log(`Next: ${bin} remote-mcp connect`);
      return;
    }

    const begin = await fetch(new URL("/device/enroll/begin", gatewayUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label })
    });
    if (!begin.ok) {
      throw new Error(`Enrollment begin failed (${begin.status}): ${await begin.text()}`);
    }
    const started = (await begin.json()) as {
      deviceCode: string;
      userCode: string;
      verification_uri: string;
      interval: number;
      expiresIn: number;
    };
    console.log("Authorize this device in your browser.");
    console.log(`  User code: ${started.userCode}`);
    console.log(`  URL:       ${started.verification_uri}`);
    const opened = await openControlInboxInBrowser(started.verification_uri);
    if (!opened) {
      console.log("Could not open a browser automatically — open the URL above.");
    }

    const deadline = Date.now() + started.expiresIn * 1000;
    const intervalMs = Math.max(1, started.interval) * 1000;
    while (Date.now() < deadline) {
      await sleep(intervalMs);
      const poll = await fetch(new URL("/device/enroll/poll", gatewayUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ device_code: started.deviceCode })
      });
      const body = (await poll.json()) as {
        status: string;
        deviceId?: string;
        deviceToken?: string;
        subject?: string;
        label?: string;
      };
      if (body.status === "authorization_pending") continue;
      if (body.status === "approved" && body.deviceId && body.deviceToken && body.subject) {
        const path = await saveDeviceCredentials({
          gatewayUrl,
          deviceId: body.deviceId,
          deviceToken: body.deviceToken,
          subject: body.subject,
          label: body.label ?? label,
          enrolledAt: new Date().toISOString()
        });
        console.log("Device enrolled.");
        console.log(`  Device: ${body.deviceId}`);
        console.log(`  Saved:  ${path}`);
        console.log(`Next: ${bin} remote-mcp connect`);
        return;
      }
      throw new Error(`Enrollment ${body.status}`);
    }
    throw new Error("Enrollment timed out");
  }

  if (command === "connect") {
    const creds = await loadDeviceCredentials();
    if (!creds) {
      console.log("No credentials. Run enroll first.");
      process.exitCode = 1;
      return;
    }
    await resolveCommandWorkspace(flagValue(flags, "workspace"));
    const manager = await createSessionManagerFromResolvedConfig();
    console.log(`Connecting device ${creds.deviceId} to ${creds.gatewayUrl} …`);
    const ac = new AbortController();
    const onSignal = () => ac.abort();
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    try {
      await connectRemoteMcpDevice({
        credentials: creds,
        signal: ac.signal,
        onOnline: () => console.log("Outbound device channel online. Ctrl+C to disconnect."),
        onOffline: (reason) => console.log(`Device channel offline (${reason}).`),
        onInvoke: async (request) =>
          executeRemoteDeviceTool({
            sessionManager: manager,
            toolName: request.toolName,
            args: request.args,
            grant: request.grant
          })
      });
    } finally {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
    return;
  }

  console.log("Unknown remote-mcp action. Usage:");
  console.log(`  ${bin} remote-mcp enroll --gateway <url>`);
  console.log(`  ${bin} remote-mcp connect`);
  console.log(`  ${bin} remote-mcp status`);
  console.log(`  ${bin} remote-mcp revoke-local`);
  process.exitCode = 1;
}
