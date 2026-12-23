// The building, the theatre and the film pages share one Google Fonts stylesheet.
const FONTS_ID = "vdb-fonts";
const FONTS_HREF =
  "https://fonts.googleapis.com/css2?family=Unbounded:wght@300;500&family=IBM+Plex+Mono:wght@400;500&family=Inter+Tight:wght@300;400;500&family=Instrument+Serif:ital@0;1&display=swap";

// Inject the stylesheet once; resolves when it has loaded so text drawn on canvas (3D signs, the theatre's
// title cards) can wait for the real fonts.
let fontsPromise = null;
export function ensureFonts() {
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
