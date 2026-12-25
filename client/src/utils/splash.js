/* Controls the Vision Division loading screen (#vd-splash). Its markup and styles live in public/index.html so the
   logo is on screen from the very first paint of every page load, before any JavaScript has run (a small inline
   script there runs the bar until this module takes over).

   The percentage is time based: percent = elapsed time / estimated total load time, measured from the moment the
   page was requested. The total is estimated from
     - how long this browser took to load the site last time (localStorage, kept as a running average), and
     - once the landing's 3D scene is loading, the live rate of its real work (setSplashWork(f), f = 0..1):
       total = (time the work started) + (time spent on it so far) / f,
   blended by how far the work has got (the more is done, the more the live figure is trusted), then low-pass
   filtered so the bar's speed changes gradually instead of jumping whenever a batch of files finishes.

   Smoothness: the bar is never stepped from JavaScript frame by frame. It runs as a linear compositor animation
   (Web Animations API) towards 99% at the current speed, so it keeps gliding even while the main thread is blocked
   (shader compiles, the scene's warm-up renders). JavaScript only re-aims that speed every few hundred ms so the
   bar meets the elapsed / total curve LEAD_MS ahead. It never goes backwards, holds at 99% until everything has
   really loaded, then eases up to 100%.

   The logo animation (the galactic vortex, defined inline in public/index.html as window.__vdVortex) follows the
   same progress: every bar motion is passed to it, and it works out the percentage from the clock in a worker, so
   it doesn't stall with the main thread either.

   API: showSplash(), beginSplashWork(), setSplashWork(f), finishSplash(onDone?) (the landing: everything loaded),
   hideSplash() (any other page: nothing heavy to wait for). */

const ID = "vd-splash";
const STORE_KEY = "vd_load_ms";
const DEFAULT_TOTAL_MS = 6000; // first visit, nothing measured yet
const MIN_VISIBLE_MS = 1500; // always on screen at least this long, even on a cached load
// the final ease up to 100% once loading is done: longer the further it has to go (32% -> 100% takes ~0.9 s)
const COMPLETE_MS = 350;
const COMPLETE_MS_PER_PCT = 8;
const FADE_MS = 900;
const HOLD_PCT = 99;
const LEAD_MS = 1500; // aim to meet the time-based curve this far ahead (gentle catch-up, no jumps)
const RETARGET_MS = 200; // how often the speed is re-aimed
const EST_TAU_MS = 900; // smoothing of the estimated total
const CREEP_MS = 15000; // when ahead of the curve, keep creeping towards 99% instead of stopping dead

const S = {
  origin: 0, // performance.now() the timeline starts at (0 = navigation start, the page request)
  fresh: true, // this is the page load's own splash (not one brought back on an in-app navigation)
  prior: DEFAULT_TOTAL_MS,
  est: DEFAULT_TOTAL_MS, // smoothed estimated total (ms after origin)
  estAt: -1,
  workStart: -1, // ms after origin when the 3D scene started its work
  work: 0, // 0..1
  shown: 0, // percent on screen
  label: -1, // whole percent last written to aria-valuenow
  m: { from: 0, to: 0, start: 0, dur: 0, ease: false }, // the bar's current motion
  anim: null, // its compositor animation
  retargetAt: -Infinity,
  finishing: null, // { onDone, save }
  raf: 0,
  hideTimer: 0,
};

const hasDom = () => typeof document !== "undefined" && typeof window !== "undefined";
const el = () => (hasDom() ? document.getElementById(ID) : null);
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
const scale = (p) => `scaleX(${p / 100})`;

function readPrior() {
  try {
    const v = Number(window.localStorage.getItem(STORE_KEY));
    if (v > 300 && v < 120000) return v;
  } catch (e) { /* storage blocked */ }
  return DEFAULT_TOTAL_MS;
}
function savePrior(ms) {
  if (!(ms > 300 && ms < 120000)) return;
  try {
    const prev = Number(window.localStorage.getItem(STORE_KEY));
    // running average, so one unusually slow or fast visit doesn't swing the next estimate too far
    const next = prev > 300 && prev < 120000 ? prev * 0.5 + ms * 0.5 : ms;
    window.localStorage.setItem(STORE_KEY, String(Math.round(next)));
  } catch (e) { /* storage blocked */ }
}

function build() {
  const root = document.createElement("div");
  root.id = ID;
  root.setAttribute("role", "progressbar");
  root.setAttribute("aria-label", "Loading Vision Division");
  root.setAttribute("aria-valuemin", "0");
  root.setAttribute("aria-valuemax", "100");
  root.setAttribute("aria-valuenow", "0");
  const inner = document.createElement("div");
  inner.className = "vd-splash-in";
  const stage = document.createElement("div");
  stage.className = "vd-splash-stage";
  const logo = document.createElement("img");
  logo.className = "vd-splash-logo";
  logo.src = `${process.env.PUBLIC_URL || ""}/logo.avif`;
  logo.alt = "Vision Division";
  logo.width = 1024;
  logo.height = 1024;
  const bar = document.createElement("div");
  bar.className = "vd-splash-bar";
  bar.appendChild(document.createElement("i"));
  stage.appendChild(logo);
  inner.append(stage, bar);
  root.appendChild(inner);
  document.body.appendChild(root);
  // the galactic-vortex animation (defined inline in public/index.html), starting from 0%
  try { window.__vdVortex?.mount(root, { from: 0, to: 0, start: now(), dur: 0 }); } catch (e) { /* keep the static logo */ }
  return root;
}

// tell the vortex where the bar is heading, so it follows the same progress
function syncVortex() {
  try { window.__vdVortex?.motion(S.m); } catch (e) { /* the vortex is decoration only */ }
}

// where the bar's current motion has it at time T
function valueAt(T) {
  const M = S.m;
  if (!(M.dur > 0)) return M.to;
  let k = Math.min(1, Math.max(0, (T - M.start) / M.dur));
  if (M.ease) k = 1 - (1 - k) ** 3; // matches cubic-bezier(0.33, 1, 0.68, 1)
  return M.from + (M.to - M.from) * k;
}

// start a new motion from -> to over dur ms, on the compositor when the browser supports it
function setMotion(s, from, to, dur, ease = false) {
  S.m = { from, to, start: now(), dur: Math.max(0, dur), ease };
  syncVortex();
  if (S.anim) { try { S.anim.cancel(); } catch (e) { /* already gone */ } }
  S.anim = null;
  const bar = s.querySelector(".vd-splash-bar i");
  if (!bar) return;
  bar.style.transform = scale(to); // resting value once the animation ends
  if (typeof bar.animate === "function" && S.m.dur > 0) {
    S.anim = bar.animate([{ transform: scale(from) }, { transform: scale(to) }], {
      duration: S.m.dur,
      easing: ease ? "cubic-bezier(0.33, 1, 0.68, 1)" : "linear",
      fill: "forwards",
    });
  }
}

// no visible number: the percentage is only exposed to screen readers (aria-valuenow)
function paintLabel(s, pct) {
  const v = Math.max(S.shown, Math.min(100, pct)); // never backwards
  const whole = Math.floor(v);
  if (whole !== S.label) {
    S.label = whole;
    s.setAttribute("aria-valuenow", String(whole));
  }
  S.shown = v;
  // no compositor animation (old browsers, tests): move the bar from here
  if (!S.anim) {
    const bar = s.querySelector(".vd-splash-bar i");
    if (bar) bar.style.transform = scale(v);
  }
}

// the raw estimated total load time (ms after origin) at elapsed time t
function rawTotal(t) {
  let total = S.prior;
  if (S.workStart >= 0 && S.work > 0.02) {
    const live = S.workStart + (t - S.workStart) / S.work;
    total = S.prior * (1 - S.work) + live * S.work;
  }
  return Math.max(total, 1);
}

// smoothed estimate, updated at time t
function estimateTotal(t) {
  const raw = rawTotal(t);
  if (S.estAt < 0) S.est = raw;
  else S.est += (raw - S.est) * (1 - Math.exp(-Math.max(0, t - S.estAt) / EST_TAU_MS));
  S.estAt = t;
  return Math.max(S.est, 1);
}

// elapsed / total as a percentage, with a soft ceiling: exact up to SOFT_PCT, then it eases asymptotically into
// 99% (same slope at the joint), so a load that overruns its estimate shows as the bar slowing, never a hard stop
const SOFT_PCT = 80;
function softPct(p) {
  if (p <= SOFT_PCT) return p;
  const room = HOLD_PCT - SOFT_PCT;
  return SOFT_PCT + room * (1 - Math.exp(-(p - SOFT_PCT) / room));
}

// re-aim the bar's speed so it meets percent = elapsed / total LEAD_MS from now
function retarget(s, T, cur) {
  const t = T - S.origin;
  const tl = t + LEAD_MS;
  const goal = Math.min(HOLD_PCT, softPct((100 * tl) / estimateTotal(t)));
  if (cur >= HOLD_PCT) {
    if (S.m.to !== cur || S.m.dur) setMotion(s, cur, cur, 0);
    return;
  }
  const rate = Math.max((goal - cur) / LEAD_MS, (HOLD_PCT - cur) / CREEP_MS); // percent per ms
  const M = S.m;
  const curRate = M.dur > 0 && !M.ease && T < M.start + M.dur ? (M.to - M.from) / M.dur : 0;
  if (curRate > 0 && Math.abs(rate - curRate) <= curRate * 0.03) return; // close enough, leave it gliding
  setMotion(s, cur, HOLD_PCT, (HOLD_PCT - cur) / rate);
}

function fadeOut(s) {
  const wait = Math.max(0, MIN_VISIBLE_MS - (now() - S.origin));
  S.hideTimer = setTimeout(() => {
    s.classList.add("is-done");
    s.setAttribute("aria-hidden", "true");
    S.hideTimer = setTimeout(() => {
      S.hideTimer = 0;
      if (s.classList.contains("is-done")) s.remove();
    }, FADE_MS);
  }, wait);
}

function frame() {
  S.raf = 0;
  const s = el();
  if (!s || s.classList.contains("is-done")) return;
  const T = now();
  const cur = Math.max(S.shown, valueAt(T));
  paintLabel(s, cur);
  const F = S.finishing;
  if (F) {
    if (T >= S.m.start + S.m.dur) {
      paintLabel(s, 100);
      S.finishing = null;
      if (F.save) savePrior(T - S.origin);
      F.onDone?.();
      fadeOut(s);
      return;
    }
  } else if (T - S.retargetAt >= RETARGET_MS) {
    S.retargetAt = T;
    retarget(s, T, cur);
  }
  S.raf = requestAnimationFrame(frame);
}

function run() {
  if (!hasDom()) return;
  window.__vdSplashApp = true; // the inline script in index.html stops updating aria-valuenow
  if (!S.raf) S.raf = requestAnimationFrame(frame);
}

let started = false;
function adoptPageSplash() {
  if (started || !hasDom()) return;
  started = true;
  S.prior = readPrior();
  S.est = S.prior;
  S.estAt = -1;
  const s = el();
  if (!s) return;
  // carry on from exactly where the inline script's animation is
  const A = window.__vdSplashAnim;
  if (A && typeof A.from === "number") {
    S.m = { from: A.from, to: A.to, start: A.start, dur: A.dur, ease: false };
    S.anim = A.anim || null;
    S.shown = valueAt(now());
  } else {
    S.shown = Math.max(0, Number(s.getAttribute("aria-valuenow")) || 0);
    S.m = { from: S.shown, to: S.shown, start: now(), dur: 0, ease: false };
  }
}

// (re)show the splash: a no-op while the page load's one is still up
export function showSplash() {
  if (!hasDom()) return;
  adoptPageSplash();
  const s = el();
  if (s && !s.classList.contains("is-done") && !S.hideTimer && !S.finishing) {
    run();
    return;
  }
  // gone, or already completing / fading for the previous page: start a fresh one at 0%
  clearTimeout(S.hideTimer);
  S.hideTimer = 0;
  if (S.anim) { try { S.anim.cancel(); } catch (e) { /* already gone */ } }
  if (s) s.remove();
  build();
  const T = now();
  Object.assign(S, {
    origin: T, fresh: false, workStart: -1, work: 0, shown: 0, label: 0, finishing: null, anim: null,
    est: S.prior, estAt: -1, retargetAt: -Infinity, m: { from: 0, to: 0, start: T, dur: 0, ease: false },
  });
  run();
}

// the landing's 3D scene has started loading
export function beginSplashWork() {
  if (!hasDom()) return;
  adoptPageSplash();
  S.workStart = now() - S.origin;
  S.work = 0;
  run();
}

// real work done so far, 0..1
export function setSplashWork(f) {
  if (f > S.work) S.work = Math.min(1, f);
}

// everything has loaded: ease up to 100%, call onDone, then fade out (after the minimum time on screen)
export function finishSplash(onDone) {
  if (!hasDom()) { onDone?.(); return; }
  adoptPageSplash();
  const s = el();
  if (!s || s.classList.contains("is-done")) { onDone?.(); return; }
  if (S.finishing) return;
  S.work = 1;
  S.finishing = { onDone, save: S.fresh && S.workStart >= 0 };
  const cur = Math.max(S.shown, valueAt(now()));
  setMotion(s, cur, 100, COMPLETE_MS + COMPLETE_MS_PER_PCT * (100 - cur), true);
  run();
}

// pages without a 3D scene: nothing more to wait for once the app is up
export function hideSplash() {
  const s = el();
  if (!s || s.classList.contains("is-done") || S.finishing || S.hideTimer) return;
  finishSplash();
}
