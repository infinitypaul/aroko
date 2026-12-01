import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
await new Promise((resolve, reject) => {
  const child = spawn("node", [join(root, "scripts/build.mjs")], { stdio: "inherit" });
  child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`build ${code}`))));
});

const html = await readFile(join(root, "dist/index.html"), "utf8");
const css = await readFile(join(root, "dist/site.css"), "utf8");
const demo = await readFile(join(root, "dist/demo.js"), "utf8");

const required = [
  "Your AI agent shouldn’t work alone",
  "@arokodev/cli",
  "Remote MCP",
  "Control Center",
  "collaboration-demo",
  "alpha",
  "Create account",
  "Open source",
  "https://mcp.aroko.dev/auth/?next=/portal/"
];

for (const needle of required) {
  if (!html.includes(needle) && !demo.includes(needle)) {
    throw new Error(`missing content: ${needle}`);
  }
}

if (!css.includes("--aroko-accent") && !(await readFile(join(root, "dist/tokens.css"), "utf8")).includes("--aroko-accent")) {
  throw new Error("tokens missing");
}

if (!demo.includes("approve") || !demo.includes("Frontend")) {
  throw new Error("demo missing collaboration beats");
}

console.log("website check PASS");
