// YouTube links in the showcase: id parsing, thumbnails, embeds and the IFrame Player API loader.
// YouTube video can't be drawn into WebGL (cross-origin iframe), so the theatre lays the player over its screen.

const ID = /^[A-Za-z0-9_-]{11}$/;

/** The 11-character video id from any common YouTube link, or null. */
export function youTubeId(url) {
  if (!url || typeof url !== "string") return null;
  let u;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^(www|m|music)\./, "");
  let id = null;
  if (host === "youtu.be") id = u.pathname.slice(1).split("/")[0];
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.pathname === "/watch") id = u.searchParams.get("v");
    else id = (u.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/?#]+)/) || [])[1];
  }
  return id && ID.test(id) ? id : null;
}

export const youTubeThumb = (id, size = "maxresdefault") => `https://i.ytimg.com/vi/${id}/${size}.jpg`;

/** Embed URL for a plain (non-API) iframe. */
export const youTubeEmbed = (id, { autoplay = false } = {}) =>
  `https://www.youtube-nocookie.com/embed/${id}?rel=0&playsinline=1&modestbranding=1${autoplay ? "&autoplay=1" : ""}`;

let apiPromise = null;
/** Loads https://www.youtube.com/iframe_api once; resolves with window.YT. */
export function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prev === "function") prev();
      resolve(window.YT);
    };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.async = true;
    s.onerror = () => {
      apiPromise = null;
      s.remove();
      reject(new Error("YouTube player failed to load"));
    };
    document.head.appendChild(s);
  });
  return apiPromise;
}
