
export type RemoteMcpScope =
  | "mcp:status"
  | "mcp:peers"
  | "mcp:ask"
  | "mcp:propose"
  | "mcp:threads"
  | "mcp:actions"
  | "mcp:health";

export interface RemoteMcpToolPolicy {
  name: string;
  scopes: readonly RemoteMcpScope[];
  /** When true, peer argument must be in the grant allowlist */
  requiresPeerGrant: boolean;
  peerArg?: string;
}

/** Explicit remote allowlist — never auto-derived from local tool registration. */
export const REMOTE_MCP_TOOL_ALLOWLIST: readonly RemoteMcpToolPolicy[] = [
  { name: "pairmesh_status", scopes: ["mcp:status"], requiresPeerGrant: false },
  { name: "pairmesh_list_peers", scopes: ["mcp:peers"], requiresPeerGrant: false },
  {
    name: "pairmesh_peer_health",
    scopes: ["mcp:health"],
    requiresPeerGrant: true,
    peerArg: "peer"
  },
  { name: "pairmesh_ask", scopes: ["mcp:ask"], requiresPeerGrant: true, peerArg: "peer" },
  { name: "pairmesh_ask_peer", scopes: ["mcp:ask"], requiresPeerGrant: true, peerArg: "peer" },
  { name: "pairmesh_send", scopes: ["mcp:ask"], requiresPeerGrant: true, peerArg: "peer" },
  { name: "pairmesh_follow_up", scopes: ["mcp:ask"], requiresPeerGrant: false },
  {
    name: "pairmesh_list_threads",
    scopes: ["mcp:threads"],
    requiresPeerGrant: true,
    peerArg: "peer"
  },
  { name: "pairmesh_get_thread", scopes: ["mcp:threads"], requiresPeerGrant: false },
  { name: "pairmesh_close_thread", scopes: ["mcp:threads"], requiresPeerGrant: false },
  { name: "pairmesh_inspection_status", scopes: ["mcp:ask"], requiresPeerGrant: false },
  { name: "pairmesh_wait_for_inspection", scopes: ["mcp:ask"], requiresPeerGrant: false },
  { name: "pairmesh_cancel_inspection", scopes: ["mcp:ask"], requiresPeerGrant: false },
  {
    name: "pairmesh_propose_change",
    scopes: ["mcp:propose"],
    requiresPeerGrant: true,
    peerArg: "peer"
  },
  {
    name: "pairmesh_request_apply",
    scopes: ["mcp:propose"],
    requiresPeerGrant: true,
    peerArg: "peer"
  },
  { name: "pairmesh_run_tests", scopes: ["mcp:propose"], requiresPeerGrant: true, peerArg: "peer" },
  { name: "pairmesh_action_status", scopes: ["mcp:actions"], requiresPeerGrant: false },
  { name: "pairmesh_wait_for_action", scopes: ["mcp:actions"], requiresPeerGrant: false },
  { name: "pairmesh_cancel_action", scopes: ["mcp:actions"], requiresPeerGrant: false }
] as const;

/** Local-only / high-risk tools that must never be remote-exported. */
export const REMOTE_MCP_TOOL_DENYLIST: readonly string[] = [
  "pairmesh_execute_process",
  // Receiver observational tools (not requester collaboration)
  "pairmesh_receiver_activity",
  "pairmesh_receiver_inbox",
  "pairmesh_receiver_permissions",
  "pairmesh_receiver_session"
] as const;

export function getRemoteMcpToolPolicy(name: string): RemoteMcpToolPolicy | undefined {
  return REMOTE_MCP_TOOL_ALLOWLIST.find((tool) => tool.name === name);
}

export function isRemoteMcpToolAllowed(name: string): boolean {
  if (REMOTE_MCP_TOOL_DENYLIST.includes(name)) {
    return false;
  }
  return getRemoteMcpToolPolicy(name) !== undefined;
}

/**
 * Peer authorization for Remote MCP grants.
 * - Empty allowlist means no peers (callers must consent to specific peers or `*`).
 * - `*` means all peers (explicit all-peers consent only).
 * - Otherwise exact case-insensitive equality (no substring matching).
 */
export function isPeerAuthorizedByGrant(
  peer: string,
  peerAllowlist: readonly string[]
): boolean {
  const normalized = peer.trim();
  if (!normalized) return false;
  if (peerAllowlist.length === 0) return false;
  if (peerAllowlist.some((allowed) => allowed === "*")) return true;
  return peerAllowlist.some((allowed) => allowed.toLowerCase() === normalized.toLowerCase());
}

export const ALL_REMOTE_MCP_SCOPES: readonly RemoteMcpScope[] = [
  "mcp:status",
  "mcp:peers",
  "mcp:ask",
  "mcp:propose",
  "mcp:threads",
  "mcp:actions",
  "mcp:health"
];
