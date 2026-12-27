const $ = (id) => document.getElementById(id);

let timer;
document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-copy]");
  if (!button) return;
  let said = "Copied";
  try {
    await navigator.clipboard.writeText(button.closest(".code").querySelector("code").textContent);
  } catch {
    said = "Could not copy. Select the text instead";
  }
  $("toast").textContent = said;
  $("toast").classList.add("show");
  clearTimeout(timer);
  timer = setTimeout(() => $("toast").classList.remove("show"), 1600);
});

$("open-menu").addEventListener("click", () => {
  $("open-menu").setAttribute("aria-expanded", String($("menu").classList.toggle("open")));
});

// ---------- search ----------

let index;
const load = () => (index ??= fetch("search.json").then((res) => res.json()));
const box = $("search");
const found = $("found");

function score(item, words) {
  let total = 0;
  for (const word of words) {
    const title = item.title.toLowerCase();
    if (title === word) total += 12;
    else if (title.includes(word)) total += 6;
    else if (item.page.toLowerCase().includes(word)) total += 3;
    else if (item.text.toLowerCase().includes(word)) total += 1;
    else return 0;
  }
  return total;
}
async function search() {
  const words = box.value.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return void (found.hidden = true);
  const all = await load();
  const hits = all.map((item) => [score(item, words), item]).filter(([points]) => points).sort((a, b) => b[0] - a[0]).slice(0, 9);
  found.replaceChildren(...hits.map(([, item]) => {
    const link = document.createElement("a");
    link.href = item.to;
    const title = document.createElement("b");
    title.textContent = item.title;
    const where = document.createElement("small");
    const at = Math.max(0, item.text.toLowerCase().indexOf(words[0]) - 40);
    where.textContent = `${item.page}. ${at ? "…" : ""}${item.text.slice(at, at + 110)}`;
    link.append(title, where);
    return link;
  }));
  if (!hits.length) {
    const none = document.createElement("p");
    none.textContent = "Nothing found. Try one word, such as freeze or requestId.";
    found.append(none);
  }
  found.hidden = false;
}
box.addEventListener("focus", load, { once: true });
box.addEventListener("input", search);
box.addEventListener("keydown", (event) => {
  if (event.key === "Enter") found.querySelector("a")?.click();
  if (event.key === "ArrowDown") {
    event.preventDefault();
    found.querySelector("a")?.focus();
  }
});
found.addEventListener("keydown", (event) => {
  const step = { ArrowDown: "nextElementSibling", ArrowUp: "previousElementSibling" }[event.key];
  if (!step) return;
  event.preventDefault();
  (document.activeElement[step] ?? box).focus();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") found.hidden = true;
  if (event.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
    event.preventDefault();
    box.focus();
  }
});
document.addEventListener("click", (event) => {
  if (!event.target.closest(".find") || event.target.closest("#found a")) found.hidden = true;
});

// ---------- mark the section being read ----------

const links = [...document.querySelectorAll("aside a")];
const heads = links.map((link) => document.getElementById(decodeURIComponent(link.hash.slice(1))));
function here() {
  const at = heads.findLastIndex((head) => head.getBoundingClientRect().top < 120);
  links.forEach((link, i) => link.classList.toggle("on", i === Math.max(0, at)));
}
if (links.length) {
  addEventListener("scroll", here, { passive: true });
  here();
}
