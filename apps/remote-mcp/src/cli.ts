#!/usr/bin/env node
import { loadRemoteMcpEnvFile } from "./env.js";
import { startRemoteMcpGateway } from "./http-server.js";
import { readGithubOAuthConfig } from "./github-oauth.js";
import { createEmailTransport } from "./email/transport.js";

function flag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(`--${name}`);
  if (index < 0) return undefined;
  return argv[index + 1];
}

async function main(): Promise<void> {
  const envLoad = loadRemoteMcpEnvFile();
  const argv = process.argv.slice(2);
  const command = argv[0] ?? "serve";
  if (command !== "serve" && command !== "start") {
    console.error("Usage: aroko-remote-mcp serve [--host 127.0.0.1] [--port 8787]");
    process.exitCode = 1;
    return;
  }
  const host = flag(argv, "host") ?? "127.0.0.1";
  const portRaw = flag(argv, "port");
  const port = portRaw ? Number(portRaw) : 8787;
  const gateway = await startRemoteMcpGateway({ host, port });
  const mailer = createEmailTransport();
  console.log(`Aroko Remote MCP gateway listening on ${gateway.baseUrl}`);
  console.log(`MCP endpoint: ${gateway.baseUrl}/mcp`);
  console.log(`Sign in: ${gateway.baseUrl}/auth/`);
  console.log(`Account portal: ${gateway.baseUrl}/portal/`);
  console.log(`PRM: ${gateway.baseUrl}/.well-known/oauth-protected-resource`);
  console.log(`Device WS: ${gateway.baseUrl.replace("http", "ws")}/device`);
  console.log(
    `Auth: GitHub ${readGithubOAuthConfig() ? "configured" : "unconfigured"}; email transport=${mailer.name}`
  );
  if (envLoad.path) {
    console.log(`Env file loaded (${envLoad.loaded} keys): ${envLoad.path}`);
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
