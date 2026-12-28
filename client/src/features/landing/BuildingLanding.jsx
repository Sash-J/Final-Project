import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { createBuildingScene } from "./buildingScene";
import { createSoulScene } from "./soulScene";
import { ensureFonts } from "./fonts";
import { loadGalleryImages } from "./galleryImages";
import { CONTACT_INFO } from "./contactInfo";
import ContactWall from "./ContactWall.jsx";
import { beginSplashWork, finishSplash, hideSplash, setSplashWork, showSplash } from "../../utils/splash";
import "./BuildingLanding.css";

// Static assets live in /public: the astronaut's animated skeleton and the building's videos.
const ASSET_BASE = "/building";
const IMG_BASE = "/experience/sites/img";
// the door in Our Projects opens onto the theatre (src/features/showcase)
const THEATRE_PATH = "/theatre";
// the Gallery's Studio door opens the studio page (public/experience/world). index.html is named explicitly so the
// dev server's SPA fallback doesn't answer the folder URL with the app instead.
const STUDIO_URL = "/experience/world/index.html";
const CONTACT_EMAIL = CONTACT_INFO.email;
// what plays inside the Gallery's vault once the code is cracked (swap in the unreleased reel when it's ready)
const VAULT_REEL = `${ASSET_BASE}/videos/led-left-outer`; // + .webm (AV1) / .mp4 (H.264)
const VAULT_DIGITS = 4;

// Room copy marks the italic word with <em>…</em>; render it without innerHTML.
function Rich({ text }) {
  return text
    .split(/<\/?em>/)
    .map((part, i) => (i % 2 ? <em key={i}>{part}</em> : <React.Fragment key={i}>{part}</React.Fragment>));
}

const pad = (n) => String(n).padStart(2, "0");
// the Gallery rotunda's wall from above (60 × 60 viewBox, centre 30, radius 22): one arc from the left of the
// doorway (bottom) round to its right, in walking order (galleryDome's DOOR = 0.2 rad half-gap)
const PLAN_WALL = "M25.63 51.56 A22 22 0 1 1 34.37 51.56";
const ROTATE_KEY = "vdv-gallery-rotate";

export default function BuildingLanding() {
  // read through a ref so the mount-once scene effect below always has the current one
  const navigateRef = useRef(null);
  navigateRef.current = useNavigate();
  const canvasRef = useRef(null);
  const apiRef = useRef(null);
  const labRef = useRef(null);
  const meRef = useRef(null);
  // the Contact wall's panel: the scene writes its transform straight to the element every frame
  const cwRef = useRef(null);
  const cwLastRef = useRef({ el: null, transform: "", opacity: "" });
  const progressRef = useRef("");
  const cwLayoutRef = useRef("wide");
  const [cwLayout, setCwLayout] = useState("wide");
  // the panel's carving mask (it can be painted before the scene exists, so the latest one is kept for it)
  const cwCarveRef = useRef(null);
  const [cwCarved, setCwCarved] = useState(false);
  const onCarve = useCallback((canvas, layout) => {
    cwCarveRef.current = { canvas, layout };
    if (apiRef.current?.setContactCarve?.(canvas, layout)) setCwCarved(true);
  }, []);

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
  const [navOpen, setNavOpen] = useState(false); // collapsed top nav: room list dropdown
  const menuRef = useRef(null);
  // Gallery vault: the keypad (null = closed, else the digits typed so far), a wrong-code flash, the reel
  const [vaultCode, setVaultCode] = useState(null);
  const [vaultWrong, setVaultWrong] = useState(false);
  const [reel, setReel] = useState(false);
  const [reelErr, setReelErr] = useState(false);
  // Gallery walk: null | { n, stop, stops, kind, at, progress, detail: null | { i, title, film, artist, caption } }
  const [gal, setGal] = useState(null);
  const [galList, setGalList] = useState(false); // the Gallery's list view (over the walk)
  const [galRotate, setGalRotate] = useState(false); // "turn your phone sideways" hint
  const walking = !!gal, galLit = gal?.phase === "lit";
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
    // the Vision Division loading screen (utils/splash): already up on a fresh page load, brought back when arriving
    // here from another page; it stays until every asset has loaded and every room has been pre-drawn
    showSplash();
    try {
      api = createBuildingScene(canvasRef.current, {
        assetBase: ASSET_BASE,
        imgBase: IMG_BASE,
        fontsReady: ensureFonts(),
        startRoom: window.location.hash.replace("#", ""),
        debug: params.has("debug"),
        socials: CONTACT_INFO.socials,
        on: {
          ready: () => { setReady(true); finishSplash(() => setCounted(true)); },
          // textures, the astronaut's model + animations and fonts downloaded, then every room pre-drawn: 0..1
          load: (p) => setSplashWork(p),
          // (called every frame at Contact: the element is only touched when something changed, so a settled
          // camera doesn't restyle it 60 times a second)
          contactWall: (transform, opacity, layout) => {
            const el = cwRef.current;
            if (!el) return;
            const on = !!transform && opacity > 0;
            const op = on ? String(opacity) : "0";
            const last = cwLastRef.current;
            if (last.el !== el) { last.el = el; last.transform = ""; last.opacity = ""; }
            if (on && transform !== last.transform) { el.style.transform = transform; last.transform = transform; }
            if (op !== last.opacity) {
              el.style.opacity = op;
              last.opacity = op;
              el.classList.toggle("is-on", on && opacity > 0.6);
              el.classList.toggle("is-shown", on);
            }
            if (layout && layout !== cwLayoutRef.current) { cwLayoutRef.current = layout; setCwLayout(layout); }
          },
          active: (i) => {
            setActive(i);
            const z = apiRef.current?.zones[i];
            // keep react-router's history state intact
            if (z) window.history.replaceState(window.history.state, "", `#${z.id}`);
          },
          progress: (p) => {
            const left = `${(p * 100).toFixed(2)}%`;
            if (meRef.current && left !== progressRef.current) { meRef.current.style.left = left; progressRef.current = left; }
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
          lightbox: (url, caption = "", mark = null) => setLightbox({ url, caption, mark }),
          vault: () => { setVaultWrong(false); setVaultCode(""); },
          vaultOpened: () => { setReelErr(false); setReel(true); },
          gallery: (g) => setGal(g),
          toast: (title, text = "") => setToast({ title, text, id: Date.now() }),
          enterSet: () => navigateRef.current(THEATRE_PATH),
          // the studio is a static page in public/, so it is a full page load rather than a router route
          studio: () => window.location.assign(STUDIO_URL),
          soul: () => setSoul(true),
        },
      });
    } catch (err) {
      // WebGL unavailable (acceleration off, blocklisted GPU, remote desktop…): show the static page instead
      console.error("3D landing unavailable:", err);
      setNoGL(true);
      hideSplash();
      return undefined;
    }
    apiRef.current = api;
    beginSplashWork();
    setZones(api.zones);
    if (cwCarveRef.current && api.setContactCarve(cwCarveRef.current.canvas, cwCarveRef.current.layout)) setCwCarved(true);
    // the Gallery's BTS images come from the published films; it shows the bundled stills until (unless) they arrive
    let live = true;
    loadGalleryImages().then((list) => { if (live && list.length) apiRef.current?.setGallery(list); });
    if (api.startZone > 0) {
      // coming back from the set: the scene skips the galaxy intro and lands in that room
      setActive(api.startZone);
      setInstant(true);
      setEntered(true);
    }
    const lit = requestAnimationFrame(() => requestAnimationFrame(() => setLit(true)));
    return () => {
      live = false;
      cancelAnimationFrame(lit);
      apiRef.current?.dispose();
      apiRef.current = null;
    };
  }, []);


  // on touch a swipe walks the building (buildingScene.js): keep the browser's pull-to-refresh and rubber-band
  // bounce out of the swipes that start on the panels over the canvas (the canvas itself is touch-action: none)
  useEffect(() => {
    const els = [document.documentElement, document.body];
    const prev = els.map((el) => el.style.overscrollBehavior);
    els.forEach((el) => { el.style.overscrollBehavior = "none"; });
    return () => els.forEach((el, i) => { el.style.overscrollBehavior = prev[i]; });
  }, []);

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

  // the vault keypad: a right code closes it (the door swings open, then the reel plays); a wrong one flashes and clears
  const submitVault = useCallback((code) => {
    if (code.length !== VAULT_DIGITS) return;
    if (apiRef.current?.tryVault(code)) { setVaultCode(null); return; }
    setVaultWrong(true);
    setVaultCode("");
  }, []);
  const pressVault = useCallback((key) => {
    if (key === "clear") { setVaultCode(""); return; }
    if (key === "back") { setVaultCode((c) => (c ? c.slice(0, -1) : c)); return; }
    if (key === "enter") { submitVault(vaultCode || ""); return; }
    setVaultWrong(false);
    setVaultCode((c) => (c !== null && c.length < VAULT_DIGITS ? c + key : c));
  }, [submitVault, vaultCode]);
  const padOpen = vaultCode !== null;
  useEffect(() => {
    if (!padOpen) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") setVaultCode(null);
      else if (/^[0-9]$/.test(e.key)) pressVault(e.key);
      else if (e.key === "Backspace") pressVault("back");
      else if (e.key === "Enter") { e.preventDefault(); pressVault("enter"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [padOpen, pressVault]);
  useEffect(() => {
    if (!reel) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setReel(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reel]);

  // lightbox, vault keypad and reel block walking input; the lightbox closes on Escape
  useEffect(() => {
    apiRef.current?.setModal(!!lightbox || padOpen || reel || (galList && walking));
  }, [lightbox, padOpen, reel, galList, walking]);

  // the Gallery always opens on the walk (the list view is only ever opened by its button); leaving closes both
  useEffect(() => {
    if (!walking) { setGalList(false); setGalRotate(false); }
  }, [walking]);
  useEffect(() => {
    if (!galList || !walking) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setGalList(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [galList, walking]);
  // a phone held upright: once the room is lit, a 3 s hint to turn it (once a visit; gone on turning it or a tap)
  useEffect(() => {
    if (!galLit || galList) return undefined;
    const upright = () => window.innerWidth < window.innerHeight && window.innerWidth < 760;
    let seen = false;
    try { seen = !!sessionStorage.getItem(ROTATE_KEY); } catch { /* no storage: show it */ }
    if (seen || !window.matchMedia?.("(pointer: coarse)").matches || !upright()) return undefined;
    try { sessionStorage.setItem(ROTATE_KEY, "1"); } catch { /* ignore */ }
    const show = setTimeout(() => setGalRotate(true), 450);
    const hide = setTimeout(() => setGalRotate(false), 3450);
    const onResize = () => { if (!upright()) setGalRotate(false); };
    window.addEventListener("resize", onResize);
    return () => { clearTimeout(show); clearTimeout(hide); window.removeEventListener("resize", onResize); setGalRotate(false); };
  }, [galLit, galList]);
  useEffect(() => {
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

  // the room menu closes on Escape or a press outside it
  useEffect(() => {
    if (!navOpen) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setNavOpen(false); };
    const onDown = (e) => { if (!menuRef.current?.contains(e.target)) setNavOpen(false); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [navOpen]);

  const enter = useCallback(() => {
    if (!ready || !counted || entered) return;
    apiRef.current?.enter();
    setEntered(true);
  }, [ready, counted, entered]);

  const go = (i) => (soul ? leaveSoul(i) : apiRef.current?.goTo(i));
  // top nav: cut straight to the room, no walk
  const jump = (i) => {
    setNavOpen(false);
    if (soul) leaveSoul(i);
    else apiRef.current?.jumpTo(i);
  };
  // bottom track: always walk / run the whole way (a dot = that room, the line = any point on it)
  const walk = (i) => (soul ? leaveSoul(i) : apiRef.current?.walkTo(i));
  const walkToPoint = (e) => {
    if (soul) return;
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width > 0) apiRef.current?.walkToPct((e.clientX - r.left) / r.width);
  };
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
        <span className="vdb-hint vdb-mono">
          <span className="vdb-for-mouse">Click</span><span className="vdb-for-touch">Tap</span> anywhere to enter
        </span>
      </button>

      <div className={`vdb-ui${entered ? " is-in" : ""}${instant ? " is-instant" : ""}`}>
        {/* Contact: the get-in-touch panel, pinned onto the wall by the scene */}
        <ContactWall ref={cwRef} layout={cwLayout} carved={cwCarved} onCarve={onCarve} />

        <header className="vdb-head">
          <button type="button" className="vdb-logo vdb-display" onClick={() => jump(0)}>
            Vision Division<small className="vdb-mono">Studios · Music video production</small>
          </button>
          <div className="vdb-right">
            <div className={`vdb-menu${navOpen ? " is-open" : ""}`} ref={menuRef}>
              <button type="button" className="vdb-pill vdb-mono vdb-menu-btn" aria-expanded={navOpen} aria-controls="vdb-rooms"
                aria-label={`Rooms menu, current room: ${zones[active]?.name || ""}`} onClick={() => setNavOpen((v) => !v)}>
                <span>{zones[active]?.name || "Rooms"}</span>
                <span className="vdb-menu-ico" aria-hidden="true" />
              </button>
              <nav id="vdb-rooms" className="vdb-nav vdb-mono" aria-label="Rooms" hidden={!navOpen}>
                {zones.map((z, i) => (
                  <button type="button" key={z.id} className={`vdb-mono${i === active ? " is-on" : ""}`}
                    aria-current={i === active ? "location" : undefined} onClick={() => jump(i)}>
                    <b>{pad(i + 1)}</b> {z.name}
                  </button>
                ))}
              </nav>
            </div>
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
          <section className={`vdb-sec${secIn && !hall && !gal ? " is-in" : ""}${zone.contact ? " is-contact" : ""}`} aria-live="polite" aria-hidden={!!hall || !!gal}>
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
                <button type="button" className="vdb-pill is-solid vdb-mono" onClick={() => apiRef.current?.enterSet()}>Enter the theatre →</button>
              </div>
            )}
            {zone.gallery && (
              <div className="vdb-row">
                <button type="button" className="vdb-pill is-solid vdb-mono" tabIndex={gal ? -1 : 0} onClick={() => apiRef.current?.galleryEnter()}>Walk the gallery →</button>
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
          <div className="vdb-k vdb-mono">05 · Our story — the crew lounge</div>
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
                : hall?.corridor ? (
                  <>
                    <span className="vdb-for-mouse">Scroll, use the arrow keys or hold on the floor</span>
                    <span className="vdb-for-touch">Swipe up or hold on the floor</span>
                    {" to walk down the corridor at your own pace. "}
                    <span className="vdb-for-mouse">Click</span><span className="vdb-for-touch">Tap</span>
                    {" a photo to look closer; keep going through the doorway at the end to reach the lounge."}
                  </>
                )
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

        {/* Gallery walk: where you are round the room, and a frame's card once you fly up to it */}
        <div className={`vdb-gal${gal && gal.phase !== "boot" ? " is-on" : ""}`} aria-hidden={!gal}>
          {gal && (
            <>
              <div className="vdb-gal-where vdb-mono">
                {/* the minimap: the rotunda from above (doorway at the bottom), the stops on the wall (click one to
                    walk there), the part of the loop walked so far, and an arrow for where you stand and look */}
                <svg className="vdb-gal-map" viewBox="0 0 60 60" aria-hidden="true">
                  <path className="vdb-gal-map-wall" d={PLAN_WALL} pathLength="100" />
                  <path className="vdb-gal-map-done" d={PLAN_WALL} pathLength="100" style={{ strokeDashoffset: `${(1 - gal.progress) * 100}` }} />
                  <circle className="vdb-gal-map-oc" cx="30" cy="30" r="4" />
                  {gal.plan?.map(([k, a], i) => (
                    <circle key={i} className={`vdb-gal-map-stop is-${k}${i === gal.stop ? " is-on" : ""}`}
                      cx={(30 + 17.5 * Math.sin(a)).toFixed(2)} cy={(30 + 17.5 * Math.cos(a)).toFixed(2)} r={k === "f" ? 1.6 : 2.3}
                      onClick={() => apiRef.current?.galleryGo(i)} />
                  ))}
                  {gal.me && (
                    <g transform={`translate(${gal.me[0]} ${gal.me[1]}) rotate(${gal.me[2]})`}>
                      <path className="vdb-gal-map-cone" d="M0 0 L-6 -11 A12.5 12.5 0 0 1 6 -11 Z" />
                      <path className="vdb-gal-map-me" d="M0 -3.6 L2.8 2.6 L0 1.3 L-2.8 2.6 Z" />
                    </g>
                  )}
                </svg>
                <span aria-live="polite">
                  {gal.kind === "frame" ? <><b>{pad(gal.at + 1)}</b> / {pad(gal.n)}</> : gal.kind === "vault" ? "The vault" : "The Studio"}
                </span>
              </div>
              {/* the vault code, collected digit by digit as the frames that hide one are looked at up close */}
              {gal.code && (() => {
                const found = gal.code.filter((d) => d !== null).length, done = found === gal.code.length;
                return (
                  <div className={`vdb-gal-code vdb-mono${done ? " is-done" : ""}`}>
                    <span className="vdb-gal-code-k">Vault code</span>
                    <span className="vdb-gal-code-slots" aria-hidden="true">
                      {gal.code.map((d, i) => (
                        // (the key changes when a digit is found, so its slot remounts and plays the reveal)
                        <i key={d === null ? `e${i}` : `f${i}`} className={d === null ? "" : "is-found"}>{d ?? ""}</i>
                      ))}
                    </span>
                    <span className="vdb-sr" aria-live="polite">
                      {done ? `Vault code complete: ${gal.code.join(" ")}` : `Vault code: ${found} of ${gal.code.length} digits found`}
                    </span>
                    {gal.vaultOpen ? <span className="vdb-gal-code-s">Vault open</span>
                      : done && gal.kind !== "vault" && gal.detail?.kind !== "vault" ? (
                        <button type="button" className="vdb-gal-code-go" onClick={() => apiRef.current?.galleryVault()}>To the vault →</button>
                      ) : <span className="vdb-gal-code-s">{done ? "Code complete" : `${found} / ${gal.code.length} found`}</span>}
                  </div>
                );
              })()}
              <div className="vdb-gal-hint vdb-mono" aria-hidden="true">
                {gal.detail ? "← → previous / next · Esc to step back" : (
                  <>
                    <span className="vdb-for-mouse">Scroll to walk the room · Click a frame</span>
                    <span className="vdb-for-touch">Swipe up to walk the room · Tap a frame</span>
                  </>
                )}
              </div>
              <div className="vdb-gal-acts">
                <button type="button" className="vdb-pill vdb-mono" aria-pressed={galList} onClick={() => setGalList(true)}>List view</button>
                <button type="button" className="vdb-pill vdb-mono vdb-gal-leave" onClick={() => apiRef.current?.galleryLeave()}>Leave the gallery</button>
              </div>
            </>
          )}
        </div>

        {/* Gallery, first walk of a visit: the plan loader while the frames' images come in, then the room powers up
            (the dark layer lifts while the emitters on the rail switch on one by one) */}
        <div className={`vdb-gdark${gal?.phase === "boot" ? " is-boot" : gal?.phase === "intro" ? " is-intro" : ""}`} aria-hidden="true">
          {gal?.phase === "intro" && <span className="vdb-gdark-k vdb-mono">Emitters online</span>}
        </div>
        <div className={`vdb-gload${gal?.phase === "boot" ? " is-on" : ""}`} role="status" aria-hidden={gal?.phase !== "boot"}>
          {gal && (
            <>
              <svg className="vdb-gload-plan" viewBox="0 0 60 60" aria-hidden="true">
                <circle className="vdb-gload-grid" cx="30" cy="30" r="26" />
                <path className="vdb-gload-ghost" d={PLAN_WALL} pathLength="100" />
                <path className="vdb-gload-line" d={PLAN_WALL} pathLength="100" style={{ strokeDashoffset: `${(1 - Math.max(0.06, gal.ready)) * 100}` }} />
                {gal.plan?.map(([k, a], i) => (
                  <circle key={i} className={`vdb-gload-dot${i / gal.plan.length < gal.ready ? " is-on" : ""}`}
                    cx={(30 + 17.5 * Math.sin(a)).toFixed(2)} cy={(30 + 17.5 * Math.cos(a)).toFixed(2)} r={k === "f" ? 0.9 : 1.4} />
                ))}
                <circle className="vdb-gload-oc" cx="30" cy="30" r="3" />
              </svg>
              <span className="vdb-gload-name vdb-display">The Gallery</span>
              <span className="vdb-gload-k vdb-mono">Initialising the rotunda · {Math.round(gal.ready * 100)}%</span>
            </>
          )}
        </div>

        {/* Gallery list view: every frame as a grid (opened with the walk's List view button) */}
        <section className={`vdb-glist${galList && gal ? " is-on" : ""}`} aria-label="Gallery, list view" aria-hidden={!(galList && gal)}>
          {galList && gal && (
            <>
              <header className="vdb-glist-head">
                <div>
                  <div className="vdb-k vdb-mono">06 · Gallery · {pad(gal.n)} frames</div>
                  <h2 className="vdb-display">From the <em>floor.</em></h2>
                </div>
                <div className="vdb-row">
                  <button type="button" className="vdb-pill is-solid vdb-mono" onClick={() => setGalList(false)}>Walk the room</button>
                  <button type="button" className="vdb-pill vdb-mono" onClick={() => { setGalList(false); apiRef.current?.galleryLeave(); }}>Leave the gallery</button>
                </div>
              </header>
              <ul className="vdb-glist-grid">
                {(apiRef.current?.galleryItems() || []).map((it) => (
                  <li key={it.i}>
                    <button type="button" className="vdb-glist-item" onClick={() => { setGalList(false); apiRef.current?.galleryOpen(it.i); }}>
                      <span className="vdb-glist-thumb">{it.url && <img src={it.url} alt="" loading="lazy" decoding="async" />}</span>
                      <span className="vdb-glist-no vdb-mono">No. {pad(it.i + 1)}</span>
                      <span className="vdb-glist-title">{it.title}</span>
                      {it.film && <span className="vdb-glist-film vdb-mono">{it.film}</span>}
                    </button>
                  </li>
                ))}
                <li>
                  <button type="button" className="vdb-glist-item is-room" onClick={() => { setGalList(false); apiRef.current?.galleryVault(); }}>
                    <span className="vdb-glist-thumb"><b className="vdb-mono">{gal.vaultOpen ? "Open" : "Sealed"}</b></span>
                    <span className="vdb-glist-no vdb-mono">Four frames · four digits</span>
                    <span className="vdb-glist-title">The vault</span>
                  </button>
                </li>
                <li>
                  <button type="button" className="vdb-glist-item is-room" onClick={() => { setGalList(false); apiRef.current?.galleryStudio(); }}>
                    <span className="vdb-glist-thumb"><b className="vdb-mono">On air</b></span>
                    <span className="vdb-glist-no vdb-mono">Next room</span>
                    <span className="vdb-glist-title">The Studio</span>
                  </button>
                </li>
              </ul>
            </>
          )}
        </section>

        {/* Gallery on a phone held upright: a short hint to turn it */}
        {galRotate && (
          <button type="button" className="vdb-grot" onClick={() => setGalRotate(false)}>
            <svg viewBox="0 0 80 80" width="76" height="76" aria-hidden="true">
              <g className="vdb-grot-phone"><rect x="27" y="12" width="26" height="56" rx="5" /><line x1="36" y1="61" x2="44" y2="61" /></g>
            </svg>
            <span className="vdb-grot-t vdb-display">Turn your phone sideways</span>
            <span className="vdb-mono">The rotunda opens wider in landscape</span>
          </button>
        )}
        <aside className={`vdb-gal-card${gal?.detail ? " is-on" : ""}`} aria-label={gal?.detail?.kind === "vault" ? "The vault" : gal?.detail?.kind === "studio" ? "The Studio" : "Frame details"} aria-hidden={!gal?.detail}>
          {gal?.detail?.kind === "vault" && (() => {
            // the vault is its own stop in the card sequence: the code so far and the way in
            const found = gal.code ? gal.code.filter((d) => d !== null).length : 0, len = gal.code?.length || 4, done = found === len;
            return (
              <>
                <button type="button" className="vdb-gal-x" aria-label="Close" onClick={() => apiRef.current?.galleryClose()}>×</button>
                <div className="vdb-k vdb-mono">Sealed · Exclusive</div>
                <h3 className="vdb-display">The vault</h3>
                <p className="vdb-gal-vtxt">
                  {gal.vaultOpen ? "The vault is open. The unreleased reel is inside."
                    : done ? "You have the full code. Enter it on the keypad to open the vault."
                      : `An unreleased reel is locked inside. Four frames in this room each hide one digit of the code; look at them up close to collect it. ${found} of ${len} found so far.`}
                </p>
                {gal.code && (
                  <div className="vdb-gal-code-slots vdb-gal-vslots vdb-mono" aria-label={`Code: ${gal.code.map((d) => d ?? "blank").join(" ")}`}>
                    {gal.code.map((d, i) => <i key={i} className={d === null ? "" : "is-found"}>{d ?? ""}</i>)}
                  </div>
                )}
                <div className="vdb-row">
                  <button type="button" className="vdb-pill is-solid vdb-mono" onClick={() => apiRef.current?.galleryVaultUse()}>
                    {gal.vaultOpen ? "Play the reel" : "Enter the code"}
                  </button>
                </div>
                <div className="vdb-gal-nav vdb-mono">
                  <button type="button" onClick={() => apiRef.current?.galleryStep(-1)}>← Previous</button>
                  <button type="button" onClick={() => apiRef.current?.galleryStep(1)}>Next →</button>
                </div>
              </>
            );
          })()}
          {gal?.detail?.kind === "studio" && (
            // the Studio door is the last stop in the card sequence: a way into the studio experience
            <>
              <button type="button" className="vdb-gal-x" aria-label="Close" onClick={() => apiRef.current?.galleryClose()}>×</button>
              <div className="vdb-k vdb-mono">On air · Interactive</div>
              <h3 className="vdb-display">The Studio</h3>
              <p className="vdb-gal-vtxt">Step through the door and try a shoot yourself.</p>
              <div className="vdb-row">
                <button type="button" className="vdb-pill is-solid vdb-mono" onClick={() => apiRef.current?.galleryStudio()}>Enter the studio</button>
              </div>
              <div className="vdb-gal-nav vdb-mono">
                <button type="button" onClick={() => apiRef.current?.galleryStep(-1)}>← Previous</button>
                <button type="button" onClick={() => apiRef.current?.galleryStep(1)}>Next →</button>
              </div>
            </>
          )}
          {gal?.detail?.kind === "frame" && (
            <>
              <button type="button" className="vdb-gal-x" aria-label="Close" onClick={() => apiRef.current?.galleryClose()}>×</button>
              <div className="vdb-k vdb-mono">No. {pad(gal.detail.i + 1)} of {pad(gal.n)}</div>
              <h3 className="vdb-display">{gal.detail.title}</h3>
              <dl className="vdb-mono">
                {gal.detail.film && <><dt>Film</dt><dd>{gal.detail.film}</dd></>}
                {gal.detail.artist && <><dt>Artist</dt><dd>{gal.detail.artist}</dd></>}
                <dt>Frame</dt><dd>Behind the scenes</dd>
                {gal.detail.caption && gal.detail.caption !== gal.detail.title && <><dt>Note</dt><dd>{gal.detail.caption}</dd></>}
              </dl>
              <div className="vdb-row">
                <button type="button" className="vdb-pill is-solid vdb-mono" onClick={() => apiRef.current?.galleryFull()}>Full screen</button>
              </div>
              <div className="vdb-gal-nav vdb-mono">
                <button type="button" onClick={() => apiRef.current?.galleryStep(-1)}>← Previous</button>
                <button type="button" onClick={() => apiRef.current?.galleryStep(1)}>Next →</button>
              </div>
            </>
          )}
        </aside>

        <div className={`vdb-foot vdb-mono${gal ? " is-hidden" : ""}`}>
          <span><b>{pad(active + 1)}</b> / {pad(zones.length || 7)} · {zones[active]?.name}</span>
          {/* the walking path: click a dot to walk to that room, or anywhere on the line to walk there and stay */}
          <div className="vdb-track" onClick={walkToPoint} title="Walk here">
            {zones.map((z, i) => (
              <i key={z.id} role="button" tabIndex={0} aria-label={`Walk to ${z.name}`} title={z.name}
                className={i === active ? "is-on" : ""} style={{ left: `${(z.at * 100).toFixed(2)}%` }}
                onClick={(e) => { e.stopPropagation(); walk(i); }}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); walk(i); } }} />
            ))}
            <u ref={meRef} />
          </div>
          <span aria-hidden="true" />
        </div>

        <div className={`vdb-hint-c vdb-mono${hintGone || hall || gal ? " is-gone" : ""}`} aria-hidden={hintGone || !!hall || !!gal}>
          {/* touch has no wheel: a swipe up / down scrolls instead, and holding beside him leads him (buildingScene.js) */}
          <span className="vdb-for-mouse">Scroll to walk · scroll fast to run · hold &amp; point to lead him</span>
          <span className="vdb-for-touch">Swipe up to walk · hold to lead him</span>
        </div>
      </div>

      <div ref={labRef} className="vdb-lab vdb-mono" />

      <div className={`vdb-lb${lightbox ? " is-on" : ""}`} onClick={(e) => { if (e.target === e.currentTarget) setLightbox(null); }}>
        {lightbox && (
          <figure className="vdb-lb-fig">
            <div className="vdb-lb-img">
              <img src={lightbox.url} alt={lightbox.caption || "Still from a Vision Division shoot"} />
              {/* a vault digit, stamped faintly into one corner of the frame like a timecode burn-in */}
              {lightbox.mark && (
                <span className={`vdb-lb-mark vdb-mono is-${lightbox.mark.corner}`}
                  aria-label={`Vault code, digit ${lightbox.mark.n} of ${lightbox.mark.of}: ${lightbox.mark.d}`}>
                  {lightbox.mark.n}/{lightbox.mark.of} · <b>{lightbox.mark.d}</b>
                </span>
              )}
            </div>
            {lightbox.caption && <figcaption className="vdb-mono">{lightbox.caption}</figcaption>}
          </figure>
        )}
        <button type="button" className="vdb-pill vdb-mono" onClick={() => setLightbox(null)}>Close</button>
      </div>

      {/* Gallery vault: the keypad */}
      {padOpen && (
        <div className="vdb-vault" role="dialog" aria-modal="true" aria-labelledby="vdb-vault-t"
          onClick={(e) => { if (e.target === e.currentTarget) setVaultCode(null); }}>
          <div className={`vdb-vault-pad${vaultWrong ? " is-wrong" : ""}`}>
            <div id="vdb-vault-t" className="vdb-k vdb-mono">The vault</div>
            <p className="vdb-vault-hint">Four frames in the gallery each hide one digit. Look closer.</p>
            <div className="vdb-vault-read vdb-mono" aria-live="polite">
              {Array.from({ length: VAULT_DIGITS }, (_, i) => <span key={i}>{vaultCode[i] ?? "_"}</span>)}
              <span className="vdb-sr">{vaultWrong ? "Wrong code." : `${vaultCode.length} of ${VAULT_DIGITS} digits entered`}</span>
            </div>
            <div className="vdb-vault-keys">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", "clear", "0", "enter"].map((k) => (
                <button type="button" key={k} className={`vdb-mono${k === "enter" ? " is-go" : ""}`}
                  disabled={k === "enter" && vaultCode.length !== VAULT_DIGITS} onClick={() => pressVault(k)}
                  aria-label={k === "clear" ? "Clear" : k === "enter" ? "Open the vault" : k}>
                  {k === "clear" ? "C" : k === "enter" ? "↵" : k}
                </button>
              ))}
            </div>
            <p className="vdb-vault-msg vdb-mono" aria-hidden="true">{vaultWrong ? "Wrong code" : " "}</p>
            <button type="button" className="vdb-pill vdb-mono" onClick={() => setVaultCode(null)}>Close</button>
          </div>
        </div>
      )}

      {/* Gallery vault: the reel inside */}
      {reel && (
        <div className="vdb-reel" role="dialog" aria-modal="true" aria-label="Exclusive unreleased reel">
          <div className="vdb-k vdb-mono">From the vault · unreleased</div>
          {reelErr ? (
            <p className="vdb-reel-err">The reel is still in the edit. Check back soon.</p>
          ) : (
            // AV1 WebM first, H.264 MP4 for devices without AV1 decode; a failed source fires its own error,
            // so the last one (both unplayable) shows the fallback message
            // eslint-disable-next-line jsx-a11y/media-has-caption
            <video controls autoPlay playsInline>
              <source src={`${VAULT_REEL}.webm`} type='video/webm; codecs="av01.0.05M.08"' />
              <source src={`${VAULT_REEL}.mp4`} type="video/mp4" onError={() => setReelErr(true)} />
            </video>
          )}
          <button type="button" className="vdb-pill vdb-mono" onClick={() => setReel(false)}>Close the vault</button>
        </div>
      )}

      <div className={`vdb-fade${fade ? " is-on" : ""}`} />
    </div>
  );
}
