#!/usr/bin/env node
/** Run the offline code in docs/local-mode.md, and check every relative link in the docs. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDocs, MENU } from "./docs-site.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pages = [
  ...readdirSync(root).filter((name) => name.endsWith(".md")),
  ...readdirSync(join(root, "docs")).map((name) => join("docs", name)),
];
for (const page of pages) {
  const text = readFileSync(join(root, page), "utf8");
  for (const [, link] of text.matchAll(/\]\((?!https?:|#)([^)#]+)[^)]*\)/g)) {
    assert(existsSync(join(root, dirname(page), link)), `${page} links to missing ${link}`);
  }
}

const blocks = [...readFileSync(join(root, "docs/local-mode.md"), "utf8").matchAll(/```js\n([\s\S]*?)```/g)];
assert.equal(blocks.length, 2);
const outputs = blocks.map(([, code], i) => {
  // Inside scripts/, so the @kleidi packages resolve to this repository.
  const file = join(root, "scripts", `.docs-${process.pid}-${i}.mjs`);
  writeFileSync(file, code);
  try {
    return spawnSync(process.execPath, ["--import", "tsx", file], { cwd: root, encoding: "utf8", timeout: 30_000 });
  } finally {
    rmSync(file);
  }
});
assert.match(outputs[0].stderr, /RECIPIENT_NOT_ALLOWED/);
assert.equal(outputs[1].status, 0, outputs[1].stderr);
assert.match(outputs[1].stdout, /200 paid content/);
// The reference pages must not fall behind the code.
const read = (path) => readFileSync(join(root, path), "utf8");
const listed = (text, name) => assert(text.includes(name), `the docs do not mention ${name}`);
const codes = read("packages/sdk/src/errors.ts").split("KleidiErrorCode =")[1].split(";")[0].match(/[A-Z_]{4,}/g);
for (const code of [...codes, "RPC_UNAVAILABLE"]) listed(read("docs/errors.md"), `| \`${code}\` |`);
const contractErrors = read("contracts/vault/src/lib.rs").split("pub enum Error {")[1].split("}")[0];
for (const [, name, number] of contractErrors.matchAll(/(\w+) = (\d+)/g)) listed(read("docs/errors.md"), `| ${number} | \`${name}\` |`);
for (const [, command] of read("packages/cli/src/index.ts").matchAll(/case "([a-z-]+)":/g)) {
  assert(new RegExp(`\`${command}[ \`]`).test(read("docs/cli.md")), `docs/cli.md does not list ${command}`);
}

// Every guide is on the website, and building it checks every link and heading.
const menu = MENU.flatMap(([, items]) => items.map(([file]) => file));
for (const page of readdirSync(join(root, "docs"))) assert(menu.includes(`docs/${page}`), `docs/${page} is not in the menu`);
assert(buildDocs().size > menu.length);
console.log("docs tests passed");
