import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { RemoteMcpStore, sha256 } from "./store.js";
import type {
  RemoteMcpAccessToken,
  RemoteMcpDevice,
  RemoteMcpGrant,
  RemoteMcpRefreshToken
} from "./types.js";

interface PersistedShape {
  version: 1;
  devices: RemoteMcpDevice[];
  grants: RemoteMcpGrant[];
  accessTokens: RemoteMcpAccessToken[];
  refreshTokens: RemoteMcpRefreshToken[];
  usedAuthCodes: string[];
  clients: Array<{ clientId: string; redirectUris: string[]; tokenEndpointAuthMethod: string }>;
  users: Array<{ subject: string; githubId?: string; login?: string; createdAt: string }>;
}

export class DurableRemoteMcpStore extends RemoteMcpStore {
  readonly users = new Map<
    string,
    { subject: string; githubId?: string; login?: string; createdAt: string }
  >();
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

  upsertGithubUser(input: { githubId: string; login: string }): string {
    for (const user of this.users.values()) {
      if (user.githubId === input.githubId) {
        user.login = input.login;
        this.scheduleSave();
        return user.subject;
      }
    }
    const subject = `gh_${input.githubId}`;
    this.users.set(subject, {
      subject,
      githubId: input.githubId,
      login: input.login,
      createdAt: new Date().toISOString()
    });
    this.scheduleSave();
    return subject;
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
      for (const user of parsed.users ?? []) this.users.set(user.subject, user);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }

  async save(): Promise<void> {
    const payload: PersistedShape = {
      version: 1,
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
    await writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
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
