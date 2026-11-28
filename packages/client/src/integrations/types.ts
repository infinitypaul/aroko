import type { McpLaunchConfig } from "../cursor-mcp/mcp-launch.js";

/** MCP requester integration targets (not coding-agent receiver adapters). */
export type McpIntegrationId =
  | "cursor"
  | "claude-desktop"
  | "claude-code"
  | "gemini-cli"
  | "vscode-copilot"
  | "windsurf"
  | "codex";

export type McpIntegrationScope = "project" | "user";

export type McpIntegrationStatus =
  "missing" | "configured" | "conflict" | "invalid" | "unsupported";

export interface McpIntegrationProvider {
  id: McpIntegrationId;
  /** Human label for prompts */
  label: string;
  /** Short description shown during init consent */
  description: string;
  scope: McpIntegrationScope;
  /** MCP requester support */
  requesterMcp: true;
  /** Whether this host is also a certified coding-agent receiver (informational) */
  receiverAgent: boolean;
  /** Config path relative to workspace, or absolute for user scope */
  describeTarget: (workspace: string) => string;
  detectInstalled: () => Promise<boolean>;
  inspect: (workspace: string) => Promise<McpIntegrationInspection>;
  register: (options: McpIntegrationWriteOptions) => Promise<McpIntegrationWriteResult>;
  remove: (options: McpIntegrationWriteOptions) => Promise<McpIntegrationWriteResult>;
}

export interface McpIntegrationInspection {
  id: McpIntegrationId;
  status: McpIntegrationStatus;
  targetPath: string;
  scope: McpIntegrationScope;
  proposed?: McpLaunchConfig;
  message: string;
  restartHint?: string;
}

export interface McpIntegrationWriteOptions {
  workspace: string;
  write: boolean;
  force?: boolean;
  /** Prefer absolute node + CLI entry for GUI-spawned hosts */
  guiSafe?: boolean;
}

export interface McpIntegrationWriteResult {
  id: McpIntegrationId;
  changed: boolean;
  status: McpIntegrationStatus;
  targetPath: string;
  message: string;
  restartHint?: string;
}

export interface DetectedMcpIntegration {
  id: McpIntegrationId;
  label: string;
  description: string;
  scope: McpIntegrationScope;
  installed: boolean;
  inspection: McpIntegrationInspection;
}
