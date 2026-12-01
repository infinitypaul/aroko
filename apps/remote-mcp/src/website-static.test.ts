import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tryServeWebsite } from "./website-static.js";

function mockRes() {
  const state: { status?: number; headers?: Record<string, string>; body?: Buffer } = {};
  return {
    state,
    writeHead(status: number, headers: Record<string, string>) {
      state.status = status;
      state.headers = headers;
    },
    end(body: Buffer) {
      state.body = body;
    }
  };
}

describe("website-static", () => {
  it("serves index and rejects path escape", async () => {
    const root = await mkdtemp(join(tmpdir(), "aroko-web-"));
    await writeFile(join(root, "index.html"), "<html>Aroko</html>");
    await mkdir(join(root, "assets"));
    await writeFile(join(root, "assets", "site.css"), "body{}");

    const ok = mockRes();
    expect(await tryServeWebsite(ok as never, "/", root)).toBe(true);
    expect(ok.state.status).toBe(200);
    expect(ok.state.body?.toString("utf8")).toContain("Aroko");

    const css = mockRes();
    expect(await tryServeWebsite(css as never, "/assets/site.css", root)).toBe(true);
    expect(css.state.headers?.["content-type"]).toContain("text/css");

    const escape = mockRes();
    expect(await tryServeWebsite(escape as never, "/../etc/passwd", root)).toBe(false);
  });
});
