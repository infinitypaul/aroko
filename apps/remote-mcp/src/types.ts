import type { RemoteMcpScope } from "@pairmesh/mcp/server";

export interface RemoteMcpGrant {
  grantId: string;
  subject: string;
  deviceId: string;
  /** Empty = all peers visible to the device (still filtered locally). */
  peerAllowlist: string[];
  scopes: RemoteMcpScope[];
  createdAt: string;
  expiresAt?: string;
  revokedAt?: string;
  /** OAuth client that received this grant (portal / consent). */
  clientId?: string;
}

export interface RemoteMcpDevice {
  deviceId: string;
  subject: string;
  label: string;
  deviceSecretHash: string;
  createdAt: string;
  lastSeenAt?: string;
  revokedAt?: string;
}

export interface RemoteMcpAccessToken {
  tokenId: string;
  tokenHash: string;
  subject: string;
  grantId: string;
  clientId: string;
  scopes: RemoteMcpScope[];
  audience: string;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
}

export interface RemoteMcpRefreshToken {
  tokenId: string;
  tokenHash: string;
  accessTokenId: string;
  subject: string;
  grantId: string;
  clientId: string;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
  rotatedFrom?: string;
}

export interface DeviceRpcRequest {
  type: "invoke";
  requestId: string;
  toolName: string;
  args: Record<string, unknown>;
  grant: Pick<RemoteMcpGrant, "grantId" | "peerAllowlist" | "scopes">;
}

export interface DeviceRpcResponse {
  type: "result" | "error";
  requestId: string;
  result?: unknown;
  error?: { code: string; message: string };
}

export interface AuditEvent {
  at: string;
  type: string;
  subject?: string;
  deviceId?: string;
  grantId?: string;
  toolName?: string;
  detail?: string;
}
