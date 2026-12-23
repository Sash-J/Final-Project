import React, { forwardRef, useCallback, useEffect, useRef, useState } from "react";
import { CONTACT_INFO, FORM_LIMITS, mailtoHref, telHref, validateContact, waHref } from "./contactInfo";
import { PANEL } from "./wallPanel";
import { paintCarveMask } from "./carveMask";

// mask resolution per layout (× the panel's CSS size); the tall panel shows smaller on screen, so it gets more
const CARVE_SCALE = { wide: 2, tall: 3 };

// line icons (24 × 24, stroked in currentColor)
const ICONS = {
  phone: <path d="M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2" />,
  mail: <path d="M3.5 6h17v12h-17zM3.5 6.5l8.5 7 8.5-7" />,
  whatsapp: <path d="M5 19.5l1.2-3.6A8 8 0 1 1 9.4 19l-4.4.5zM9.3 8.3c.3 2.8 2.6 5.2 5.4 5.6l1-1.4-1.9-.9-.8.8c-1-.4-1.8-1.2-2.2-2.2l.8-.8-.9-1.9z" />,
  pin: <path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11zM12 12.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z" />,
};
const Icon = ({ name }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">{ICONS[name]}</svg>
);

const EMPTY = { name: "", email: "", message: "" };

/**
 * The get-in-touch panel on the Contact wall. The scene positions it (a CSS matrix3d written straight to the
 * element through the forwarded ref), so it is laid out at a fixed size per layout (PANEL in wallPanel.js).
 *
 * Its headings, labels, outlines and icons are carved into the wall: after each layout change it paints them into a
 * mask (carveMask.js) and hands it to `onCarve(canvas, layout)`. With `carved` set, those parts of the HTML turn
 * transparent so only the carving shows; the inputs and buttons stay where they are for typing and clicking.
 */
const ContactWall = forwardRef(function ContactWall({ layout = "wide", carved = false, onCarve }, ref) {
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [sent, setSent] = useState(false);
  const [list, setList] = useState(null); // null | "phone" | "whatsapp"
  const root = useRef(null);
  const setRoot = useCallback((n) => {
    root.current = n;
    if (typeof ref === "function") ref(n);
    else if (ref) ref.current = n;
  }, [ref]);

  // repaint the carving whenever the layout can move: layout switch, the carved type sizes, error lines coming / going
  const errKey = Object.keys(errors).filter((k) => errors[k]).join();
  const onCarveRef = useRef(onCarve);
  onCarveRef.current = onCarve;
  useEffect(() => {
    let live = true;
    (document.fonts?.ready || Promise.resolve())
      .then(() => (live && root.current ? paintCarveMask(root.current, CARVE_SCALE[layout] || 2) : null))
      .then((c) => { if (live && c) onCarveRef.current?.(c, layout); })
      .catch(() => {});
    return () => { live = false; };
  }, [layout, errKey, carved]);

  const set = (k) => (e) => {
    const v = e.target.value;
    setForm((f) => ({ ...f, [k]: v }));
    if (errors[k]) setErrors((x) => ({ ...x, [k]: undefined }));
    setSent(false);
  };
  const submit = (e) => {
    e.preventDefault();
    const found = validateContact(form);
    setErrors(found);
    if (Object.keys(found).length) {
      const first = e.currentTarget.querySelector(`[name="${Object.keys(found)[0]}"]`);
      first?.focus();
      return;
    }
    // no mail server: open the visitor's own mail app (Gmail on most phones) with the message written out
    window.location.href = mailtoHref(form);
    setSent(true);
  };
  const toggle = (k) => setList((cur) => (cur === k ? null : k));

  const numbers = list === "phone" ? CONTACT_INFO.phones : list === "whatsapp" ? CONTACT_INFO.whatsapp : [];
  const field = (k, label, props) => (
    <label className={`vdb-cw-field${errors[k] ? " is-bad" : ""}`}>
      <span className="vdb-mono" data-carve="text">{label}</span>
      {k === "message" ? (
        <textarea data-carve="box" name={k} value={form[k]} onChange={set(k)} maxLength={FORM_LIMITS[k]} rows={layout === "tall" ? 3 : 5}
          aria-invalid={!!errors[k]} aria-describedby={errors[k] ? `vdb-cw-${k}-err` : undefined} {...props} />
      ) : (
        <input data-carve="box" name={k} value={form[k]} onChange={set(k)} maxLength={FORM_LIMITS[k]}
          aria-invalid={!!errors[k]} aria-describedby={errors[k] ? `vdb-cw-${k}-err` : undefined} {...props} />
      )}
      {errors[k] && <em id={`vdb-cw-${k}-err`} className="vdb-cw-err" role="alert">{errors[k]}</em>}
    </label>
  );

  return (
    <section ref={setRoot} className={`vdb-cw${carved ? " is-carved" : ""}`} data-layout={layout} aria-label="Get in touch"
      style={{ width: PANEL[layout].w, height: PANEL[layout].h }}>
      <header className="vdb-cw-head">
        <div className="vdb-k vdb-mono" data-carve="text">Get in touch</div>
        <h3 className="vdb-display" data-carve="text">Write on <em>the wall.</em></h3>
      </header>

      <div className="vdb-cw-body">
        <form className="vdb-cw-form" onSubmit={submit} noValidate>
          <div className="vdb-cw-pair">
            {field("name", "Name", { autoComplete: "name", required: true })}
            {field("email", "Email", { type: "email", autoComplete: "email", inputMode: "email", required: true })}
          </div>
          {field("message", "Your project", { required: true, placeholder: "The song, the date, the feeling…" })}
          <div className="vdb-cw-send">
            <button type="submit" className="vdb-pill is-solid vdb-mono">Send message →</button>
            <span className="vdb-cw-note" aria-live="polite">
              {sent ? "Your mail app should open with the message ready to send." : "Opens in your mail app."}
            </span>
          </div>
        </form>

        <div className="vdb-cw-side">
          <ul className="vdb-cw-tiles">
            <li>
              <button type="button" className={`vdb-cw-tile${list === "phone" ? " is-on" : ""}`} aria-expanded={list === "phone"}
                aria-controls="vdb-cw-list" onClick={() => toggle("phone")} data-carve="box">
                <Icon name="phone" /><span className="vdb-mono" data-carve="text">Mobile</span>
              </button>
            </li>
            <li>
              <a className="vdb-cw-tile" href={`mailto:${CONTACT_INFO.email}`} data-carve="box">
                <Icon name="mail" /><span className="vdb-mono" data-carve="text">Email</span>
              </a>
            </li>
            <li>
              <button type="button" className={`vdb-cw-tile${list === "whatsapp" ? " is-on" : ""}`} aria-expanded={list === "whatsapp"}
                aria-controls="vdb-cw-list" onClick={() => toggle("whatsapp")} data-carve="box">
                <Icon name="whatsapp" /><span className="vdb-mono" data-carve="text">WhatsApp</span>
              </button>
            </li>
            <li>
              <a className="vdb-cw-tile" href={CONTACT_INFO.office.mapsUrl} target="_blank" rel="noopener noreferrer" data-carve="box">
                <Icon name="pin" /><span className="vdb-mono" data-carve="text">Our office</span>
              </a>
            </li>
          </ul>
          {layout === "wide" && (
            <p className="vdb-cw-meta vdb-mono" data-carve="text">
              {CONTACT_INFO.email}<br />{CONTACT_INFO.office.label}
            </p>
          )}
        </div>
      </div>

      {/* the three numbers behind the Mobile / WhatsApp tiles */}
      <div id="vdb-cw-list" className={`vdb-cw-list${list ? " is-on" : ""}`} hidden={!list}>
        <div className="vdb-cw-list-head">
          <span className="vdb-k vdb-mono">{list === "whatsapp" ? "Chat on WhatsApp" : "Call us"}</span>
          <button type="button" className="vdb-cw-x vdb-mono" onClick={() => setList(null)} aria-label="Close the numbers">✕</button>
        </div>
        <ul>
          {numbers.map((n) => (
            <li key={n.number}>
              <a href={list === "whatsapp" ? waHref(n.number) : telHref(n.number)}
                {...(list === "whatsapp" ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
                <span className="vdb-mono">{n.label}</span>
                <b>{n.number}</b>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
});

export default ContactWall;
