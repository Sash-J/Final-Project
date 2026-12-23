// The three page templates admins can pick for a film. Every template renders the same blocks, so a page can
// switch template at any time without losing content; `starter` is the outline offered for an empty page.

export const TEMPLATES = [
  {
    id: "cinematic",
    name: "Cinematic",
    tagline: "Full-bleed and dark",
    description:
      "A full-screen hero with the reel playing behind the title, a narrow reading column, edge-to-edge stills, a filmstrip for BTS and end-roll credits.",
    starter: [
      { type: "heading", text: "The idea" },
      { type: "paragraph", text: "What the song asked for, and the world we built to answer it." },
      { type: "image", src: "", caption: "" },
      { type: "quote", text: "", cite: "" },
      { type: "heading", text: "Behind the scenes" },
      { type: "gallery", title: "On set", images: [] },
      { type: "credits", items: [{ role: "Director", name: "" }, { role: "Director of Photography", name: "" }] },
    ],
  },
  {
    id: "editorial",
    name: "Editorial",
    tagline: "A magazine feature",
    description:
      "Light paper and ink. The story runs in a long-read column with a drop cap and pull quotes; credits and details stay pinned in a sidebar.",
    starter: [
      { type: "paragraph", text: "Open with the story of the film: how it started and who it was for." },
      { type: "heading", text: "Building the world" },
      { type: "paragraph", text: "" },
      { type: "quote", text: "", cite: "" },
      { type: "image", src: "", caption: "" },
      { type: "heading", text: "On the day" },
      { type: "paragraph", text: "" },
      { type: "gallery", title: "Behind the scenes", images: [] },
      { type: "credits", items: [{ role: "Director", name: "" }, { role: "Producer", name: "" }] },
    ],
  },
  {
    id: "journal",
    name: "BTS Journal",
    tagline: "A production log",
    description:
      "For behind-the-scenes-heavy projects. Each heading becomes a numbered log entry on a timeline, galleries become a contact sheet, credits read like a call sheet.",
    starter: [
      { type: "heading", text: "Prep" },
      { type: "paragraph", text: "" },
      { type: "gallery", title: "Recce & tests", images: [] },
      { type: "heading", text: "Shoot day" },
      { type: "paragraph", text: "" },
      { type: "gallery", title: "On set", images: [] },
      { type: "video", src: "", caption: "BTS cut" },
      { type: "heading", text: "Post" },
      { type: "paragraph", text: "" },
      { type: "credits", items: [{ role: "Director", name: "" }, { role: "Editor", name: "" }, { role: "Colourist", name: "" }] },
    ],
  },
];

export const TEMPLATE_IDS = TEMPLATES.map((t) => t.id);
export const templateById = (id) => TEMPLATES.find((t) => t.id === id) || TEMPLATES[0];

export const BLOCK_TYPES = [
  { type: "heading", label: "Heading" },
  { type: "paragraph", label: "Paragraph" },
  { type: "image", label: "Image" },
  { type: "gallery", label: "BTS gallery" },
  { type: "video", label: "Video" },
  { type: "quote", label: "Quote" },
  { type: "credits", label: "Credits" },
];

export const emptyBlock = (type) =>
  ({
    heading: { type, text: "" },
    paragraph: { type, text: "" },
    image: { type, src: "", caption: "" },
    gallery: { type, title: "", images: [] },
    video: { type, src: "", caption: "" },
    quote: { type, text: "", cite: "" },
    credits: { type, items: [{ role: "", name: "" }] },
  })[type];

// Starter outlines contain empty placeholders; the server rejects blocks with missing required fields, so drop
// those (and empty credit rows / gallery images) before saving.
export function cleanBlocks(blocks) {
  return (blocks || [])
    .map((b) => {
      if (b.type === "gallery") return { ...b, images: (b.images || []).filter((im) => im.src) };
      if (b.type === "credits") return { ...b, items: (b.items || []).filter((r) => r.role.trim() || r.name.trim()) };
      return b;
    })
    .filter((b) => {
      if (b.type === "heading" || b.type === "paragraph" || b.type === "quote") return b.text.trim();
      if (b.type === "image" || b.type === "video") return b.src.trim();
      if (b.type === "gallery") return b.images.length;
      if (b.type === "credits") return b.items.length;
      return false;
    });
}

export const slugify = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");

// Shown in the theatre when no films are published yet (YouTube music videos; posters come from YouTube's thumbnails).
export const SAMPLE_FILMS = [
  { title: "Game Wedha", artist: "WePlus · Piyath Rajapakse", video_url: "https://youtu.be/hr_iTH7uNzs" },
  { title: "Ukula Natola", artist: "DILMIN ft. Apzi & SANUKA", video_url: "https://youtu.be/RrIWqsicsyY" },
  { title: "Musawan", artist: "UMARIA", video_url: "https://youtu.be/WYar9LPKMPE" },
].map((f) => ({ ...f, slug: null, poster_url: "", logline: "", year: null }));
