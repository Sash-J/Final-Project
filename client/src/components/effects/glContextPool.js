// Decorative WebGL effects (ReflectiveCard, Grainient, DarkVeil) each own a WebGL context. Many of them on one
// page cause two kinds of stutter:
//  - creating a context and compiling its shaders blocks the main thread; a dashboard that mounts twenty cards
//    at once did all of that in one task and froze for a noticeable moment,
//  - browsers cap live WebGL contexts per page (Chrome: 16) and silently kill the oldest beyond that, which
//    blanks that canvas and stalls again.
// So these effects go through this pool:
//  - request(holder) creates the holder's context on a later animation frame, at most one per frame,
//  - while MAX_LIVE contexts are alive, the least recently used holder that is not currently on screen / in use is
//    asked to give its context back (it requests one again when it is needed).
//
// holder: { create(): boolean, release(): void, inUse(): boolean, lastUsed: number }
//   create() returns false if no context could be made (it is then not counted as live).

const MAX_LIVE = 12;
const live = new Set();
const queue = [];
let raf = 0;

function makeRoom() {
  while (live.size >= MAX_LIVE) {
    let victim = null;
    for (const h of live) {
      if (h.inUse()) continue;
      if (!victim || h.lastUsed < victim.lastUsed) victim = h;
    }
    // everything alive is on screen: nothing sensible to evict
    if (!victim) return;
    live.delete(victim);
    victim.release();
  }
}

function pump() {
  raf = 0;
  const holder = queue.shift();
  if (holder) {
    makeRoom();
    live.add(holder);
    let ok = false;
    try {
      ok = holder.create() !== false;
    } catch (err) {
      console.error("WebGL effect failed to start:", err);
    }
    if (!ok) live.delete(holder);
  }
  if (queue.length) raf = requestAnimationFrame(pump);
}

/** Ask for a context: holder.create() runs on a later frame (one holder per frame). */
export function requestContext(holder) {
  if (live.has(holder) || queue.includes(holder)) return;
  queue.push(holder);
  if (!raf) raf = requestAnimationFrame(pump);
}

/** Forget a holder (call when it disposes its context itself, e.g. on unmount). */
export function dropContext(holder) {
  live.delete(holder);
  const i = queue.indexOf(holder);
  if (i >= 0) queue.splice(i, 1);
}

export function hasContext(holder) {
  return live.has(holder);
}

/** Free a context's GPU resources now instead of whenever the canvas is garbage collected. */
export function loseContext(gl) {
  try {
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    /* already lost */
  }
}
