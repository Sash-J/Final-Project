/**
 * Paints the parts of an HTML panel that should look carved into the wall (headings, labels, field and tile
 * outlines, icons) as white on transparent, at the panel's own layout, so the scene can cut them into the concrete
 * with the same shader as the carved logo. The HTML stays on top for typing and clicking, with those parts made
 * transparent.
 *
 * Marked elements:
 *   data-carve="text"  each word is drawn where the browser laid it out, in the element's computed font
 *   data-carve="box"   its border box is drawn as a groove, with its border radius
 *   an <svg> inside a data-carve="box" element is drawn as line art
 * The panel root gets a groove around its edge.
 */

const GROOVE = 3; // CSS px: wide enough for the bevel to show as a cut rather than a drawn line
// small lettering is thickened so it survives the bevel: an outline of this share of the font size (none from 28px)
const boldFor = (px) => (px >= 28 ? 0 : px < 16 ? 0.045 : 0.03) * px;

const roundRect = (g, x, y, w, h, r) => {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + rr, y);
  g.arcTo(x + w, y, x + w, y + h, rr);
  g.arcTo(x + w, y + h, x, y + h, rr);
  g.arcTo(x, y + h, x, y, rr);
  g.arcTo(x, y, x + w, y, rr);
  g.closePath();
};

const svgImage = (svg, strokeWidth) =>
  new Promise((resolve) => {
    const c = svg.cloneNode(true);
    c.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    c.setAttribute("width", "96");
    c.setAttribute("height", "96");
    c.setAttribute("fill", "none");
    c.setAttribute("stroke", "#fff");
    c.setAttribute("stroke-width", String(strokeWidth));
    c.setAttribute("stroke-linecap", "round");
    c.setAttribute("stroke-linejoin", "round");
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(c))}`;
  });

// rects of the marked parts, relative to the root, measured with the root's 3D transform switched off
function measure(root) {
  const saved = root.style.transform;
  root.style.transform = "none";
  try {
    const o = root.getBoundingClientRect();
    const rel = (r) => ({ x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height });
    const words = [];
    const boxes = [];
    const icons = [];
    root.querySelectorAll('[data-carve="text"]').forEach((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const cs = getComputedStyle(n.parentElement);
        const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        const upper = cs.textTransform === "uppercase";
        const re = /\S+/g;
        for (let m = re.exec(n.data); m; m = re.exec(n.data)) {
          const range = document.createRange();
          range.setStart(n, m.index);
          range.setEnd(n, m.index + m[0].length);
          const r = range.getClientRects()[0];
          if (!r || !r.width) continue;
          words.push({ text: upper ? m[0].toUpperCase() : m[0], font, ls: cs.letterSpacing, px: parseFloat(cs.fontSize) || 14, ...rel(r) });
        }
      }
    });
    root.querySelectorAll('[data-carve="box"]').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (!r.width) return;
      boxes.push({ ...rel(r), rad: parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0 });
      el.querySelectorAll("svg").forEach((s) => {
        const q = s.getBoundingClientRect();
        if (q.width) icons.push({ svg: s, sw: parseFloat(getComputedStyle(s).strokeWidth) || 1.4, ...rel(q) });
      });
    });
    return { w: o.width, h: o.height, rad: parseFloat(getComputedStyle(root).borderTopLeftRadius) || 0, words, boxes, icons };
  } finally {
    root.style.transform = saved;
  }
}

/** Resolves to a canvas (white = carved) at `scale` × the panel's CSS size, or null if the panel has no size. */
export async function paintCarveMask(root, scale = 2) {
  const m = measure(root);
  if (!m.w || !m.h) return null;
  const imgs = await Promise.all(m.icons.map((i) => svgImage(i.svg, i.sw)));
  const c = document.createElement("canvas");
  c.width = Math.round(m.w * scale);
  c.height = Math.round(m.h * scale);
  const g = c.getContext("2d");
  g.scale(scale, scale);
  g.fillStyle = g.strokeStyle = "#fff";
  g.lineWidth = GROOVE;
  // a groove around the panel, and one per field / tile
  roundRect(g, GROOVE, GROOVE, m.w - GROOVE * 2, m.h - GROOVE * 2, m.rad);
  g.stroke();
  m.boxes.forEach((b) => {
    roundRect(g, b.x + GROOVE / 2, b.y + GROOVE / 2, b.w - GROOVE, b.h - GROOVE, b.rad);
    g.stroke();
  });
  g.textBaseline = "alphabetic";
  m.words.forEach((t) => {
    g.font = t.font;
    if ("letterSpacing" in g) g.letterSpacing = t.ls === "normal" ? "0px" : t.ls;
    const fm = g.measureText(t.text);
    const asc = fm.fontBoundingBoxAscent || t.h * 0.8;
    const desc = fm.fontBoundingBoxDescent || t.h * 0.2;
    // centre the font's box in the line rect the browser gave the word
    const y = t.y + (t.h - asc - desc) / 2 + asc;
    g.fillText(t.text, t.x, y);
    const b = boldFor(t.px);
    if (b) { g.lineWidth = b; g.lineJoin = "round"; g.strokeText(t.text, t.x, y); }
  });
  m.icons.forEach((i, k) => { if (imgs[k]) g.drawImage(imgs[k], i.x, i.y, i.w, i.h); });
  return c;
}
