import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DurableRemoteMcpStore, isDevAuthAllowed } from "./durable-store.js";
import { sha256 } from "./store.js";

const dirs: string[] = [];

afterEach(async () => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
  delete process.env.AROKO_REMOTE_MCP_ENV;
  delete process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH;
});

describe("durable remote mcp store", () => {
  it("persists devices and users across reopen", async () => {
    const dir = await mkdtemp(join(tmpdir(), "aroko-rmcp-data-"));
    dirs.push(dir);
    const store = await DurableRemoteMcpStore.open(dir);
    store.devices.set("dev_1", {
      deviceId: "dev_1",
      subject: "user_1",
      label: "laptop",
      deviceSecretHash: sha256("secret"),
      createdAt: new Date().toISOString()
    });
    store.upsertGithubUser({ githubId: "42", login: "octocat" });
    await store.save();

    const reopened = await DurableRemoteMcpStore.open(dir);
    expect(reopened.devices.get("dev_1")?.label).toBe("laptop");
    expect(reopened.users.get("gh_42")?.login).toBe("octocat");
  });

  it("disables dev auth in production env", () => {
    process.env.AROKO_REMOTE_MCP_ENV = "production";
    expect(isDevAuthAllowed()).toBe(false);
    process.env.AROKO_REMOTE_MCP_ALLOW_DEV_AUTH = "1";
    expect(isDevAuthAllowed()).toBe(false);
  });
});
