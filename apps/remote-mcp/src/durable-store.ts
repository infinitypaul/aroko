import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { RemoteMcpStore, sha256, type PortalUser } from "./store.js";
import type {
  RemoteMcpAccessToken,
  RemoteMcpDevice,
  RemoteMcpGrant,
  RemoteMcpRefreshToken
} from "./types.js";

export type { PortalUser };

interface PersistedShape {
  version: 2;
  devices: RemoteMcpDevice[];
  grants: RemoteMcpGrant[];
  accessTokens: RemoteMcpAccessToken[];
  refreshTokens: RemoteMcpRefreshToken[];
  usedAuthCodes: string[];
  clients: Array<{ clientId: string; redirectUris: string[]; tokenEndpointAuthMethod: string }>;
  users: PortalUser[];
}

export class DurableRemoteMcpStore extends RemoteMcpStore {
  private readonly filePath: string;
  private saveTimer?: NodeJS.Timeout;

  constructor(dataDir: string) {
    super();
    this.filePath = join(dataDir, "remote-mcp-state.json");
  }

  static async open(dataDir: string): Promise<DurableRemoteMcpStore> {
    await mkdir(dataDir, { recursive: true });
    const store = new DurableRemoteMcpStore(dataDir);
    await store.load();
    return store;
  }

  override touch(): void {
    this.scheduleSave();
  }

  scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      void this.save();
    }, 50);
  }

  private async load(): Promise<void> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as PersistedShape;
      for (const device of parsed.devices ?? []) this.devices.set(device.deviceId, device);
      for (const grant of parsed.grants ?? []) this.grants.set(grant.grantId, grant);
      for (const token of parsed.accessTokens ?? []) this.accessTokens.set(token.tokenId, token);
      for (const token of parsed.refreshTokens ?? []) this.refreshTokens.set(token.tokenId, token);
      for (const code of parsed.usedAuthCodes ?? []) this.usedAuthCodes.add(code);
      for (const client of parsed.clients ?? []) {
        this.clients.set(client.clientId, {
          redirectUris: client.redirectUris,
          tokenEndpointAuthMethod: client.tokenEndpointAuthMethod
        });
      }
      for (const user of parsed.users ?? []) {
        this.users.set(user.subject, {
          ...user,
          login: user.login ?? user.githubLogin ?? user.email
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }

  async save(): Promise<void> {
    const payload: PersistedShape = {
      version: 2,
      devices: [...this.devices.values()],
      grants: [...this.grants.values()],
      accessTokens: [...this.accessTokens.values()],
      refreshTokens: [...this.refreshTokens.values()],
      usedAuthCodes: [...this.usedAuthCodes],
      clients: [...this.clients.entries()].map(([clientId, value]) => ({
        clientId,
        redirectUris: value.redirectUris,
        tokenEndpointAuthMethod: value.tokenEndpointAuthMethod
      })),
      users: [...this.users.values()]
    };
    await mkdir(dirname(this.filePath), { recursive: true });
    const temp = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600
    });
    await rename(temp, this.filePath);
  }
}

export function isDevAuthAllowed(): boolean {
  if (process.env.AROKO_REMOTE_MCP_ENV === "production") return false;
  if (process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH === "0") return false;
  if (
    process.env.NODE_ENV === "production" &&
    process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH !== "1"
  ) {
    return false;
  }
  return true;
}

export function hashDeviceSecret(raw: string): string {
  return sha256(raw);
}
