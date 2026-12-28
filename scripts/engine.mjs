/** Bundle the wallet for the browser. The website is otherwise plain files. */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const engine = (name) => join(root, "site/engine", name);

export async function buildEngine() {
  const { outputFiles } = await build({
    entryPoints: [engine("index.js")],
    absWorkingDir: root,
    bundle: true,
    write: false,
    minify: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    legalComments: "eof",
    // The signer logs each request, which is only useful in a terminal.
    drop: ["console"],
    loader: { ".wasm": "binary" },
    inject: [engine("host.js")],
    alias: {
      "@kleidi/passport": engine("no-passport.js"),
      ...Object.fromEntries(["sdk", "signer", "shared", "encoding"].map((name) => [`@kleidi/${name}`, join(root, `packages/${name}/src/index.ts`)])),
      "node:fs": engine("fs.js"),
      ...Object.fromEntries(["crypto", "path", "url", "http"].map((name) => [`node:${name}`, engine("node.js")])),
    },
  });
  return outputFiles[0].text;
}
