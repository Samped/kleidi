#!/usr/bin/env node
/** Run the offline code in docs/local-mode.md, and check every relative link in the docs. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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
console.log("docs tests passed");
