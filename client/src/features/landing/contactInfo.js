// Vision Division — contact details shown on the Contact wall (the embedded panel and the social holograms).
// TODO: replace every placeholder below with the studio's real details before going live.
export const CONTACT_INFO = {
  email: "hello@visiondivision.studio",
  // mobile numbers: clicking the Mobile tile lists these as tap-to-call links
  phones: [
    { label: "Bookings", number: "+94 11 000 0001" }, // TODO
    { label: "Production", number: "+94 11 000 0002" }, // TODO
    { label: "Studio", number: "+94 11 000 0003" }, // TODO
  ],
  // WhatsApp numbers (international format): clicking the WhatsApp tile lists these as chat links
  whatsapp: [
    { label: "Bookings", number: "+94 77 000 0001" }, // TODO
    { label: "Production", number: "+94 77 000 0002" }, // TODO
    { label: "Studio", number: "+94 77 000 0003" }, // TODO
  ],
  office: {
    label: "Vision Division Studios", // TODO: street address
    // TODO: paste the studio's Google Maps share link here
    mapsUrl: "https://www.google.com/maps/search/?api=1&query=Vision%20Division%20Studios",
  },
  // social holograms beside the panel, left to right
  socials: [
    { id: "youtube", name: "YouTube", url: "https://www.youtube.com/" }, // TODO
    { id: "facebook", name: "Facebook", url: "https://www.facebook.com/" }, // TODO
    { id: "instagram", name: "Instagram", url: "https://www.instagram.com/" }, // TODO
    { id: "tiktok", name: "TikTok", url: "https://www.tiktok.com/" }, // TODO
  ],
};

const digits = (n) => String(n || "").replace(/\D/g, "");

/** tel: link for a display number ("+94 11 000 0001" → "tel:+94110000001"). */
export function telHref(number) {
  const d = digits(number);
  return d ? `tel:${String(number).trim().startsWith("+") ? "+" : ""}${d}` : "";
}

/** WhatsApp click-to-chat link (wa.me wants the number in international format, digits only). */
export function waHref(number) {
  const d = digits(number);
  return d ? `https://wa.me/${d}` : "";
}

export const FORM_LIMITS = { name: 100, email: 254, message: 1500 };
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Checks the get-in-touch form. Returns { field: message } for each problem (empty object = valid). */
export function validateContact({ name = "", email = "", message = "" } = {}) {
  const e = {};
  const n = name.trim(), m = email.trim(), msg = message.trim();
  if (!n) e.name = "Please tell us your name.";
  else if (n.length > FORM_LIMITS.name) e.name = `Keep it under ${FORM_LIMITS.name} characters.`;
  if (!m) e.email = "We need an email to reply to.";
  else if (m.length > FORM_LIMITS.email || !EMAIL_RE.test(m)) e.email = "That email doesn't look right.";
  if (!msg) e.message = "Tell us a little about the project.";
  else if (msg.length > FORM_LIMITS.message) e.message = `Keep it under ${FORM_LIMITS.message} characters.`;
  return e;
}

/** mailto: link that opens the visitor's mail app (Gmail on most phones) with the form filled in. */
export function mailtoHref({ name = "", email = "", message = "" } = {}, to = CONTACT_INFO.email) {
  const subject = `New enquiry from ${name.trim()}`;
  const body = `${message.trim()}\n\n— ${name.trim()}\nReply to: ${email.trim()}`;
  return `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
