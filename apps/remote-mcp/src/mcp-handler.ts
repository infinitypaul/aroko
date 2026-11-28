import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import {
  PAIRMESH_MCP_SERVER_NAME,
  PAIRMESH_MCP_SERVER_VERSION,
  REMOTE_MCP_TOOL_ALLOWLIST,
  getRemoteMcpToolPolicy,
  isPeerAuthorizedByGrant,
  type RemoteMcpScope
} from "@pairmesh/mcp/server";
import * as z from "zod";
import { getAuthContext } from "./auth-context.js";
import type { DeviceHub } from "./device-hub.js";
import type { OAuthService } from "./oauth.js";
import type { RemoteMcpStore } from "./store.js";
import { SlidingWindowRateLimiter } from "./rate-limit.js";

function scopeAllowed(have: readonly string[], need: readonly string[]): boolean {
  return need.every((scope) => have.includes(scope));
}

export function createRemoteMcpHttpHandler(options: {
  store: RemoteMcpStore;
  oauth: OAuthService;
  hub: DeviceHub;
  rateLimiter?: SlidingWindowRateLimiter;
}) {
  const rateLimiter = options.rateLimiter ?? new SlidingWindowRateLimiter(120, 60_000);

  return createMcpHandler(
    () => {
      const auth = getAuthContext();
      const grant = options.store.getActiveGrant(auth.grantId);
      if (!grant) {
        throw new Error("grant_revoked");
      }
      if (!options.hub.isOnline(grant.deviceId)) {
        // Still construct server; tool calls fail clearly when offline.
      }

      const server = new McpServer({
        name: `${PAIRMESH_MCP_SERVER_NAME}-remote`,
        version: PAIRMESH_MCP_SERVER_VERSION
      });

      for (const policy of REMOTE_MCP_TOOL_ALLOWLIST) {
        if (!scopeAllowed(auth.scopes, policy.scopes)) {
          continue;
        }
        server.registerTool(
          policy.name,
          {
            description: `Remote Aroko tool ${policy.name} (Plane B). Approvals remain local on the receiver.`,
            inputSchema: z.object({}).passthrough()
          },
          async (args) => {
            if (!rateLimiter.allow(`${auth.subject}:${policy.name}`)) {
              return {
                content: [{ type: "text" as const, text: "Rate limit exceeded." }],
                isError: true
              };
            }
            const record = getRemoteMcpToolPolicy(policy.name);
            if (!record || !scopeAllowed(auth.scopes, record.scopes)) {
              return {
                content: [{ type: "text" as const, text: "Tool not authorized for this grant." }],
                isError: true
              };
            }
            const peerArg = record.peerArg;
            if (record.requiresPeerGrant && peerArg) {
              const peer = String((args as Record<string, unknown>)[peerArg] ?? "");
              if (!isPeerAuthorizedByGrant(peer, grant.peerAllowlist)) {
                options.store.record({
                  type: "mcp.peer_denied",
                  subject: auth.subject,
                  grantId: grant.grantId,
                  toolName: policy.name,
                  detail: peer
                });
                return {
                  content: [
                    {
                      type: "text" as const,
                      text: `Peer "${peer}" is not authorized for this remote grant.`
                    }
                  ],
                  isError: true
                };
              }
            }
            try {
              const result = await options.hub.invoke({
                deviceId: grant.deviceId,
                toolName: policy.name,
                args: args as Record<string, unknown>,
                grant
              });
              options.store.record({
                type: "mcp.invoke_ok",
                subject: auth.subject,
                deviceId: grant.deviceId,
                grantId: grant.grantId,
                toolName: policy.name
              });
              // Device returns MCP tool result shape or plain object.
              if (
                result &&
                typeof result === "object" &&
                "content" in (result as Record<string, unknown>)
              ) {
                return result as { content: { type: "text"; text: string }[] };
              }
              return {
                content: [
                  {
                    type: "text" as const,
                    text: typeof result === "string" ? result : JSON.stringify(result)
                  }
                ]
              };
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              options.store.record({
                type: "mcp.invoke_error",
                subject: auth.subject,
                deviceId: grant.deviceId,
                grantId: grant.grantId,
                toolName: policy.name,
                detail: message
              });
              return {
                content: [{ type: "text" as const, text: message }],
                isError: true
              };
            }
          }
        );
      }

      return server;
    },
    { legacy: "stateless" }
  );
}
