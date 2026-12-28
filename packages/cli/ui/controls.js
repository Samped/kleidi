// The owner's controls: limits, approved addresses, freeze, lanes and recovery.
// The dashboard and the website both show this. They differ only in how `change` gets it done.

import { busy, field, formatAmount, h, parseAmount, reveal } from "./shared.js";

const ADDRESS = /^[GC][A-Z2-7]{55}$/;

/**
 * state(): { symbol, recipients, pool, maxPayment, dailyLimit, frozen, lanes, recovering } or null while loading
 * can(): { owner, guardians } - which keys are on the computer that signs
 * change(action, body, say): does it, and resolves with a message. `say` shows progress.
 */
export function controlsView({ state, can, change, note }) {
  const first = state();
  const symbol = first.symbol;
  const units = symbol ?? "units";
  const plain = (raw) => formatAmount(raw, symbol).replaceAll(",", "");
  const result = h("div", { "aria-live": "polite" });
  const show = (kind, title, text) => {
    result.replaceChildren(h("div", { class: `result ${kind}` }, h("h3", {}, title), text && h("p", {}, text)));
    reveal(result);
  };

  const buttons = [];
  /** A button that says what it will do, then asks once more before it does it. */
  function action(label, sure, needs, run) {
    const button = h("button", { type: "button", class: "btn" }, label);
    const confirm = h("div", { class: "sure", hidden: true });
    const close = () => {
      confirm.hidden = true;
      button.hidden = false;
      button.focus();
    };
    button.addEventListener("click", () => {
      const yes = h("button", { type: "button", class: "btn main", onclick: () => submit(yes, run).then(close) }, `Yes, ${label.toLowerCase()}`);
      confirm.replaceChildren(h("p", {}, sure), h("div", { class: "row" }, yes, h("button", { type: "button", class: "btn", onclick: close }, "Cancel")));
      confirm.hidden = false;
      button.hidden = true;
      yes.focus();
    });
    buttons.push({ button, needs });
    return h("div", {}, button, confirm);
  }
  async function submit(button, run) {
    result.replaceChildren();
    await busy(button, "Working", async () => {
      const done = await run((title, text) => show("wait", title, text));
      show("ok", done ?? "Done");
    }, (err) => show("bad", "Nothing was changed", `${err.message}${/[.!?]$/.test(err.message) ? "" : "."} ${err.hint ?? ""}`));
    update();
  }

  // Limits and addresses
  const max = field(`Most in one payment, in ${units}`, null, { id: "rule-max", inputmode: "decimal" });
  const daily = field(`Most in 24 hours, in ${units}`, null, { id: "rule-daily", inputmode: "decimal" });
  const list = h("div", { class: "rules" });
  const problem = h("p", { class: "warn", role: "alert" });
  const save = h("button", { type: "submit", class: "btn main" }, "Save changes");
  const undo = h("button", { type: "button", class: "btn", onclick: () => fill(true) }, "Undo");
  let addresses = [];
  let filled = "";
  const rules = (now) => JSON.stringify([plain(now.maxPayment), plain(now.dailyLimit), [...new Set([...now.recipients, ...(now.pool ? [now.pool] : [])])]]);
  const typed = () => JSON.stringify([max.input.value.trim(), daily.input.value.trim(), addresses]);

  const drawList = () => list.replaceChildren(...addresses.map((address, i) => {
    const input = h("input", { class: "mono", "aria-label": `Approved address ${i + 1}`, value: address, spellcheck: "false", autocomplete: "off", autocapitalize: "off", autocorrect: "off",
      oninput: () => { addresses[i] = input.value.trim(); draw(); } });
    return h("div", { class: "addr" }, input, h("button", { type: "button", class: "btn", "aria-label": `Remove address ${i + 1}`, onclick: () => { addresses.splice(i, 1); drawList(); draw(); } }, "Remove"));
  }));
  function draw() {
    const top = parseAmount(max.input.value, symbol);
    const day = parseAmount(daily.input.value, symbol);
    max.input.setAttribute("aria-invalid", String(!top));
    daily.input.setAttribute("aria-invalid", String(!day));
    for (const input of list.querySelectorAll("input")) input.setAttribute("aria-invalid", String(!ADDRESS.test(input.value.trim())));
    const wrong = !top || !day ? "Enter both limits as amounts above zero."
      : top > day ? "One payment cannot be larger than the 24 hour limit."
      : !addresses.length ? "Keep at least one approved address."
      : addresses.some((address) => !ADDRESS.test(address)) ? "An address is not valid. Stellar addresses have 56 characters and start with G or C."
      : "";
    const changed = typed() !== filled;
    problem.textContent = changed ? wrong : "";
    save.disabled = !!wrong || !changed || !can().owner;
    undo.hidden = !changed;
  }
  /** Put the vault's own rules in the form, unless someone is typing. */
  function fill(force) {
    const now = state();
    if (!now) return;
    const next = rules(now);
    if (!force && (next === filled || (filled && typed() !== filled))) return;
    const [top, day, all] = JSON.parse(next);
    max.input.value = top;
    daily.input.value = day;
    addresses = all;
    filled = next;
    drawList();
    draw();
  }
  const form = h("form", { novalidate: true, onsubmit: (event) => {
    event.preventDefault();
    const body = { maxPayment: max.input.value.trim(), dailyLimit: daily.input.value.trim(), recipients: [...addresses] };
    submit(save, async (say) => {
      const done = await change("policy", body, say);
      filled = "";
      return done;
    });
  } }, h("h2", {}, "Limits and addresses"), max.el, daily.el,
    h("div", { class: "rules" }, h("h3", {}, "Addresses your agent can pay"), list,
      h("div", {}, h("button", { type: "button", class: "btn", onclick: () => { addresses.push(""); drawList(); draw(); list.querySelector(".addr:last-child input").focus(); } }, "Add an address"))),
    problem, h("div", { class: "row" }, save, undo));
  form.addEventListener("input", draw);

  // Everything else
  const budget = field(`The new lane’s daily budget, in ${units}`, "Its payments count towards the wallet’s daily limit too.", { id: "lane-budget", inputmode: "decimal", value: symbol ? "20" : "" });
  const item = (title, text, ...rest) => h("li", {}, h("h3", {}, title), h("p", { class: "soft" }, text), ...rest);
  const freeze = item("Stop all payments", "Use this if you think your agent or a key is compromised.",
    action("Freeze the wallet", "No payment can leave the wallet until you unfreeze it.", "owner", (say) => change("freeze", {}, say)));
  const report = item("Stop all payments without the owner key", "The signer proves to the vault that its own key was misused. Use this if the owner key is on another device.",
    action("Freeze with the payment key", "No payment can leave the wallet until you unfreeze it with the owner key.", null, (say) => change("report", {}, say)));
  const unfreeze = item("Allow payments again", "Only when you know it is safe.",
    action("Unfreeze the wallet", "Your agent can pay again, within your rules.", "owner", (say) => change("unfreeze", {}, say)));
  const lane = item("Add a lane", "Lets one more payment run at the same time. A wallet can have eight.", budget.el,
    action("Add a lane", "A lane cannot be removed later.", "owner", (say) => change("lane", { budget: budget.input.value.trim() }, say)));
  const recover = item("Replace every payment key", "Use this when the signer’s keys may have leaked. Two guardians sign it, and payments stop until it is finished.",
    action("Replace the keys", "Every payment key is replaced by a new one.", "guardians", (say) => change("recover", {}, say)));
  const cancel = item("Cancel the recovery", "A recovery is waiting to replace every payment key. Cancel it if you did not start it.",
    action("Cancel the recovery", "The payment keys stay as they are.", "owner", (say) => change("cancel-recovery", {}, say)));

  const missing = h("p", { class: "soft" });
  const el = h("div", { class: "band" }, h("div", { class: "wrap" },
    h("div", { class: "intro" }, h("h1", {}, "The rules your agent can’t break"),
      h("p", { class: "soft" }, "The vault on Stellar enforces these on every payment. Only you can change them."), note, missing),
    result,
    h("div", { class: "work" }, form, h("ul", { class: "acts" }, cancel, freeze, unfreeze, lane, recover, report))));

  function update() {
    fill();
    const now = state();
    const keys = can();
    for (const { button, needs } of buttons) button.disabled = !!needs && !keys[needs];
    if (now) {
      freeze.hidden = now.frozen;
      report.hidden = now.frozen || keys.owner;
      unfreeze.hidden = !now.frozen || now.recovering;
      cancel.hidden = !now.recovering;
      lane.hidden = now.lanes.length >= 8;
    }
    missing.textContent = [!keys.owner && "The owner key is not on this computer, so most changes are off.", !keys.guardians && "Two guardian keys are needed to replace keys, and they are not here."].filter(Boolean).join(" ");
    draw();
  }
  fill(true);
  update();
  return { el, update };
}

/** The details of a change, for someone to approve. */
export const changeLines = (lines) => h("dl", { class: "lines" }, lines.map(([name, value]) => h("div", {}, h("dt", {}, name), h("dd", {}, value))));
