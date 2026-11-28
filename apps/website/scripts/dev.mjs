import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
await new Promise((resolve, reject) => {
  const child = spawn("node", [join(root, "scripts/build.mjs")], { stdio: "inherit" });
  child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`build ${code}`))));
});

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json"
};

const server = createServer(async (req, res) => {
  try {
    let path = (req.url ?? "/").split("?")[0];
    if (path === "/") path = "/index.html";
    const file = join(root, "dist", path.replace(/^\//, ""));
    const body = await readFile(file);
    res.writeHead(200, { "content-type": mime[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
});

server.listen(4173, "127.0.0.1", () => {
  console.log("Aroko website http://127.0.0.1:4173");
});
