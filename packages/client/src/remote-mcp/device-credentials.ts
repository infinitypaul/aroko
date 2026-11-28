import { access, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { readBrandedEnv } from "@pairmesh/shared";

export interface StoredDeviceCredential {
  gatewayUrl: string;
  deviceId: string;
  /** Raw device secret — stored only under product home, never in repo config. */
  deviceToken: string;
  subject: string;
  label: string;
  enrolledAt: string;
}

function credentialsPath(): string {
  const home =
    readBrandedEnv({ aroko: "AROKO_HOME", pairmesh: "PAIRMESH_HOME" }) ||
    join(homedir(), ".pairmesh");
  return join(home, "remote-mcp", "credentials.json");
}

export function remoteMcpCredentialsPath(): string {
  return credentialsPath();
}

export async function loadDeviceCredentials(): Promise<StoredDeviceCredential | undefined> {
  const path = credentialsPath();
  try {
    await access(path);
  } catch {
    return undefined;
  }
  const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<StoredDeviceCredential>;
  if (!parsed.gatewayUrl || !parsed.deviceId || !parsed.deviceToken || !parsed.subject) {
    return undefined;
  }
  return {
    gatewayUrl: parsed.gatewayUrl,
    deviceId: parsed.deviceId,
    deviceToken: parsed.deviceToken,
    subject: parsed.subject,
    label: parsed.label ?? "local-device",
    enrolledAt: parsed.enrolledAt ?? new Date(0).toISOString()
  };
}

export async function saveDeviceCredentials(credential: StoredDeviceCredential): Promise<string> {
  const path = credentialsPath();
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(credential, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  });
  await rename(temp, path);
  return path;
}

export async function clearDeviceCredentials(): Promise<boolean> {
  const path = credentialsPath();
  try {
    await access(path);
  } catch {
    return false;
  }
  await unlink(path);
  return true;
}
