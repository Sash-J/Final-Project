import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { createTheatreScene } from "./theatreScene";
import { ensureFonts } from "../landing/fonts";
import { showcaseService, mediaUrl } from "../../services/showcaseService";
import { SAMPLE_FILMS } from "./templates";
import { youTubeId, youTubeEmbed } from "./youtube";
import "./Theatre.css";

// a film in an ordinary player: YouTube's own embed, or a <video>
function FlatPlayer({ film, autoPlay = false }) {
  const yt = youTubeId(film.video_url);
  if (yt) {
    return (
      <iframe
        className="vdt-yt-embed"
        src={youTubeEmbed(yt, { autoplay: autoPlay })}
        title={film.title}
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
        allowFullScreen
        loading={autoPlay ? undefined : "lazy"}
      />
    );
  }
  return <video src={film.video_url} poster={film.poster_url || undefined} controls autoPlay={autoPlay} preload="metadata" playsInline />;
}

const BUILDING_URL = "/#projects"; // full load: the building lands straight in Our Projects
const pad = (n) => String(n).padStart(2, "0");
const clock = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}` : "0:00");
const isTyping = (el) => el && (el.closest("button, a, input, textarea, select, [role='slider']") || el.isContentEditable);

export default function Theatre() {
  const [params] = useSearchParams();
  const canvasRef = useRef(null);
  const apiRef = useRef(null);
  const hideTimer = useRef(0);

  const [films, setFilms] = useState(null); // null while loading the list
  const [ready, setReady] = useState(false);
  const [noGL, setNoGL] = useState(false);
  const [index, setIndex] = useState(0);
  const [st, setSt] = useState({ mode: "remote", paused: true, time: 0, duration: 0, muted: false, loading: false });
  const [chrome, setChrome] = useState(true); // playback controls visible
  const [flat, setFlat] = useState(null); // a film whose host blocks WebGL playback: shown in a plain player

  // published films, or the default line-up (templates.js) until admins add some
  useEffect(() => {
    let live = true;
    showcaseService
      .list()
      .then((rows) => {
        const real = (rows || [])
          .filter((f) => f.video_url)
          .map((f) => ({ ...f, video_url: mediaUrl(f.video_url), poster_url: mediaUrl(f.poster_url) }));
        if (live) setFilms(real.length ? real : SAMPLE_FILMS);
      })
      .catch(() => live && setFilms(SAMPLE_FILMS));
    return () => {
      live = false;
    };
  }, []);

  // mount the scene once the list is in
  useEffect(() => {
    if (!films) return undefined;
    const wanted = params.get("film");
    const start = Math.max(0, films.findIndex((f) => f.slug && f.slug === wanted));
    let api;
    try {
      api = createTheatreScene(canvasRef.current, {
        films,
        startIndex: start,
        fontsReady: ensureFonts(),
        debug: params.has("debug"),
        on: {
          ready: () => setReady(true),
          select: (i) => setIndex(i),
          state: (s) => {
            setIndex(s.index);
            setSt(s);
          },
          ended: () => {
            apiRef.current?.stop();
            apiRef.current?.select((apiRef.current.index + 1) % films.length);
          },
          videoError: (film) => setFlat(film),
        },
      });
    } catch (err) {
      console.error("Theatre unavailable:", err);
      setNoGL(true);
      return undefined;
    }
    apiRef.current = api;
    setIndex(start);
    return () => {
      api.dispose();
      apiRef.current = null;
    };
    // the scene is built once per film list; ?film= only picks the starting film
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [films]);

  const playing = st.mode === "playing";

  // while a film plays, the controls fade out after a few still seconds
  const wake = useCallback(() => {
    setChrome(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setChrome(false), 2800);
  }, []);
  useEffect(() => {
    if (!playing) {
      clearTimeout(hideTimer.current);
      setChrome(true);
      return undefined;
    }
    wake();
    window.addEventListener("pointermove", wake);
    return () => {
      window.removeEventListener("pointermove", wake);
      clearTimeout(hideTimer.current);
    };
  }, [playing, wake]);

  // keyboard: ← → browse, Space / Enter play-pause, ↑ ↓ volume, M mute, Esc back to the remote
  useEffect(() => {
    const onKey = (e) => {
      const api = apiRef.current;
      if (!api || flat || isTyping(e.target)) return;
      if (e.key === "ArrowLeft") api.prev();
      else if (e.key === "ArrowRight") api.next();
      else if (e.key === " " || e.key === "Enter" || e.key === "k") (api.mode === "playing" ? api.toggle() : api.play());
      else if (e.key === "Escape") api.stop();
      else if (e.key === "m") api.setMuted(!st.muted);
      else if (e.key === "ArrowUp" && api.mode === "playing") api.setVolume((st.volume ?? 1) + 0.1);
      else if (e.key === "ArrowDown" && api.mode === "playing") api.setVolume((st.volume ?? 1) - 0.1);
      else return;
      e.preventDefault();
      if (api.mode === "playing") wake();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flat, st.muted, st.volume, wake]);

  const closeFlat = () => setFlat(null);
  useEffect(() => {
    if (!flat) return undefined;
    const onKey = (e) => e.key === "Escape" && setFlat(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flat]);

  const film = films?.[index];
  const vol = st.volume ?? 1;
  const setVolume = (v) => apiRef.current?.setVolume(v);
  const seek = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    apiRef.current?.seek((e.clientX - r.left) / r.width);
  };
  const seekKey = (e) => {
    if (!st.duration) return;
    const step = e.key === "ArrowRight" ? 5 : e.key === "ArrowLeft" ? -5 : 0;
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    apiRef.current?.seek((st.time + step) / st.duration);
  };

  if (noGL) {
    return (
      <div className="vdt vdt-nogl">
        <header className="vdt-head">
          <a className="vdt-brand" href={BUILDING_URL}>Vision Division<small>The theatre</small></a>
        </header>
        <main className="vdt-nogl-list">
          <h1>Our projects</h1>
          <p>The 3D theatre needs WebGL, which this browser couldn&apos;t start. Here are the films instead.</p>
          {(films || []).map((f, i) => (
            <article key={f.slug || i}>
              <h2>{f.title}</h2>
              <p>{[f.artist, f.year].filter(Boolean).join(" · ")}</p>
              <FlatPlayer film={f} />
              {f.slug && <Link to={`/films/${f.slug}`}>Explore the project →</Link>}
            </article>
          ))}
        </main>
      </div>
    );
  }

  return (
    <div className={`vdt${playing ? " is-playing" : ""}${playing && !chrome ? " is-quiet" : ""}`}>
      <canvas ref={canvasRef} className="vdt-canvas" aria-label="A cinema seen from a seat in the middle row, a remote control in your hand" />

      <div className={`vdt-curtain${ready ? " is-up" : ""}`} aria-hidden={ready}>
        <span className="vdt-mono">Dimming the house lights…</span>
      </div>

      <header className="vdt-head">
        <a className="vdt-brand" href={BUILDING_URL}>
          Vision Division<small>The theatre · Our projects</small>
        </a>
        <a className="vdt-pill" href={BUILDING_URL}>← Back to the building</a>
      </header>

      {film && !playing && (
        <section className="vdt-now" aria-live="polite">
          <div className="vdt-mono vdt-k">
            {pad(index + 1)} / {pad(films.length)}
            {film.sample && " · sample reel"}
          </div>
          <h1>{film.title}</h1>
          <p className="vdt-by">{[film.artist, film.year].filter(Boolean).join(" · ")}</p>
          {film.logline && <p className="vdt-log">{film.logline}</p>}
          <div className="vdt-row">
            {film.slug && (
              <Link className="vdt-pill is-solid" to={`/films/${film.slug}`}>Explore the project →</Link>
            )}
          </div>
          <p className="vdt-hint vdt-mono">
            <span className="vdt-for-mouse">Use the remote in your hand · ← → to browse · Space to play</span>
            <span className="vdt-for-touch">Tap the remote in your hand to browse · tap the screen to play</span>
          </p>
          {/* the 3D remote's buttons, for keyboards and screen readers */}
          <div className="vdt-sr-remote" role="group" aria-label="Remote control">
            <button type="button" onClick={() => apiRef.current?.prev()}>Previous film</button>
            <button type="button" onClick={() => apiRef.current?.play()}>Play {film.title}</button>
            <button type="button" onClick={() => apiRef.current?.next()}>Next film</button>
          </div>
        </section>
      )}

      {film && playing && (
        <section className="vdt-bar" aria-label="Playback">
          <div className="vdt-bar-title">
            <b>{film.title}</b>
            <span>{film.artist}</span>
          </div>
          <div
            className="vdt-progress"
            role="slider"
            tabIndex={0}
            aria-label="Seek"
            aria-valuemin={0}
            aria-valuemax={Math.round(st.duration || 0)}
            aria-valuenow={Math.round(st.time || 0)}
            aria-valuetext={`${clock(st.time)} of ${clock(st.duration)}`}
            onClick={seek}
            onKeyDown={seekKey}
          >
            <i style={{ width: `${st.duration ? (st.time / st.duration) * 100 : 0}%` }} />
          </div>
          <div className="vdt-row">
            <span className="vdt-mono vdt-time">
              {st.loading ? "Loading…" : `${clock(st.time)} / ${clock(st.duration)}`}
            </span>
            <button type="button" className="vdt-pill" onClick={() => apiRef.current?.prev()} aria-label="Previous film">◀◀</button>
            <button type="button" className="vdt-pill is-solid" onClick={() => apiRef.current?.toggle()}>
              {st.paused ? "▶ Play" : "❚❚ Pause"}
            </button>
            <button type="button" className="vdt-pill" onClick={() => apiRef.current?.next()} aria-label="Next film">▶▶</button>
            {st.silent ? (
              <span className="vdt-mono vdt-time">No sound in this reel</span>
            ) : (
              <>
                <button type="button" className="vdt-pill" aria-label="Volume down" disabled={vol <= 0} onClick={() => setVolume(vol - 0.1)}>−</button>
                <span className="vdt-mono vdt-time vdt-vol" aria-live="polite">{st.muted ? "Muted" : `Vol ${Math.round(vol * 100)}%`}</span>
                <button type="button" className="vdt-pill" aria-label="Volume up" disabled={vol >= 1 && !st.muted} onClick={() => setVolume(vol + 0.1)}>+</button>
                <button type="button" className="vdt-pill" aria-pressed={st.muted} onClick={() => apiRef.current?.setMuted(!st.muted)}>
                  {st.muted ? "Sound on" : "Mute"}
                </button>
              </>
            )}
            <button type="button" className="vdt-pill" onClick={() => apiRef.current?.stop()}>Lights up</button>
            {film.slug && (
              <Link className="vdt-pill" to={`/films/${film.slug}`}>Explore the project →</Link>
            )}
          </div>
        </section>
      )}

      {flat && (
        <div className="vdt-flat" role="dialog" aria-modal="true" aria-label={`${flat.title}, playing`}>
          <FlatPlayer film={flat} autoPlay />
          {youTubeId(flat.video_url) ? (
            <p className="vdt-mono">
              YouTube couldn&apos;t play this on the curved screen.{" "}
              <a href={`https://www.youtube.com/watch?v=${youTubeId(flat.video_url)}`} target="_blank" rel="noopener noreferrer">Watch on YouTube ↗</a>
            </p>
          ) : (
            <p className="vdt-mono">This film&apos;s host doesn&apos;t allow it on the curved screen, so it&apos;s playing in a standard player.</p>
          )}
          <button type="button" className="vdt-pill" onClick={closeFlat}>Close</button>
        </div>
      )}
    </div>
  );
}
