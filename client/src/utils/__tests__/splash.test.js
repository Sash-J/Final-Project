/* The loading screen's time-based percentage (utils/splash): elapsed / estimated total load time, moving smoothly. */

let clock = 0;
let frames = [];

function mountSplash(pct = 0) {
  document.body.innerHTML = `
    <div id="vd-splash" aria-valuenow="${pct}">
      <div class="vd-splash-bar"><i></i></div>
    </div>`;
}
const shown = () => Number(document.getElementById("vd-splash")?.getAttribute("aria-valuenow"));
const barScale = () => {
  const m = /scaleX\(([\d.]+)\)/.exec(document.querySelector("#vd-splash .vd-splash-bar i")?.style.transform || "");
  return m ? Number(m[1]) : NaN;
};
// run animation frames every 16 ms up to `ms`, recording every percentage shown
let history = [];
function step(ms) {
  clock = ms;
  const run = frames;
  frames = [];
  run.forEach((f) => f(ms));
  if (document.getElementById("vd-splash")) history.push(shown());
}
function runTo(ms) {
  for (let t = clock; t < ms; ) {
    t = Math.min(ms, t + 16);
    step(t);
  }
}
function load() {
  let mod;
  jest.isolateModules(() => { mod = require("../splash"); });
  return mod;
}

beforeEach(() => {
  clock = 0;
  frames = [];
  history = [];
  jest.useFakeTimers();
  jest.spyOn(performance, "now").mockImplementation(() => clock);
  window.requestAnimationFrame = (f) => { frames.push(f); return frames.length; };
  window.cancelAnimationFrame = () => {};
  window.localStorage.clear();
  delete window.__vdSplashApp;
  delete window.__vdSplashAnim;
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const maxStep = () => history.reduce((m, v, i) => (i ? Math.max(m, v - history[i - 1]) : m), 0);
const monotonic = () => history.every((v, i) => !i || v >= history[i - 1]);

describe("splash percentage", () => {
  it("follows elapsed time over the total measured on the last visit, smoothly", () => {
    window.localStorage.setItem("vd_load_ms", "4000");
    mountSplash();
    const { showSplash } = load();
    showSplash();
    runTo(1000);
    expect(Math.abs(shown() - 25)).toBeLessThanOrEqual(2);
    expect(Math.abs(barScale() * 100 - shown())).toBeLessThan(1); // the bar is where the percentage says
    expect(document.querySelector("#vd-splash .vd-splash-pct")).toBeNull(); // no visible number
    runTo(2000);
    expect(Math.abs(shown() - 50)).toBeLessThanOrEqual(2);
    expect(monotonic()).toBe(true);
    expect(maxStep()).toBeLessThanOrEqual(1); // no jumps: at most 1% per frame
  });

  it("continues from exactly where the inline script's animation is", () => {
    window.localStorage.setItem("vd_load_ms", "4000");
    mountSplash();
    // index.html: linear 0 -> 90% over 3600 ms from t = 0
    window.__vdSplashAnim = { from: 0, to: 90, start: 0, dur: 3600 };
    clock = 1200;
    const { showSplash } = load();
    showSplash();
    runTo(1216);
    expect(Math.abs(shown() - 30)).toBeLessThanOrEqual(1);
  });

  it("re-estimates the total from the live rate of the real work, without jumping", () => {
    window.localStorage.setItem("vd_load_ms", "4000");
    mountSplash();
    const { showSplash, beginSplashWork, setSplashWork } = load();
    showSplash();
    beginSplashWork(); // work starts at t = 0
    runTo(1000);
    setSplashWork(0.25); // live total 4000 -> on schedule
    runTo(2000);
    setSplashWork(0.3); // falling behind: live total ~6700 ms
    runTo(6000);
    // slowed down well below the 4 s prior's 99%, and never jumped
    expect(shown()).toBeLessThan(99);
    expect(shown()).toBeGreaterThan(60);
    expect(monotonic()).toBe(true);
    expect(maxStep()).toBeLessThanOrEqual(1);
  });

  it("holds at 99% until everything has loaded, never going backwards", () => {
    mountSplash(40);
    const { showSplash } = load();
    showSplash();
    runTo(32); // the 6 s default estimate gives ~0%, but the inline script had already shown 40%
    expect(shown()).toBeGreaterThanOrEqual(40);
    runTo(60000);
    expect(shown()).toBe(99);
    expect(monotonic()).toBe(true);
  });

  it("eases up to 100%, saves the real total and fades out", () => {
    mountSplash();
    const { showSplash, beginSplashWork, finishSplash } = load();
    showSplash();
    beginSplashWork();
    runTo(3000);
    const done = jest.fn();
    finishSplash(done);
    // ~50% left -> 350 + 8 * 50 = ~750 ms of easing, never a jump
    runTo(3500);
    expect(done).not.toHaveBeenCalled();
    runTo(4000);
    expect(shown()).toBe(100);
    expect(barScale()).toBe(1);
    expect(done).toHaveBeenCalledTimes(1);
    expect(monotonic()).toBe(true);
    expect(maxStep()).toBeLessThanOrEqual(5);
    const saved = Number(window.localStorage.getItem("vd_load_ms"));
    expect(saved).toBeGreaterThanOrEqual(3700);
    expect(saved).toBeLessThanOrEqual(3800);
    jest.runAllTimers();
    expect(document.getElementById("vd-splash")).toBeNull();
  });

  it("stays up for a minimum time on a fast (cached) load", () => {
    mountSplash();
    const { hideSplash } = load();
    hideSplash();
    runTo(1200); // eased 0 -> 100% in ~1.15 s
    expect(shown()).toBe(100);
    jest.advanceTimersByTime(300); // the minimum 1.5 s on screen isn't up yet
    expect(document.getElementById("vd-splash").classList.contains("is-done")).toBe(false);
    jest.advanceTimersByTime(100);
    expect(document.getElementById("vd-splash").classList.contains("is-done")).toBe(true);
  });

  it("brings a fresh one back at 0% after it was removed", () => {
    document.body.innerHTML = "";
    const { showSplash } = load();
    clock = 5000;
    showSplash();
    expect(document.getElementById("vd-splash")).not.toBeNull();
    expect(shown()).toBe(0);
    expect(document.querySelector("#vd-splash .vd-splash-bar i")).not.toBeNull();
    expect(document.querySelector("#vd-splash .vd-splash-pct")).toBeNull();
  });
});

describe("splash vortex hooks", () => {
  afterEach(() => { delete window.__vdVortex; });

  it("mounts the vortex on a fresh splash, starting from 0%, inside the logo stage", () => {
    document.body.innerHTML = "";
    window.__vdVortex = { mount: jest.fn(), motion: jest.fn() };
    const { showSplash } = load();
    clock = 2000;
    showSplash();
    expect(window.__vdVortex.mount).toHaveBeenCalledTimes(1);
    const [root, m] = window.__vdVortex.mount.mock.calls[0];
    expect(root.id).toBe("vd-splash");
    expect(root.querySelector(".vd-splash-stage .vd-splash-logo")).not.toBeNull();
    expect(m).toMatchObject({ from: 0, to: 0, dur: 0 });
  });

  it("passes every bar motion to the vortex, so both follow the same progress", () => {
    window.localStorage.setItem("vd_load_ms", "4000");
    mountSplash();
    window.__vdVortex = { mount: jest.fn(), motion: jest.fn() };
    const { showSplash, finishSplash } = load();
    showSplash();
    runTo(500);
    expect(window.__vdVortex.motion).toHaveBeenCalled();
    const glide = window.__vdVortex.motion.mock.calls.at(-1)[0];
    expect(glide.to).toBe(99);
    finishSplash();
    const finish = window.__vdVortex.motion.mock.calls.at(-1)[0];
    expect(finish).toMatchObject({ to: 100, ease: true });
  });

  it("keeps working when the vortex throws or isn't there", () => {
    document.body.innerHTML = "";
    window.__vdVortex = { mount: () => { throw new Error("no canvas"); }, motion: () => { throw new Error("no canvas"); } };
    const { showSplash } = load();
    expect(() => { showSplash(); runTo(300); }).not.toThrow();
    expect(document.getElementById("vd-splash")).not.toBeNull();
  });
});
