// Draws a key from the fingerprint of a real one-time key. The website uses this file too.

const SVG = "http://www.w3.org/2000/svg";

const TEETH = 13;
const depths = (hash) => Array.from({ length: TEETH }, (_, i) => (hash ? parseInt(hash[i * 2], 16) / 15 : 0));

function blade(teeth) {
  let path = "M262 96H962L1000 134L962 168";
  let x = 950;
  for (const depth of [...teeth].reverse()) {
    const y = 168 + depth * 62;
    path += `L${x} ${y}H${x - 30}`;
    x -= 48;
  }
  return `${path}L300 186H262Z`;
}
const BOW = "M66 20H214Q264 20 264 70V196Q264 246 214 246H66Q16 246 16 196V70Q16 20 66 20ZM92 91A42 42 0 1 0 92 175A42 42 0 1 0 92 91Z";

export function keySvg(hash, label) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "10 10 1000 262");
  if (label) {
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", label);
  } else svg.setAttribute("aria-hidden", "true");
  const add = (cls, d, move) => {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("class", cls);
    path.setAttribute("fill-rule", "evenodd");
    if (move) path.setAttribute("transform", move);
    path.setAttribute("d", d);
    svg.append(path);
    return path;
  };
  const cast = "translate(20 26)";
  add("k-cast", BOW, cast);
  const castBlade = add("k-cast", blade(depths(hash)), cast);
  add("k-body", BOW);
  const bodyBlade = add("k-body", blade(depths(hash)));
  add("k-shade", "M262 126H940L956 138H262Z");
  add("k-shade", "M66 246Q16 246 16 196V184Q16 234 66 234H214Q264 234 264 184V196Q264 246 214 246Z");
  add("k-light", "M66 20H214Q264 20 264 70V78Q264 28 214 28H66Q16 28 16 78V70Q16 20 66 20ZM264 96H962L970 104H264Z");
  let now = depths(hash);
  /** Cut the next key: every tooth moves to its new depth. */
  svg.cut = (next) => {
    const from = now;
    const to = depths(next);
    const start = performance.now();
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const frame = (time) => {
      const t = calm ? 1 : Math.min(1, Math.max(0, (time - start) / 900));
      now = to.map((depth, i) => {
        const own = Math.min(1, Math.max(0, t * 2 - i / TEETH));
        return from[i] + (depth - from[i]) * (1 - (1 - own) ** 3);
      });
      const d = blade(now);
      bodyBlade.setAttribute("d", d);
      castBlade.setAttribute("d", d);
      if (t < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };
  return svg;
}

export function miniKey(hash) {
  const svg = keySvg(hash);
  svg.setAttribute("class", hash ? "mini" : "mini blank");
  return svg;
}
