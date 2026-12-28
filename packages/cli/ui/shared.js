// Small helpers for the dashboard on this computer and the website.

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith("on")) el.addEventListener(name.slice(2), value);
    else if (name === "value") el.value = value;
    else el.setAttribute(name, value === true ? "" : value);
  }
  el.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return el;
}

/** An amount in the smallest unit, as people read it. Tokens without a symbol stay as they are. */
export function formatAmount(raw, symbol) {
  const value = BigInt(raw);
  if (!symbol) return value.toString();
  const whole = (value / 10_000_000n).toString().replace(/\B(?=(\d{3})+$)/g, ",");
  const part = (value % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return part ? `${whole}.${part.padEnd(2, "0")}` : whole;
}

/** What someone typed, in the smallest unit, or null if it is not an amount. */
export function parseAmount(text, symbol) {
  const match = (symbol ? /^(\d+)(?:\.(\d{1,7}))?$/ : /^(\d+)$/).exec(text.trim());
  if (!match) return null;
  if (!symbol) return BigInt(match[1]);
  return BigInt(match[1]) * 10_000_000n + BigInt((match[2] ?? "").padEnd(7, "0"));
}

export const short = (text) => (/^[GC][A-Z2-7]{55}$/.test(text) ? `${text.slice(0, 5)}…${text.slice(-5)}` : text);

export function ago(time) {
  if (!time) return "Earlier";
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  return new Date(time).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

let toastTimer;
export function toast(text) {
  const el = document.getElementById("toast");
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 1800);
}

export async function copy(text, name) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${name} copied`);
  } catch {
    toast("Could not copy. Select the text instead");
  }
}

export const newId = () => `web-${Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;

export function field(label, hint, props) {
  const input = h("input", { type: "text", autocomplete: "off", spellcheck: "false", autocapitalize: "off", autocorrect: "off", ...props });
  return { input, el: h("label", { for: props.id }, label, input, hint && h("span", {}, hint)) };
}

/** Bring an answer into view. On a phone it is often below the button that asked for it. */
export function reveal(el) {
  requestAnimationFrame(() => {
    const { top, bottom, height } = el.getBoundingClientRect();
    // The menu covers the bottom of the screen on a phone.
    if (!height || (top >= 0 && bottom <= innerHeight - 72)) return;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ block: height > innerHeight * 0.6 ? "start" : "center", behavior: calm ? "auto" : "smooth" });
  });
}

/** Show that a button is working, and stop it from being pressed twice. */
export async function busy(button, label, task, onError) {
  const before = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try {
    await task();
  } catch (err) {
    const known = err?.message ? err : { code: "UNKNOWN", message: String(err) };
    if (onError) onError(known);
    else toast(known.message);
  } finally {
    button.disabled = false;
    if (button.textContent === label) button.textContent = before;
  }
}

/** Colour the comments, texts and keywords of some code. */
function paint(source) {
  const out = [];
  let last = 0;
  const rule = /(\/\/[^\n]*|(?<=^|\n)#[^\n]*)|("(?:[^"\\\n]|\\.)*")|\b(import|from|const|await|new|export|return)\b/g;
  for (const match of source.matchAll(rule)) {
    out.push(source.slice(last, match.index));
    out.push(h("span", { class: match[1] ? "c" : match[2] ? "s" : "w" }, match[0]));
    last = match.index + match[0].length;
  }
  out.push(source.slice(last));
  return out;
}

/** Code with a button to copy it. `set` shows something else. `wrap` is for sentences. */
export function codeBox(name, source, wrap) {
  let current = source;
  const title = h("span", {}, name);
  const pre = h("pre", { tabindex: "0" }, paint(source));
  const el = h("div", { class: wrap ? "code full" : "code" }, h("header", {}, title, h("button", { type: "button", class: "quiet", onclick: () => copy(current, title.textContent) }, "Copy")), pre);
  el.set = (next, newName, wrapped) => {
    current = next;
    if (newName) title.textContent = newName;
    if (wrapped !== undefined) el.classList.toggle("full", wrapped);
    pre.replaceChildren(...paint(next));
  };
  return el;
}
