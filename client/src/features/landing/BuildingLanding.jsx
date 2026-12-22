import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { createBuildingScene } from "./buildingScene";
import { createSoulScene } from "./soulScene";
import "./BuildingLanding.css";

// Static assets live in /public: the astronaut's animated skeleton, and the soundstage ("the set") pages.
const ASSET_BASE = "/building";
const IMG_BASE = "/experience/sites/img";
const SET_URL = "/experience/world/index.html";
const CONTACT_EMAIL = "hello@visiondivision.studio";
const FONTS_ID = "vdb-fonts";
const FONTS_HREF =
  "https://fonts.googleapis.com/css2?family=Unbounded:wght@300;500&family=IBM+Plex+Mono:wght@400;500&family=Inter+Tight:wght@300;400;500&family=Instrument+Serif:ital@0;1&display=swap";

// Inject the building's font stylesheet once; resolves when it has loaded so the
// 3D wall signs (drawn on canvas) can wait for the real fonts.
let fontsPromise = null;
function ensureFonts() {
  if (fontsPromise) return fontsPromise;
  fontsPromise = new Promise((resolve) => {
    let link = document.getElementById(FONTS_ID);
    if (link) return resolve();
    link = document.createElement("link");
    link.id = FONTS_ID;
    link.rel = "stylesheet";
    link.href = FONTS_HREF;
    link.onload = () => resolve();
    link.onerror = () => resolve();
    document.head.appendChild(link);
  });
  return fontsPromise;
}

// Room copy marks the italic word with <em>…</em>; render it without innerHTML.
function Rich({ text }) {
  return text
    .split(/<\/?em>/)
    .map((part, i) => (i % 2 ? <em key={i}>{part}</em> : <React.Fragment key={i}>{part}</React.Fragment>));
}

const pad = (n) => String(n).padStart(2, "0");

export default function BuildingLanding() {
  const canvasRef = useRef(null);
  const apiRef = useRef(null);
  const labRef = useRef(null);
  const meRef = useRef(null);
  const countRef = useRef(null);

  const [zones, setZones] = useState([]);
  const [ready, setReady] = useState(false);
  const [counted, setCounted] = useState(false);
  const [lit, setLit] = useState(false);
  const [entered, setEntered] = useState(false);
  const [instant, setInstant] = useState(false);
  const [active, setActive] = useState(0);
  const [shown, setShown] = useState(0);
  const [secIn, setSecIn] = useState(false);
  const [fade, setFade] = useState(false);
  const [lightbox, setLightbox] = useState(null);
  const [touring, setTouring] = useState(null); // null | "walk" | "run"
  const [pace, setPace] = useState("walk"); // tour pace chosen with the Walk/Run toggle
  const [hall, setHall] = useState(null); // About hall: null | { i, n, role, focus, text }
  const [hintGone, setHintGone] = useState(false); // bottom controls hint, shown again on every load
  const [noGL, setNoGL] = useState(false); // the browser couldn't create a WebGL context: static fallback
  const [toast, setToast] = useState(null); // lounge notes: a quote from the book, a message on the phone, the time…
  // past Contact: the particle "soul" scene, in its own layer over the (paused) building
  const soulBoxRef = useRef(null);
  const soulTimers = useRef([]);
  const [soul, setSoul] = useState(false); // soul canvas mounted
  const [soulOn, setSoulOn] = useState(false); // soul canvas visible (fades in / out)
  const [soulPhase, setSoulPhase] = useState("arrive"); // arrive | meet | end | gone (closing line faded)
  const soulLater = useCallback((fn, ms) => { soulTimers.current.push(setTimeout(fn, ms)); }, []);
  useEffect(() => () => soulTimers.current.forEach(clearTimeout), []);

  // picked a room in the nav mid-transition: cut through black back into the building
  const leaveSoul = useCallback((room = null) => {
    setFade(true);
    soulLater(() => {
      setSoulOn(false);
      setSoul(false);
      apiRef.current?.resumeFromSoul(room);
      setFade(false);
    }, 520);
  }, [soulLater]);
  // scrolled on: the building rebuilds him at Home while the dust scene fades away above it
  const rebirth = useCallback(() => {
    apiRef.current?.rebirth();
    setSoulOn(false);
    // the closing line lingers over the rebirth a moment longer so it can be read, then fades
    soulLater(() => setSoulPhase("gone"), 1000);
    soulLater(() => setSoul(false), 2000);
  }, [soulLater]);

  useEffect(() => {
    if (!soul) return undefined;
    setSoulPhase("arrive");
    let s;
    try {
      s = createSoulScene(soulBoxRef.current, {
        assetBase: ASSET_BASE,
        debug: new URLSearchParams(window.location.search).has("debug"),
        on: { phase: setSoulPhase, done: rebirth },
      });
    } catch (err) {
      // no WebGL context for the second canvas: skip the transition and go back into the building
      console.error("Soul scene unavailable:", err);
      leaveSoul();
      return undefined;
    }
    const raf = requestAnimationFrame(() => { setSoulOn(true); setFade(false); });
    return () => {
      cancelAnimationFrame(raf);
      s.dispose();
    };
  }, [soul, rebirth, leaveSoul]);

  // mount / unmount the 3D scene
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    let api;
    try {
      api = createBuildingScene(canvasRef.current, {
        assetBase: ASSET_BASE,
        imgBase: IMG_BASE,
        fontsReady: ensureFonts(),
        startRoom: window.location.hash.replace("#", ""),
        debug: params.has("debug"),
        on: {
          ready: () => setReady(true),
          active: (i) => {
            setActive(i);
            const z = apiRef.current?.zones[i];
            // keep react-router's history state intact
            if (z) window.history.replaceState(window.history.state, "", `#${z.id}`);
          },
          progress: (p) => {
            if (meRef.current) meRef.current.style.left = `${(p * 100).toFixed(2)}%`;
          },
          label: (text, x, y) => {
            const el = labRef.current;
            if (!el) return;
            el.textContent = text;
            el.classList.toggle("is-on", !!text);
            if (text) { el.style.left = `${x}px`; el.style.top = `${y}px`; }
          },
          fade: (v) => setFade(v),
          tour: (mode) => setTouring(mode),
          hall: (h) => setHall(h),
          lightbox: (url, caption = "") => setLightbox({ url, caption }),
          toast: (title, text = "") => setToast({ title, text, id: Date.now() }),
          enterSet: () => window.location.assign(SET_URL),
          soul: () => setSoul(true),
        },
      });
    } catch (err) {
      // WebGL unavailable (acceleration off, blocklisted GPU, remote desktop…): show the static page instead
      console.error("3D landing unavailable:", err);
      setNoGL(true);
      return undefined;
    }
    apiRef.current = api;
    setZones(api.zones);
    if (api.startZone > 0) {
      // coming back from the set: the scene skips the galaxy intro and lands in that room
      setActive(api.startZone);
      setInstant(true);
      setEntered(true);
    }
    const lit = requestAnimationFrame(() => requestAnimationFrame(() => setLit(true)));
    return () => {
      cancelAnimationFrame(lit);
      apiRef.current?.dispose();
      apiRef.current = null;
    };
  }, []);

  // loading counter: creeps toward 86 while loading, finishes once the man + fonts are ready
  useEffect(() => {
    let n = 0;
    let raf = 0;
    const tick = () => {
      const target = ready ? 100 : 86;
      n = Math.min(target, n + Math.max(ready ? 2 : 0.4, (target - n) * 0.06));
      if (countRef.current) countRef.current.textContent = String(Math.floor(n)).padStart(3, "0");
      if (n < 100) raf = requestAnimationFrame(tick);
      else setCounted(true);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [ready]);

  // room text swaps with a short out/in transition
  useEffect(() => {
    if (!entered) return undefined;
    setSecIn(false);
    const id = setTimeout(() => {
      setShown(active);
      setSecIn(true);
    }, 320);
    return () => clearTimeout(id);
  }, [active, entered]);

  // a lounge note shows for a few seconds (a newer one restarts the clock)
  useEffect(() => {
    if (!toast) return undefined;
    const id = setTimeout(() => setToast(null), 5200);
    return () => clearTimeout(id);
  }, [toast]);

  // lightbox blocks walking input and closes on Escape
  useEffect(() => {
    apiRef.current?.setModal(!!lightbox);
    if (!lightbox) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setLightbox(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox]);

  // the controls hint fades out 5 s after the overlay appears (the overlay itself fades in after a 3.2 s delay,
  // unless we came back from the set and it is shown instantly)
  useEffect(() => {
    if (!entered || hintGone) return undefined;
    const id = setTimeout(() => setHintGone(true), instant ? 5000 : 5000 + 3200);
    return () => clearTimeout(id);
  }, [entered, hintGone, instant]);

  const enter = useCallback(() => {
    if (!ready || !counted || entered) return;
    apiRef.current?.enter();
    setEntered(true);
  }, [ready, counted, entered]);

  const go = (i) => (soul ? leaveSoul(i) : apiRef.current?.goTo(i));
  const zone = zones[shown];

  // one button switches the tour pace; its label is the current mode
  const togglePace = () => {
    const next = pace === "walk" ? "run" : "walk";
    setPace(next);
    apiRef.current?.setTourPace(next === "run");
  };
  const paceToggle = (
    <button type="button" className="vdb-pill is-solid vdb-mono vdb-pace" onClick={togglePace}
      aria-pressed={pace === "run"} aria-label={`Tour pace: ${pace}. Click to switch to ${pace === "walk" ? "run" : "walk"}.`}>
      <span className="vdb-pace-dot" aria-hidden="true" data-pace={pace} />
      {pace === "walk" ? "Walk" : "Run"}
    </button>
  );

  if (noGL) {
    return (
      <div className="vdb vdb-nogl">
        <header className="vdb-head">
          <span className="vdb-logo vdb-display">
            Vision Division<small className="vdb-mono">Studios · Music video production</small>
          </span>
          <div className="vdb-right">
            <Link to="/login" className="vdb-pill vdb-mono">Log in</Link>
          </div>
        </header>
        <main className="vdb-nogl-body">
          <div className="vdb-k vdb-mono">Vision Division Studios</div>
          <h1 className="vdb-display">A building for <em>sound</em> you can see.</h1>
          <p>Music videos, live visuals and films, from the first idea to the final grade.</p>
          <div className="vdb-row">
            <a className="vdb-pill is-solid vdb-mono" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
            <Link to="/login" className="vdb-pill vdb-mono">Log in</Link>
          </div>
          <p className="vdb-nogl-note">
            The 3D walk-through needs WebGL, which this browser couldn&apos;t start. Turning on hardware
            acceleration in your browser settings, updating your graphics driver or restarting the browser
            usually brings it back.
          </p>
        </main>
      </div>
    );
  }

  return (
    <div className={`vdb${soul ? " is-soul" : ""}`}>
      <canvas ref={canvasRef} className="vdb-canvas" tabIndex={0} aria-label="Vision Division Studios, a 3D building you can walk through" />
      {soul && (
        <div ref={soulBoxRef} className={`vdb-soul${soulOn ? " is-on" : ""}`} role="img"
          aria-label="Finding your own soul: the astronaut, made of light, meets his own soul on a night of dunes" />
      )}

      <button
        type="button"
        className={`vdb-intro${lit ? " is-lit" : ""}${ready && counted ? " is-ready" : ""}${entered ? " is-gone" : ""}`}
        onClick={enter}
        aria-label="Enter Vision Division Studios"
        disabled={entered}
      >
        <span className="vdb-count vdb-mono" ref={countRef}>000</span>
        <span className="vdb-hint vdb-mono">Click anywhere to enter</span>
      </button>

      <div className={`vdb-ui${entered ? " is-in" : ""}${instant ? " is-instant" : ""}`}>
        <header className="vdb-head">
          <button type="button" className="vdb-logo vdb-display" onClick={() => go(0)}>
            Vision Division<small className="vdb-mono">Studios · Music video production</small>
          </button>
          <div className="vdb-right">
            <nav className="vdb-nav vdb-mono" aria-label="Rooms">
              {zones.map((z, i) => (
                <button type="button" key={z.id} className={`vdb-mono${i === active ? " is-on" : ""}`} onClick={() => go(i)}>
                  {z.name}
                </button>
              ))}
            </nav>
            {touring && zone?.id !== "home" && paceToggle}
            {touring && (
              <button type="button" className="vdb-pill vdb-mono" onClick={() => apiRef.current?.stopTour()}>
                Stop tour
              </button>
            )}
            <Link to="/login" className="vdb-pill vdb-mono">Log in</Link>
          </div>
        </header>

        {zone && (
          <section className={`vdb-sec${secIn && !hall ? " is-in" : ""}`} aria-live="polite" aria-hidden={!!hall}>
            <div className="vdb-k vdb-mono">{zone.k}</div>
            <h2 className="vdb-display"><Rich text={zone.h} /></h2>
            <p>{zone.p}</p>
            {zone.id === "home" && (
              <div className="vdb-row">
                {paceToggle}
                <button type="button" className="vdb-pill vdb-mono" onClick={() => apiRef.current?.tour(pace === "run")}>
                  {touring ? "Touring…" : "Take the tour"}
                </button>
              </div>
            )}
            {zone.id === "about" && (
              <div className="vdb-row">
                <button type="button" className="vdb-pill is-solid vdb-mono" tabIndex={hall ? -1 : 0} onClick={() => apiRef.current?.hall()}>Meet the crew →</button>
              </div>
            )}
            {zone.set && (
              <div className="vdb-row">
                <button type="button" className="vdb-pill is-solid vdb-mono" onClick={() => apiRef.current?.enterSet()}>Enter the set →</button>
              </div>
            )}
            {zone.contact && (
              <>
                <div className="vdb-row">
                  <a className="vdb-pill is-solid vdb-mono" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
                  <button type="button" className="vdb-pill vdb-mono" onClick={() => go(0)}>Back to the start</button>
                </div>
                <button type="button" className="vdb-beyond vdb-mono" onClick={() => apiRef.current?.beyond()}>
                  Keep scrolling to find your own soul <span aria-hidden="true">↓</span>
                </button>
              </>
            )}
          </section>
        )}

        {/* past Contact: the soul transition (no copy, no controls: it plays through to Home) */}
        {soul && (
          <div className={`vdb-soul-end${!fade && soulPhase === "end" ? " is-on" : ""}`} aria-hidden="true">
            <em>End is just a new beginning.</em>
          </div>
        )}

        {/* About: the crew lounge. Before the display is on: how to switch it on; then which crew file it shows */}
        <section className={`vdb-hall${hall ? " is-on" : ""}`} aria-label="The crew" aria-hidden={!hall}>
          <div className="vdb-k vdb-mono">05 · About us — the crew lounge</div>
          {hall?.open ? (
            <>
              <ol className="vdb-hall-steps">
                {(apiRef.current?.crew || []).map((c, i) => (
                  <li key={i}>
                    <button type="button" className={`vdb-mono${hall.i === i ? " is-on" : ""}`}
                      aria-current={hall.i === i ? "step" : undefined} onClick={() => apiRef.current?.hallGo(i)}>
                      <b>{pad(i + 1)}</b> {c.role}
                    </button>
                  </li>
                ))}
              </ol>
              <p className="vdb-sr" aria-live="polite">{`${hall.role}, ${hall.focus}. ${hall.text}`}</p>
            </>
          ) : (
            <p className="vdb-hall-note">
              {hall?.watch ? "Taking a seat on the sofa — the crew files come up on the big screen…"
                : hall?.seated ? "Make yourself at home. Click the sofa again (or press Esc) to stand up."
                : hall?.arrived ? "Hold anywhere on the floor to lead him round, or click things: most of them do something. Open the crew files and he sits down to watch them on the big screen."
                : "Heading down the corridor to the lounge…"}
            </p>
          )}
          <div className="vdb-row">
            {hall?.open ? (
              <>
                <button type="button" className="vdb-pill vdb-mono" disabled={hall.i === 0}
                  onClick={() => apiRef.current?.hallGo(hall.i - 1)}>← Prev</button>
                <button type="button" className="vdb-pill is-solid vdb-mono" disabled={hall.i === hall.n - 1}
                  onClick={() => apiRef.current?.hallGo(hall.i + 1)}>Next →</button>
                <button type="button" className="vdb-pill vdb-mono" onClick={() => apiRef.current?.crewFiles()}>Close files</button>
              </>
            ) : (
              <button type="button" className="vdb-pill is-solid vdb-mono" tabIndex={hall ? 0 : -1}
                onClick={() => apiRef.current?.crewFiles()}>Open crew files</button>
            )}
            {hall?.arrived && !hall.open && (
              <>
                <button type="button" className="vdb-pill vdb-mono" aria-pressed={hall.seated}
                  onClick={() => apiRef.current?.sofa()}>{hall.seated ? "Stand up" : "Sit on the sofa"}</button>
                <button type="button" className="vdb-pill vdb-mono" aria-pressed={hall.rec}
                  onClick={() => apiRef.current?.record()}>{hall.rec ? "Stop the record" : "Play a record"}</button>
                <button type="button" className="vdb-pill vdb-mono" aria-pressed={hall.lamp}
                  onClick={() => apiRef.current?.lamp()}>{hall.lamp ? "Lamp off" : "Lamp on"}</button>
              </>
            )}
            <button type="button" className="vdb-pill vdb-mono" tabIndex={hall ? 0 : -1} onClick={() => apiRef.current?.leaveHall()}>Leave the lounge</button>
          </div>
        </section>

        <div className={`vdb-toast${toast ? " is-on" : ""}`} role="status" aria-live="polite">
          {toast && (
            <div key={toast.id}>
              <b className="vdb-mono">{toast.title}</b>
              {toast.text && <p>{toast.text}</p>}
            </div>
          )}
        </div>

        {/* skip the walk down the corridor straight into the lounge */}
        <button type="button" className={`vdb-pill vdb-mono vdb-skip${hall?.walkingIn ? " is-on" : ""}`}
          tabIndex={hall?.walkingIn ? 0 : -1} aria-hidden={!hall?.walkingIn} onClick={() => apiRef.current?.skipHall()}>
          Skip <span aria-hidden="true">⏭</span>
        </button>

        <div className="vdb-foot vdb-mono">
          <span><b>{pad(active + 1)}</b> / {pad(zones.length || 7)} · {zones[active]?.name}</span>
          <div className="vdb-track">
            {zones.map((z, i) => (
              <i key={z.id} role="button" tabIndex={0} aria-label={`Go to ${z.name}`} title={z.name}
                className={i === active ? "is-on" : ""} style={{ left: `${(z.at * 100).toFixed(2)}%` }}
                onClick={() => go(i)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") go(i); }} />
            ))}
            <u ref={meRef} />
          </div>
          <span aria-hidden="true" />
        </div>

        <div className={`vdb-hint-c vdb-mono${hintGone || hall ? " is-gone" : ""}`} aria-hidden={hintGone || !!hall}>
          Scroll to walk · scroll fast to run · hold &amp; point to lead him
        </div>
      </div>

      <div ref={labRef} className="vdb-lab vdb-mono" />

      <div className={`vdb-lb${lightbox ? " is-on" : ""}`} onClick={(e) => { if (e.target === e.currentTarget) setLightbox(null); }}>
        {lightbox && (
          <figure className="vdb-lb-fig">
            <img src={lightbox.url} alt={lightbox.caption || "Still from a Vision Division shoot"} />
            {lightbox.caption && <figcaption className="vdb-mono">{lightbox.caption}</figcaption>}
          </figure>
        )}
        <button type="button" className="vdb-pill vdb-mono" onClick={() => setLightbox(null)}>Close</button>
      </div>

      <div className={`vdb-fade${fade ? " is-on" : ""}`} />
    </div>
  );
}
