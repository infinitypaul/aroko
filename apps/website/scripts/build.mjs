import { cp, mkdir, rm, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const tokensSrc = join(root, "../../packages/ui/tokens.css");

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await cp(join(root, "public"), dist, { recursive: true });
const tokens = await readFile(tokensSrc, "utf8");
await writeFile(join(dist, "tokens.css"), tokens);
console.log("website built → apps/website/dist");
