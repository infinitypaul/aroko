import type { SessionManager } from "@pairmesh/client";
import {
  askPairMeshNatural,
  askPairMeshPeer,
  cancelPairMeshAction,
  cancelPairMeshInspection,
  closePairMeshThread,
  followUpPairMeshInspection,
  getPairMeshActionStatus,
  getPairMeshInspectionStatus,
  getPairMeshPeerHealth,
  getPairMeshStatus,
  getPairMeshThread,
  listPairMeshPeers,
  listPairMeshThreads,
  proposePairMeshChange,
  requestPairMeshApply,
  runPairMeshTests,
  sendPairMeshMessage,
  waitForPairMeshAction,
  waitForPairMeshInspection
} from "./tools/handlers.js";
import {
  getRemoteMcpToolPolicy,
  isPeerAuthorizedByGrant,
  isRemoteMcpToolAllowed,
  type RemoteMcpScope
} from "./remote-allowlist.js";

type Handler = (manager: SessionManager, args: Record<string, unknown>) => Promise<unknown>;

const HANDLERS: Record<string, Handler> = {
  pairmesh_status: (manager) => getPairMeshStatus(manager),
  pairmesh_list_peers: (manager) => listPairMeshPeers(manager),
  pairmesh_peer_health: (manager, args) => getPairMeshPeerHealth(manager, String(args.peer ?? "")),
  pairmesh_ask: (manager, args) =>
    askPairMeshNatural(
      manager,
      String(args.peer ?? ""),
      String(args.request ?? ""),
      args.intent as "inspect" | "propose" | "goal",
      args.waitMs as number | undefined
    ),
  pairmesh_ask_peer: (manager, args) =>
    askPairMeshPeer(manager, String(args.peer ?? ""), String(args.question ?? "")),
  pairmesh_send: (manager, args) =>
    sendPairMeshMessage(manager, String(args.peer ?? ""), String(args.message ?? "")),
  pairmesh_follow_up: (manager, args) =>
    followUpPairMeshInspection(manager, String(args.threadId ?? ""), String(args.question ?? "")),
  pairmesh_list_threads: (manager, args) =>
    listPairMeshThreads(manager, args.peer ? String(args.peer) : undefined),
  pairmesh_get_thread: (manager, args) => getPairMeshThread(manager, String(args.threadId ?? "")),
  pairmesh_close_thread: (manager, args) => closePairMeshThread(manager, String(args.threadId ?? "")),
  pairmesh_inspection_status: (manager, args) =>
    getPairMeshInspectionStatus(manager, String(args.requestId ?? "")),
  pairmesh_wait_for_inspection: (manager, args) =>
    waitForPairMeshInspection(
      manager,
      String(args.requestId ?? ""),
      args.waitMs as number | undefined
    ),
  pairmesh_cancel_inspection: (manager, args) =>
    cancelPairMeshInspection(manager, String(args.requestId ?? "")),
  pairmesh_propose_change: (manager, args) =>
    proposePairMeshChange(manager, String(args.peer ?? ""), String(args.instruction ?? "")),
  pairmesh_request_apply: (manager, args) =>
    requestPairMeshApply(
      manager,
      String(args.peer ?? ""),
      String(args.artifactId ?? ""),
      String(args.contentHash ?? "")
    ),
  pairmesh_run_tests: (manager, args) =>
    runPairMeshTests(manager, String(args.peer ?? ""), String(args.profile ?? "")),
  pairmesh_action_status: (manager, args) =>
    getPairMeshActionStatus(manager, String(args.actionId ?? "")),
  pairmesh_wait_for_action: (manager, args) =>
    waitForPairMeshAction(manager, String(args.actionId ?? ""), args.waitMs as number | undefined),
  pairmesh_cancel_action: (manager, args) => cancelPairMeshAction(manager, String(args.actionId ?? ""))
};

export interface RemoteDeviceGrantView {
  peerAllowlist: string[];
  scopes: readonly string[];
}

/**
 * Local-side Remote MCP tool executor with defense-in-depth allowlist + grant checks.
 * Used by the outbound device connector and the in-process local bridge.
 */
export async function executeRemoteDeviceTool(options: {
  sessionManager: SessionManager;
  toolName: string;
  args: Record<string, unknown>;
  grant: RemoteDeviceGrantView;
  /** Optional extra local scope ceiling (device connector local policy). */
  deviceScopes?: readonly RemoteMcpScope[];
}): Promise<unknown> {
  const { toolName, args, grant, sessionManager, deviceScopes } = options;
  if (!isRemoteMcpToolAllowed(toolName)) {
    throw new Error(`tool_not_remotable:${toolName}`);
  }
  const policy = getRemoteMcpToolPolicy(toolName);
  if (!policy) {
    throw new Error(`tool_unknown:${toolName}`);
  }
  if (deviceScopes && !policy.scopes.every((scope) => deviceScopes.includes(scope))) {
    throw new Error(`device_scope_denied:${toolName}`);
  }
  if (!policy.scopes.every((scope) => grant.scopes.includes(scope))) {
    throw new Error(`grant_scope_denied:${toolName}`);
  }
  if (policy.requiresPeerGrant && policy.peerArg) {
    const peer = String(args[policy.peerArg] ?? "");
    if (!isPeerAuthorizedByGrant(peer, grant.peerAllowlist)) {
      throw new Error(`peer_denied:${peer || "(missing)"}`);
    }
  }
  const handler = HANDLERS[toolName];
  if (!handler) {
    throw new Error(`handler_missing:${toolName}`);
  }
  return handler(sessionManager, args);
}
