import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { showcaseService, mediaUrl } from "../../services/showcaseService";
import { ensureFonts } from "../landing/fonts";
import { TEMPLATE_IDS } from "./templates";
import { youTubeId, youTubeEmbed, youTubeThumb } from "./youtube";
import "./FilmPage.css";

const pad = (n) => String(n).padStart(2, "0");

// Background loop has to start muted (browsers block autoplay with sound); a click turns the sound on.
function HeroVideo({ src, poster }) {
  const ref = useRef(null);
  const [muted, setMuted] = useState(true);
  const toggle = () => {
    const v = ref.current;
    if (!v) return;
    v.muted = !muted;
    if (!v.muted) {
      v.currentTime = 0;
      v.play().catch(() => {});
    }
    setMuted(v.muted);
  };
  return (
    <>
      <video ref={ref} className="vdf-hero-media" src={src} poster={poster} autoPlay muted loop playsInline aria-hidden="true" />
      <button type="button" className="vdf-btn vdf-sound" aria-pressed={!muted} onClick={toggle}>
        {muted ? "Sound on" : "Mute"}
      </button>
    </>
  );
}

function Lightbox({ item, onClose }) {
  const closeRef = useRef(null);
  useEffect(() => {
    if (!item) return undefined;
    closeRef.current?.focus();
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [item, onClose]);
  if (!item) return null;
  return (
    <div className="vdf-lb" role="dialog" aria-modal="true" aria-label={item.caption || "Image"} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <figure>
        <img src={item.src} alt={item.caption || ""} />
        {item.caption && <figcaption>{item.caption}</figcaption>}
      </figure>
      <button ref={closeRef} type="button" className="vdf-btn" onClick={onClose}>Close</button>
    </div>
  );
}

function Img({ src, caption, alt, onOpen, className = "" }) {
  const url = mediaUrl(src);
  return (
    <figure className={`vdf-fig ${className}`}>
      <button type="button" className="vdf-zoom" onClick={() => onOpen({ src: url, caption })} aria-label={`Enlarge${caption ? `: ${caption}` : " image"}`}>
        <img src={url} alt={caption || alt} loading="lazy" decoding="async" />
      </button>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}

function Credits({ items, template }) {
  if (template === "journal") {
    return (
      <table className="vdf-callsheet">
        <tbody>
          {items.map((r, i) => (
            <tr key={i}>
              <th scope="row">{r.role}</th>
              <td>{r.name}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return (
    <dl className="vdf-credits">
      {items.map((r, i) => (
        <div key={i}>
          <dt>{r.role}</dt>
          <dd>{r.name}</dd>
        </div>
      ))}
    </dl>
  );
}

function Block({ b, template, title, onOpen, log }) {
  switch (b.type) {
    case "heading":
      return template === "journal" ? (
        <h2 className="vdf-h">
          <span className="vdf-log">Log {pad(log)}</span>
          {b.text}
        </h2>
      ) : (
        <h2 className="vdf-h">{b.text}</h2>
      );
    case "paragraph":
      return b.text.split(/\n{2,}/).map((p, i) => <p key={i} className="vdf-p">{p}</p>);
    case "image":
      return <Img src={b.src} caption={b.caption} alt={`${title}, still`} onOpen={onOpen} className="vdf-image" />;
    case "video":
      return (
        <figure className="vdf-fig vdf-video">
          {youTubeId(b.src) ? (
            <iframe
              className="vdf-yt"
              src={youTubeEmbed(youTubeId(b.src))}
              title={b.caption || `${title}, video`}
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
              allowFullScreen
              loading="lazy"
            />
          ) : (
            <video src={mediaUrl(b.src)} controls preload="metadata" playsInline />
          )}
          {b.caption && <figcaption>{b.caption}</figcaption>}
        </figure>
      );
    case "quote":
      return (
        <blockquote className="vdf-quote">
          <p>{b.text}</p>
          {b.cite && <cite>{b.cite}</cite>}
        </blockquote>
      );
    case "gallery":
      return (
        <section className="vdf-gallery" aria-label={b.title || "Behind the scenes"}>
          {b.title && <h3 className="vdf-gallery-title">{b.title}</h3>}
          <div className="vdf-gallery-grid">
            {b.images.map((im, i) => (
              <Img key={i} src={im.src} caption={im.caption} alt={`${title}, behind the scenes ${i + 1}`} onOpen={onOpen}
                className={template === "journal" ? "vdf-frame" : ""} />
            ))}
          </div>
        </section>
      );
    case "credits":
      return (
        <section className="vdf-credits-wrap" aria-label="Credits">
          <h3 className="vdf-gallery-title">{template === "journal" ? "Call sheet" : "Credits"}</h3>
          <Credits items={b.items} template={template} />
        </section>
      );
    default:
      return null;
  }
}

function Body({ blocks, template, title, onOpen }) {
  let log = 0;
  return blocks.map((b, i) => {
    if (b.type === "heading") log += 1;
    return (
      <div key={i} className={`vdf-b vdf-b--${b.type}`}>
        <Block b={b} template={template} title={title} onOpen={onOpen} log={log} />
      </div>
    );
  });
}

export default function FilmPage() {
  const { slug } = useParams();
  const [film, setFilm] = useState(null);
  const [error, setError] = useState("");
  const [lightbox, setLightbox] = useState(null);
  const closeLightbox = useCallback(() => setLightbox(null), []);

  useEffect(() => {
    ensureFonts();
    let live = true;
    setFilm(null);
    setError("");
    showcaseService
      .get(slug)
      .then((f) => live && setFilm(f))
      .catch((e) => live && setError(e.message || "Film not found"));
    return () => {
      live = false;
    };
  }, [slug]);

  useEffect(() => {
    if (film) document.title = `${film.title}${film.artist ? ` · ${film.artist}` : ""} | Vision Division`;
  }, [film]);

  const nav = (
    <header className="vdf-nav">
      <a className="vdf-brand" href="/#projects">Vision Division<small>Our projects</small></a>
      <nav aria-label="Film">
        <Link className="vdf-btn" to={film?.slug ? `/theatre?film=${film.slug}` : "/theatre"}>← The theatre</Link>
        <a className="vdf-btn" href="/#projects">The building</a>
      </nav>
    </header>
  );

  if (error || !film) {
    return (
      <div className="vdf vdf--cinematic">
        {nav}
        <main className="vdf-empty" aria-busy={!error}>
          {error ? (
            <>
              <h1>That film isn&apos;t showing.</h1>
              <p>It may have moved or isn&apos;t published yet.</p>
              <Link className="vdf-btn is-solid" to="/theatre">Back to the theatre</Link>
            </>
          ) : (
            <p className="vdf-mono">Loading…</p>
          )}
        </main>
      </div>
    );
  }

  const template = TEMPLATE_IDS.includes(film.template) ? film.template : "cinematic";
  // a YouTube film can't be a muted background loop: its thumbnail stands in (the theatre plays it)
  const ytId = youTubeId(film.video_url);
  const poster = mediaUrl(film.poster_url) || (ytId ? youTubeThumb(ytId) : "");
  const video = ytId ? "" : mediaUrl(film.video_url);
  const blocks = film.blocks || [];
  const credits = blocks.filter((b) => b.type === "credits");
  const meta = [film.artist, film.year].filter(Boolean).join(" · ");
  const watch = film.video_url && (
    <Link className="vdf-btn is-solid" to={`/theatre?film=${film.slug}`}>▶ Watch in the theatre</Link>
  );

  return (
    <div className={`vdf vdf--${template}`}>
      {!film.published && <div className="vdf-draft" role="status">Draft preview: only admins can see this page.</div>}
      {nav}

      {template === "cinematic" && (
        <section className="vdf-hero">
          {video ? (
            <HeroVideo src={video} poster={poster || undefined} />
          ) : (
            poster && <img className="vdf-hero-media" src={poster} alt="" />
          )}
          <div className="vdf-hero-copy">
            <p className="vdf-mono">Our projects</p>
            <h1>{film.title}</h1>
            {meta && <p className="vdf-meta">{meta}</p>}
            {film.logline && <p className="vdf-logline">{film.logline}</p>}
            <div className="vdf-row">{watch}</div>
          </div>
        </section>
      )}

      {template === "editorial" && (
        <section className="vdf-hero">
          <div className="vdf-hero-copy">
            <p className="vdf-mono">Feature · {film.year || "Our projects"}</p>
            <h1>{film.title}</h1>
            {film.artist && <p className="vdf-meta">for {film.artist}</p>}
            {film.logline && <p className="vdf-logline">{film.logline}</p>}
          </div>
          {poster && <img className="vdf-hero-media" src={poster} alt={`${film.title} poster`} />}
        </section>
      )}

      {template === "journal" && (
        <section className="vdf-hero">
          <div className="vdf-slate vdf-mono" aria-label="Production details">
            <span>Production log</span>
            <span>{film.title}</span>
            {film.artist && <span>{film.artist}</span>}
            {film.year && <span>{film.year}</span>}
          </div>
          <div className="vdf-hero-grid">
            {poster && <img className="vdf-hero-media" src={poster} alt={`${film.title} poster`} />}
            <div className="vdf-hero-copy">
              <h1>{film.title}</h1>
              {film.logline && <p className="vdf-logline">{film.logline}</p>}
              <div className="vdf-row">{watch}</div>
            </div>
          </div>
        </section>
      )}

      {template === "editorial" ? (
        <div className="vdf-layout">
          <aside className="vdf-aside">
            <dl className="vdf-facts">
              {film.artist && (<div><dt>Artist</dt><dd>{film.artist}</dd></div>)}
              {film.year && (<div><dt>Year</dt><dd>{film.year}</dd></div>)}
            </dl>
            {credits.map((c, i) => <Credits key={i} items={c.items} template={template} />)}
            {watch}
          </aside>
          <article className="vdf-article">
            <Body blocks={blocks.filter((b) => b.type !== "credits")} template={template} title={film.title} onOpen={setLightbox} />
          </article>
        </div>
      ) : (
        <article className="vdf-article">
          <Body blocks={blocks} template={template} title={film.title} onOpen={setLightbox} />
        </article>
      )}

      <footer className="vdf-foot">
        <Link className="vdf-btn" to={`/theatre?film=${film.slug}`}>← Back to the theatre</Link>
        <a className="vdf-btn" href="/#projects">Back to the building</a>
      </footer>

      <Lightbox item={lightbox} onClose={closeLightbox} />
    </div>
  );
}
