import showcaseService, { mediaUrl } from "../../services/showcaseService";

// The Gallery's key behind-the-scenes images: every "BTS gallery" block of the published films first, then their
// single image blocks, without repeats. Resolves to [] when there are none or the showcase can't be reached
// (the gallery then keeps its bundled stills).
export const MAX_GALLERY_IMAGES = 20; // (the frames on the rotunda wall: galleryDome's GALLERY_MAX)
const MAX_FILMS = 12;

export function collectImages(films, max = MAX_GALLERY_IMAGES) {
  const seen = new Set();
  const out = [];
  const push = (src, caption, film) => {
    const url = mediaUrl(typeof src === "string" ? src.trim() : "");
    if (!url || seen.has(url) || out.length >= max) return;
    seen.add(url);
    const who = [film.title, film.artist].filter(Boolean).join(" · ");
    out.push({
      url,
      caption: caption || (who ? `Behind the scenes · ${who}` : ""),
      // (wall label + card: the image's own caption, else the film's title)
      title: caption || film.title || "Behind the scenes",
      film: film.title || "",
      artist: film.artist || "",
    });
  };
  const blocks = (f) => (Array.isArray(f?.blocks) ? f.blocks : []);
  films.forEach((f) => blocks(f).forEach((b) => {
    if (b?.type === "gallery" && Array.isArray(b.images)) b.images.forEach((im) => push(im?.src, im?.caption, f));
  }));
  films.forEach((f) => blocks(f).forEach((b) => { if (b?.type === "image") push(b.src, b.caption, f); }));
  return out;
}

export async function loadGalleryImages() {
  try {
    const list = await showcaseService.list();
    if (!Array.isArray(list) || !list.length) return [];
    // (the list has no blocks: read each film's page; one that fails is just skipped)
    const films = await Promise.allSettled(list.slice(0, MAX_FILMS).map((f) => showcaseService.get(f.slug)));
    return collectImages(films.filter((r) => r.status === "fulfilled" && r.value).map((r) => r.value));
  } catch (err) {
    console.warn("Gallery: showcase images unavailable, using the bundled stills.", err?.message || err);
    return [];
  }
}
