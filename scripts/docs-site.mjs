/** Turn the Markdown guides into the pages of the docs website. docs/*.md is the only source. */
import { readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { Marked } from "marked";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Every page, in reading order: [file, name in the menu]. */
export const MENU = [
  ["Start", [["docs/index.md", "Introduction"], ["docs/quickstart.md", "Quickstart"], ["docs/dashboard.md", "Dashboard"]]],
  ["Concepts", [["docs/how-it-works.md", "How it works"], ["docs/limits.md", "Limits"], ["docs/recovery.md", "Freeze and recover"]]],
  ["Build", [
    ["docs/agents.md", "Connect an agent"], ["docs/x402.md", "Pay x402 sellers"], ["docs/sellers.md", "Charge for an API"],
    ["docs/local-mode.md", "Test without a network"], ["examples", "Agent examples"],
  ]],
  ["Reference", [["docs/sdk.md", "SDK"], ["docs/errors.md", "Errors"], ["docs/cli.md", "CLI"], ["docs/configuration.md", "Configuration"]]],
  ["More", [["SECURITY.md", "Security"], ["ARCHITECTURE.md", "Architecture"], ["docs/pool-and-passport.md", "Private pool and passport"]]],
];
const EXAMPLES = [
  ["claude-agent-sdk", "Claude Agent SDK"], ["openai-agents", "OpenAI Agents SDK"], ["langchain", "LangChain"], ["ai-sdk", "Vercel AI SDK"],
];

const pages = MENU.flatMap(([, items]) => items);
const address = (file) => `${posix.basename(file, ".md").toLowerCase()}.html`;
const escape = (text) => text.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
/** The same ids GitHub makes, so a link works in both places. */
const slug = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");

const RULES = {
  js: /((?<!:)\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\\n]|\\.)*"|`[^`]*`)|\b(import|from|const|let|await|async|function|return|new|export|try|catch|if|else|throw)\b/g,
  json: /(?!)()|("(?:[^"\\\n]|\\.)*")|\b(true|false|null)\b/g,
  bash: /((?<=^|\s)#[^\n]*)|("[^"\n]*")|(?<=^|\n)(npx|npm|node|cargo|mkdir)\b/g,
  rust: /(\/\/[^\n]*)|(Error::\w+)|\b(if|return|let|Err|fn)\b/g,
};
function paint(code, language) {
  const rule = RULES[language];
  if (!rule) return escape(code);
  let out = "";
  let last = 0;
  for (const match of code.matchAll(rule)) {
    out += `${escape(code.slice(last, match.index))}<span class="${match[1] ? "c" : match[2] ? "s" : "w"}">${escape(match[0])}</span>`;
    last = match.index + match[0].length;
  }
  return out + escape(code.slice(last));
}

function source(file) {
  if (file !== "examples") return readFileSync(join(root, file), "utf8");
  return `# Agent examples

Each one is a complete agent. They start with a pretend wallet, so you need only a model API key. [Connect an agent](docs/agents.md) explains how to use your real testnet wallet.

${EXAMPLES.map(([name, title]) => `## ${title}\n\n\`\`\`js\n${readFileSync(join(root, "examples/frameworks", `${name}.mjs`), "utf8")}\`\`\``).join("\n\n")}
`;
}

function render(file) {
  const toc = [];
  const sections = [];
  const seen = new Map();
  const link = (href) => {
    if (/^(https?:|#)/.test(href)) return href;
    const [path, anchor] = href.split("#");
    const target = posix.join(posix.dirname(file), path);
    const example = EXAMPLES.find(([name]) => target === `examples/frameworks/${name}.mjs`);
    if (example) return `examples.html#${slug(example[1])}`;
    if (!pages.some(([page]) => page === target)) throw new Error(`${file} links to ${href}, which is not on the docs site`);
    return address(target) + (anchor ? `#${anchor}` : "");
  };
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth, text }) {
        const plain = text.replace(/[`*]/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
        const base = slug(plain);
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        const id = count ? `${base}-${count}` : base;
        sections.push({ id: depth === 1 ? "" : id, title: plain, text: "" });
        if (depth === 2 || depth === 3) toc.push({ id, depth, plain });
        const inner = this.parser.parseInline(tokens);
        return depth === 1 ? `<h1>${inner}</h1>\n` : `<h${depth} id="${id}"><a href="#${id}">${inner}</a></h${depth}>\n`;
      },
      link({ href, tokens }) {
        const to = link(href);
        return `<a href="${escape(to)}"${/^https?:/.test(to) ? ' rel="noreferrer"' : ""}>${this.parser.parseInline(tokens)}</a>`;
      },
      code({ text, lang }) {
        const name = { js: "JavaScript", json: "JSON", bash: "Terminal", rust: "Rust" }[lang] ?? "Text";
        return `<div class="code"><div class="bar"><span>${name}</span><button type="button" class="quiet" data-copy>copy</button></div><pre tabindex="0"><code>${paint(text, lang)}</code></pre></div>\n`;
      },
      table({ header, rows }) {
        const cell = (tag, label) => (item, i) =>
          `<${tag}${label ? ` data-l="${escape(header[i].text.replace(/`/g, ""))}"` : ""}>${this.parser.parseInline(item.tokens)}</${tag}>`;
        const head = header.some((item) => item.text) ? `<thead><tr>${header.map(cell("th")).join("")}</tr></thead>` : "";
        return `<div class="table"><table>${head}<tbody>${rows.map((row) => `<tr>${row.map(cell("td", true)).join("")}</tr>`).join("")}</tbody></table></div>\n`;
      },
    },
  });
  const text = source(file);
  const body = marked.parse(text);
  // Words under each heading, for search.
  let at = -1;
  for (const token of marked.lexer(text)) {
    if (token.type === "heading") at++;
    else if (at >= 0) sections[at].text += ` ${(token.raw ?? "").replace(/^\s*```\w*$/gm, "").replace(/[`*|>#[\]]|\([^)\s]*\)|-{3,}/g, " ")}`;
  }
  return { body, toc, sections: sections.map((item) => ({ ...item, text: item.text.replace(/\s+/g, " ").trim() })) };
}

function layout(file, label, { body, toc }) {
  const index = pages.findIndex(([page]) => page === file);
  const near = (step, word) => {
    const page = pages[index + step];
    return page ? `<a class="${word.toLowerCase()}" href="${address(page[0])}"><span>${word}</span>${escape(page[1])}</a>` : "<span></span>";
  };
  const menu = MENU.map(([title, items]) => `<h2>${title}</h2><ul>${items
    .map(([page, name]) => `<li><a href="${address(page)}"${page === file ? ' aria-current="page"' : ""}>${escape(name)}</a></li>`)
    .join("")}</ul>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(label)}, Kleidi docs</title>
<link rel="icon" href="../icon.svg">
<link rel="stylesheet" href="../site.css">
<link rel="stylesheet" href="../docs.css">
</head>
<body class="docs">
<a class="skip" href="#content">Skip to the text</a>
<header class="top"><div class="wrap">
  <a class="logo" href="../index.html"><img src="../icon.svg" alt="" width="26" height="26">kleidi</a>
  <span class="tag">docs</span>
  <div class="find"><input id="search" type="search" placeholder="Search" aria-label="Search the docs" autocomplete="off"><div id="found" hidden></div></div>
  <button type="button" class="quiet" id="open-menu" aria-expanded="false" aria-controls="menu">menu</button>
</div></header>
<div class="wrap cols">
  <nav id="menu" aria-label="Docs">${menu}</nav>
  <main id="content"><article>${body}</article><div class="near">${near(-1, "Previous")}${near(1, "Next")}</div></main>
  <aside aria-label="On this page">${toc.length > 1 ? `<h2>On this page</h2><ul>${toc
    .map(({ id, depth, plain }) => `<li class="d${depth}"><a href="#${id}">${escape(plain)}</a></li>`)
    .join("")}</ul>` : ""}</aside>
</div>
<div id="toast" role="status"></div>
<script type="module" src="../docs.js"></script>
</body>
</html>
`;
}

/** Every file of the docs site, by its address under docs/. Throws if a link leads nowhere. */
export function buildDocs() {
  const made = pages.map(([file, label]) => ({ file, label, ...render(file) }));
  const ids = new Map(made.map((page) => [address(page.file), new Set([...page.body.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]))]));
  for (const page of made) {
    for (const [, to, anchor] of page.body.matchAll(/href="([^"#:]*)#([^"]+)"/g)) {
      if (!ids.get(to || address(page.file))?.has(anchor)) throw new Error(`${page.file} links to missing #${anchor}`);
    }
  }
  const files = new Map(made.map((page) => [address(page.file), layout(page.file, page.label, page)]));
  files.set("search.json", JSON.stringify(made.flatMap((page) =>
    page.sections.map(({ id, title, text }) => ({ page: page.label, to: address(page.file) + (id ? `#${id}` : ""), title, text })))));
  return files;
}
