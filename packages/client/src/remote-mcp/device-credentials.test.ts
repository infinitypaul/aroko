import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearDeviceCredentials,
  loadDeviceCredentials,
  remoteMcpCredentialsPath,
  saveDeviceCredentials
} from "./device-credentials.js";

describe("remote mcp device credentials", () => {
  const previousHome = process.env.AROKO_HOME;
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "aroko-remote-creds-"));
    process.env.AROKO_HOME = home;
  });

  afterEach(() => {
    if (previousHome === undefined) delete process.env.AROKO_HOME;
    else process.env.AROKO_HOME = previousHome;
  });

  it("saves under product home and loads back", async () => {
    const path = await saveDeviceCredentials({
      gatewayUrl: "http://127.0.0.1:9",
      deviceId: "dev_1",
      deviceToken: "secret-token",
      subject: "user_a",
      label: "lab",
      enrolledAt: "2026-01-01T00:00:00.000Z"
    });
    expect(path).toBe(join(home, "remote-mcp", "credentials.json"));
    expect(remoteMcpCredentialsPath()).toBe(path);
    const loaded = await loadDeviceCredentials();
    expect(loaded?.deviceId).toBe("dev_1");
    expect(loaded?.deviceToken).toBe("secret-token");
    const raw = await readFile(path, "utf8");
    expect(raw).toContain("secret-token");
  });

  it("clears credentials by deleting the file", async () => {
    await saveDeviceCredentials({
      gatewayUrl: "http://127.0.0.1:9",
      deviceId: "dev_1",
      deviceToken: "secret-token",
      subject: "user_a",
      label: "lab",
      enrolledAt: "2026-01-01T00:00:00.000Z"
    });
    expect(await clearDeviceCredentials()).toBe(true);
    expect(await loadDeviceCredentials()).toBeUndefined();
    expect(await clearDeviceCredentials()).toBe(false);
  });
});
