#!/usr/bin/env node
/**
 * Install the packages the way a new user would, from a pretend npm registry on this computer.
 * Everything happens in a temporary folder with its own npm cache. Run `npm run build` first.
 */
import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const temp = mkdtempSync(join(tmpdir(), "kleidi-packages-"));
const packages = new Map();

const server = createServer((req, res) => {
  const path = decodeURIComponent(req.url.slice(1));
  const file = [...packages.values()].find((item) => path === `-/${item.filename}`);
  if (file) return res.end(file.data);
  const item = packages.get(path);
  if (!item) return res.writeHead(302, { location: `https://registry.npmjs.org${req.url}` }).end();
  const dist = {
    tarball: `http://127.0.0.1:${server.address().port}/-/${item.filename}`,
    integrity: `sha512-${createHash("sha512").update(item.data).digest("base64")}`,
  };
  const { version } = item.manifest;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ name: path, "dist-tags": { latest: version }, versions: { [version]: { ...item.manifest, dist } } }));
});

/** Every package a file imports must be one that npm will install with it. */
function checkImports({ name, manifest }, dir) {
  const allowed = new Set([manifest.name, ...Object.keys(manifest.dependencies ?? {}), ...builtinModules]);
  for (const file of readdirSync(join(dir, "dist"), { recursive: true })) {
    if (!/\.(m?js|d\.m?ts)$/.test(file)) continue;
    const text = readFileSync(join(dir, "dist", file), "utf8");
    for (const [, spec] of text.matchAll(/^(?:import|export|\})[^\n]*?(?:from |import )"([^".][^"]*)"/gm)) {
      const wanted = spec.replace(/^node:/, "").split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
      assert(allowed.has(wanted), `${name}/dist/${file} imports ${spec}, which is not a dependency`);
    }
  }
}

try {
  for (const name of readdirSync(join(root, "packages"))) {
    const dir = join(root, "packages", name);
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const { stdout } = await run("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", temp], { cwd: dir });
    const [{ files }] = JSON.parse(stdout);
    const filename = readdirSync(temp).find((file) => file.endsWith(`${manifest.name.replace("@", "").replace("/", "-")}-${manifest.version}.tgz`));
    const paths = files.map((file) => file.path);
    assert(paths.includes("LICENSE") && paths.includes("dist/index.js"), `${manifest.name} is missing files`);
    assert(!paths.some((path) => /secret|seed|\.env|test/.test(path)), `${manifest.name} contains files it should not`);
    checkImports({ name, manifest }, dir);
    const readme = readFileSync(join(dir, "README.md"), "utf8");
    assert(readme.length > 500, `${manifest.name} needs a README, because npm shows it as the package page`);
    // Relative links and pictures do not work on npm.
    for (const [, to] of readme.matchAll(/(?:\]\(|src="|href=")([^)"]+)/g)) assert(/^https:/.test(to), `${manifest.name} README links to ${to}`);
    packages.set(manifest.name, { manifest, filename, data: readFileSync(join(temp, filename)) });
  }

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const env = {
    PATH: process.env.PATH,
    HOME: temp,
    npm_config_registry: `http://127.0.0.1:${server.address().port}/`,
    npm_config_cache: join(temp, "cache"),
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
    NODE_OPTIONS: "--network-family-autoselection-attempt-timeout=5000",
  };
  const app = join(temp, "app");
  mkdirSync(app);
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "app", private: true, type: "module" }));
  const inApp = (command, args, extra) => run(command, args, { cwd: app, env: { ...env, ...extra } });
  await inApp("npm", ["install", "kleidi", "@kleidi/sdk", "@kleidi/seller", "@kleidi/mcp"]);

  const lock = JSON.parse(readFileSync(join(app, "package-lock.json"), "utf8"));
  const installed = Object.entries(lock.packages).filter(([path]) => path);
  const copyleft = installed.filter(([, item]) => /GPL/i.test(item.license ?? "")).map(([path]) => path);
  assert.deepEqual(copyleft, [], "a normal install must not contain GPL packages");
  assert(!installed.some(([path]) => path.endsWith("@kleidi/passport")), "the passport must stay optional");
  console.log(`installed ${installed.length} packages, none under the GPL`);

  // The guide's own examples, with the installed packages.
  const blocks = [...readFileSync(join(root, "docs/local-mode.md"), "utf8").matchAll(/```js\n([\s\S]*?)```/g)];
  writeFileSync(join(app, "sale.js"), blocks[1][1].replaceAll("3000", String(20_000 + (process.pid % 20_000))));
  assert.match((await inApp("node", ["sale.js"])).stdout, /200 paid content/);

  writeFileSync(join(app, "prove.js"), `
import { Keypair } from "@stellar/stellar-sdk";
import { Kleidi } from "@kleidi/sdk";
const wallet = await Kleidi.create({ vaultAddress: "", token: "", signerUrl: "", signerToken: "", passportAgentId: "a", feePayerSecret: Keypair.random().secret() });
await wallet.prove("p", { provider: "x", requestId: "r" }).catch((err) => console.log(err.message));
process.exit(0);
`);
  assert.match((await inApp("node", ["prove.js"])).stdout, /npm install @kleidi\/passport/);

  const help = await inApp("npx", ["--no", "kleidi", "help"]);
  assert.match(help.stdout, /kleidi init/);
  const notSetUp = await inApp("npx", ["--no", "kleidi", "status"]).catch((err) => err);
  assert.match(notSetUp.stderr, /NOT_SET_UP/);

  // Agent tools, over the real protocol.
  const mcp = execFile("npx", ["--no", "kleidi-mcp"], { cwd: app, env: { ...env, KLEIDI_LOCAL: "shop" } });
  let heard = "";
  const tools = new Promise((resolve, reject) => {
    setTimeout(() => reject(new Error(`the MCP server did not answer: ${heard}`)), 20_000).unref();
    mcp.stdout.on("data", (chunk) => (heard += chunk).includes("wallet_pay") && resolve());
  });
  const send = (message) => mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  send({ method: "notifications/initialized" });
  send({ id: 2, method: "tools/list" });
  await tools;
  mcp.stdin.end();
  mcp.kill();
  console.log("SDK, seller, command line and agent tools work when installed");

  // `npx kleidi` in an empty folder, with nothing installed.
  const empty = join(temp, "empty");
  mkdirSync(empty);
  assert.match((await run("npx", ["--yes", "kleidi", "help"], { cwd: empty, env })).stdout, /kleidi init/);
  console.log("npx kleidi works in an empty folder");
  console.log("package tests passed");
} finally {
  server.close();
  rmSync(temp, { recursive: true, force: true });
}
