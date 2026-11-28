import { existsSync } from "node:fs";
import { access } from "node:fs/promises";
import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { readBrandedEnv } from "@pairmesh/shared";
import type { OwnerNotificationPayload } from "./attention.js";

const execFileAsync = promisify(execFile);

/**
 * Platform-neutral delivery result.
 * Browser opening is intentionally NOT part of this API — callers must not
 * treat Inbox auto-open as notification success.
 */
export type NotificationDeliveryMethod =
  | "bundled-mac-notifier"
  | "system-mac-notifier"
  | "osascript"
  | "notify-send"
  | "none";

export interface NotificationDeliveryResult {
  delivered: boolean;
  method: NotificationDeliveryMethod;
  /** True when clicking the notification opens `payload.openUrl`. */
  clickOpensUrl: boolean;
  /**
   * True when the OS / notifier reported notification authorization denied
   * (e.g. legacy terminal-notifier exit 3). Never invent consent — callers may
   * coach the user toward System Settings.
   */
  permissionDenied?: boolean;
}

export interface DeliverOwnerNotificationOptions {
  /**
   * Optional override for resolving the legacy shipped macOS notifier binary
   * (tests / opt-in embeds only).
   */
  resolveBundledMacNotifierPath?: () => string | undefined;
  /** Test override — skip optional Homebrew/system installs. */
  systemMacNotifierPaths?: readonly string[];
  /**
   * When true, attempt the legacy adhoc-signed bundled/system terminal-notifier
   * first. Default false — Gatekeeper rejects the shipped adhoc binary from npm
   * installs (S24-3B). Prefer native osascript.
   */
  allowLegacyMacNotifierBinary?: boolean;
}

/**
 * Deliver a privacy-safe OS notification.
 *
 * macOS (default): native `osascript` `display notification` via argv (no
 * shell interpolation). Does not launch the shipped adhoc-signed
 * `terminal-notifier.app`, which Gatekeeper rejects after npm install.
 *
 * Legacy opt-in: set `AROKO_USE_BUNDLED_MAC_NOTIFIER=1` (or PairMesh alias) or
 * `allowLegacyMacNotifierBinary` for Developer ID / diagnostic paths only.
 *
 * Linux: notify-send. Windows: not implemented yet (returns none).
 *
 * Failure never throws to callers of OwnerPresence — collaboration continues
 * via Control Center / CLI even when OS notification delivery fails.
 *
 * Does not open a browser. Deep-links via notification click (`-open`) only
 * exist on the legacy terminal-notifier path; osascript reports
 * `clickOpensUrl: false` (open Control Center with `aroko open`).
 */
export async function deliverOwnerNotification(
  payload: OwnerNotificationPayload,
  options: DeliverOwnerNotificationOptions = {}
): Promise<NotificationDeliveryResult> {
  if (process.platform === "darwin") {
    if (legacyMacNotifierEnabled(options)) {
      const bundled =
        options.resolveBundledMacNotifierPath !== undefined
          ? options.resolveBundledMacNotifierPath()
          : resolveBundledMacNotifierPath();
      if (bundled) {
        return runMacNotifierBinary(bundled, payload, "bundled-mac-notifier");
      }
      const systemPaths = options.systemMacNotifierPaths ?? SYSTEM_MAC_NOTIFIER_PATHS;
      for (const systemPath of systemPaths) {
        if (await pathExists(systemPath)) {
          return runMacNotifierBinary(systemPath, payload, "system-mac-notifier");
        }
      }
    }
    return tryOsascript(payload);
  }

  if (process.platform === "linux") {
    return tryNotifySend(payload);
  }

  return { delivered: false, method: "none", clickOpensUrl: false };
}

function legacyMacNotifierEnabled(options: DeliverOwnerNotificationOptions): boolean {
  if (options.allowLegacyMacNotifierBinary === true) {
    return true;
  }
  const flag = readBrandedEnv({
    aroko: "AROKO_USE_BUNDLED_MAC_NOTIFIER",
    pairmesh: "PAIRMESH_USE_BUNDLED_MAC_NOTIFIER",
    env: process.env,
    defaultValue: ""
  });
  const value = (flag ?? "").trim().toLowerCase();
  return value === "1" || value === "true";
}

const SYSTEM_MAC_NOTIFIER_PATHS = [
  "/opt/homebrew/bin/terminal-notifier",
  "/usr/local/bin/terminal-notifier"
] as const;

/**
 * Resolve the legacy macOS notifier binary shipped under
 * `packages/client/vendor/macos/terminal-notifier.app`.
 * Not used on the default delivery path (S24-3B Gatekeeper).
 */
export function resolveBundledMacNotifierPath(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    // Runtime: packages/client/dist/notify → ../../vendor/macos/...
    join(
      here,
      "..",
      "..",
      "vendor",
      "macos",
      "terminal-notifier.app",
      "Contents",
      "MacOS",
      "terminal-notifier"
    ),
    // Dev / unusual layouts: packages/client/src/notify → same relative vendor
    join(
      here,
      "..",
      "..",
      "..",
      "vendor",
      "macos",
      "terminal-notifier.app",
      "Contents",
      "MacOS",
      "terminal-notifier"
    )
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * `…/PairMesh.app/Contents/MacOS/pairmesh` → `…/PairMesh.app`
 * Used so background PairMesh workers can post via LaunchServices.
 */
export function resolveMacAppBundlePath(binary: string): string | undefined {
  const marker = ".app/Contents/MacOS/";
  const index = binary.lastIndexOf(marker);
  if (index === -1) {
    return undefined;
  }
  return binary.slice(0, index + ".app".length);
}

async function runMacNotifierBinary(
  binary: string,
  payload: OwnerNotificationPayload,
  method: "bundled-mac-notifier" | "system-mac-notifier"
): Promise<NotificationDeliveryResult> {
  const args = ["-title", payload.title, "-message", payload.body, "-group", "pairmesh"];
  if (payload.openUrl) {
    args.push("-open", payload.openUrl);
  }

  // Direct exec first (matches Terminal probe). For .app bundles, if that
  // fails from a detached `pairmesh start` worker, fall back to LaunchServices
  // `open -n` without `-W` — `-W` waits for app exit and times out when
  // `-open` keeps the notifier alive until the banner is clicked.
  try {
    await execFileAsync(binary, args);
    return {
      delivered: true,
      method,
      clickOpensUrl: Boolean(payload.openUrl)
    };
  } catch (error) {
    if (isNotifierPermissionDenied(error)) {
      return {
        delivered: false,
        method: "none",
        clickOpensUrl: false,
        permissionDenied: true
      };
    }
    const appBundle = resolveMacAppBundlePath(binary);
    if (!appBundle) {
      // Non-zero exits include notification permission denied (3.x exit 3).
      return { delivered: false, method: "none", clickOpensUrl: false };
    }
    try {
      await execFileAsync("open", ["-n", appBundle, "--args", ...args], {
        timeout: 8_000
      });
      return {
        delivered: true,
        method,
        clickOpensUrl: Boolean(payload.openUrl)
      };
    } catch (openError) {
      if (isNotifierPermissionDenied(openError)) {
        return {
          delivered: false,
          method: "none",
          clickOpensUrl: false,
          permissionDenied: true
        };
      }
      return { delivered: false, method: "none", clickOpensUrl: false };
    }
  }
}

function isNotifierPermissionDenied(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const code = (error as { code?: number | string; status?: number }).code;
  const status = (error as { status?: number }).status;
  return code === 3 || code === "3" || status === 3;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function tryOsascript(
  payload: OwnerNotificationPayload
): Promise<NotificationDeliveryResult> {
  // Pass title/body as argv — never interpolate into AppleScript source.
  try {
    await execFileAsync("osascript", [
      "-e",
      "on run argv",
      "-e",
      'display notification (item 2 of argv) with title (item 1 of argv)',
      "-e",
      "end run",
      payload.title,
      payload.body
    ]);
    // osascript cannot attach a click URL; do not claim clickOpensUrl.
    return { delivered: true, method: "osascript", clickOpensUrl: false };
  } catch {
    return { delivered: false, method: "none", clickOpensUrl: false };
  }
}

async function tryNotifySend(
  payload: OwnerNotificationPayload
): Promise<NotificationDeliveryResult> {
  try {
    await execFileAsync("notify-send", [payload.title, payload.body]);
    return {
      delivered: true,
      method: "notify-send",
      clickOpensUrl: false
    };
  } catch {
    return { delivered: false, method: "none", clickOpensUrl: false };
  }
}
