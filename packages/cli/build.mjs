import { existsSync } from "node:fs";
import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { describeVersion, gitIn } from "../../scripts/release.mjs";

const { name, license, engines } = JSON.parse(await readFile("package.json", "utf8"));
const version = process.env.FRED_VERSION || (existsSync("../../.git") ? describeVersion(gitIn(process.cwd())) : "0.0.0-local");
await build({ entryPoints: ["src/main.ts"], outfile: "dist/fred.cjs", bundle: true, platform: "node", target: "node22", format: "cjs" });
await writeFile("dist/package.json", JSON.stringify({ name, version, license, engines, files: ["fred.cjs"], bin: { fred: "fred.cjs" } }));
