// The Contact wall's embedded panel: an HTML element mapped onto a rectangle on the 3D wall.
// The scene projects the rectangle's corners to the screen every frame and the element follows them with a
// CSS perspective transform (a homography), so the form reads as part of the wall while staying a real form.

// panel size in CSS px for each wall layout (the world rectangle on the wall keeps the same aspect)
export const PANEL = {
  wide: { w: 1040, h: 560 },
  tall: { w: 400, h: 540 },
};

/**
 * CSS matrix3d() that maps the element's box (0,0)-(w,h) onto the screen quad p (in px, order: top-left,
 * top-right, bottom-right, bottom-left). Use with `transform-origin: 0 0`. Returns null when the quad is
 * degenerate or folds over (e.g. part of it is behind the camera).
 */
export function quadMatrix(w, h, p) {
  if (!(w > 0 && h > 0) || !p || p.length !== 4 || p.some((q) => !q || !Number.isFinite(q[0]) || !Number.isFinite(q[1]))) return null;
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = p;
  // unit square → quad (Heckbert): X = (a u + b v + c) / (g u + h v + 1), Y = (d u + e v + f) / (…)
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  let a, b, c, d, e, f, g = 0, k = 0;
  if (Math.abs(sx) < 1e-9 && Math.abs(sy) < 1e-9) {
    a = x1 - x0; b = x2 - x1; c = x0; d = y1 - y0; e = y2 - y1; f = y0;
  } else {
    const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2, den = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(den) < 1e-9) return null;
    g = (sx * dy2 - dx2 * sy) / den; k = (dx1 * sy - sx * dy1) / den;
    a = x1 - x0 + g * x1; b = x3 - x0 + k * x3; c = x0;
    d = y1 - y0 + g * y1; e = y3 - y0 + k * y3; f = y0;
  }
  // the projective weight must stay positive over the whole box, or the panel would fold through infinity
  if ([[0, 0], [1, 0], [1, 1], [0, 1]].some(([u, v]) => g * u + k * v + 1 <= 1e-6)) return null;
  // and the quad must be convex with the element's orientation (not mirrored)
  const cross = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
  const s = [cross(x0, y0, x1, y1, x2, y2), cross(x1, y1, x2, y2, x3, y3), cross(x2, y2, x3, y3, x0, y0), cross(x3, y3, x0, y0, x1, y1)];
  if (!s.every((v) => v > 0)) return null;
  // pre-scale u = x / w, v = y / h; matrix3d is column-major
  const m = [a / w, d / w, 0, g / w, b / h, e / h, 0, k / h, 0, 0, 1, 0, c, f, 0, 1];
  return `matrix3d(${m.map((v) => +v.toPrecision(12)).join(",")})`;
}
