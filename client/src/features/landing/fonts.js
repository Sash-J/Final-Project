// The building, the theatre and the film pages share one Google Fonts stylesheet.
// All three use Rethink Sans only.
const FONTS_ID = "vdb-fonts";
const FONTS_HREF =
  "https://fonts.googleapis.com/css2?family=Rethink+Sans:ital,wght@0,400..800;1,400..800&display=swap";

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
