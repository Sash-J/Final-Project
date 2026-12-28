import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageContainer, PageContentCard } from "../../components/common/PageContainer";
import PageHeader from "../../components/common/PageHeader";
import ConfirmationModal from "../../components/common/ConfirmationModal";
import { toast } from "../../components/toast";
import { compressImageFile } from "../../utils/imageCompression";
import { showcaseService, mediaUrl } from "../../services/showcaseService";
import { BLOCK_TYPES, TEMPLATES, cleanBlocks, emptyBlock, slugify, templateById } from "./templates";
import "./AdminShowcase.css";

const BLANK = {
  id: null, title: "", slug: "", artist: "", year: "", logline: "", video_url: "", poster_url: "",
  template: "cinematic", blocks: [], published: false, sort_order: 0,
};
const clone = (v) => JSON.parse(JSON.stringify(v));

const readAsDataUrl = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error("Could not read the file"));
    r.readAsDataURL(file);
  });

// compress in the browser (max 1920 px WebP), then store it on the API; resolves to the image's URL
async function uploadFile(file) {
  if (!file.type.startsWith("image/") || file.type === "image/svg+xml") throw new Error(`${file.name} is not a supported image`);
  const small = await compressImageFile(file, { maxWidth: 1920, maxHeight: 1920, quality: 0.84 });
  const { url } = await showcaseService.uploadImage(await readAsDataUrl(small));
  return url;
}

function ImageField({ label, value, onChange, id }) {
  const [busy, setBusy] = useState(false);
  const pick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    try {
      onChange(await uploadFile(file));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sc-image-field">
      <label className="neo-label" htmlFor={id}>{label}</label>
      <div className="sc-image-row">
        {value ? <img src={mediaUrl(value)} alt="" className="sc-thumb" /> : <div className="sc-thumb sc-thumb--empty">No image</div>}
        <div className="sc-image-inputs">
          <input id={id} className="neo-input" placeholder="https://… or upload" value={value} onChange={(e) => onChange(e.target.value)} />
          <div className="sc-inline">
            <label className="btn-neo sc-upload">
              {busy ? "Uploading…" : "Upload image"}
              <input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" onChange={pick} disabled={busy} hidden />
            </label>
            {value && <button type="button" className="btn-neo btn-neo-cancel" onClick={() => onChange("")}>Remove</button>}
          </div>
        </div>
      </div>
    </div>
  );
}

function GalleryField({ block, onChange, uid }) {
  const [busy, setBusy] = useState(0);
  const add = async (e) => {
    const files = [...(e.target.files || [])];
    e.target.value = "";
    if (!files.length) return;
    setBusy(files.length);
    const added = [];
    for (const f of files) {
      try {
        added.push({ src: await uploadFile(f), caption: "" });
      } catch (err) {
        toast.error(err.message);
      }
      setBusy((n) => n - 1);
    }
    onChange({ ...block, images: [...block.images, ...added] });
  };
  const setImg = (i, patch) => onChange({ ...block, images: block.images.map((im, j) => (j === i ? { ...im, ...patch } : im)) });
  const move = (i, d) => {
    const imgs = block.images.slice();
    const j = i + d;
    if (j < 0 || j >= imgs.length) return;
    [imgs[i], imgs[j]] = [imgs[j], imgs[i]];
    onChange({ ...block, images: imgs });
  };
  return (
    <>
      <div className="neo-form-group">
        <label className="neo-label" htmlFor={`${uid}-title`}>Gallery title</label>
        <input id={`${uid}-title`} className="neo-input" value={block.title} maxLength={120} placeholder="e.g. On set" onChange={(e) => onChange({ ...block, title: e.target.value })} />
      </div>
      <ul className="sc-gallery">
        {block.images.map((im, i) => (
          <li key={`${im.src}-${i}`}>
            <img src={mediaUrl(im.src)} alt="" />
            <input className="neo-input" value={im.caption} maxLength={200} placeholder="Caption" aria-label={`Caption for image ${i + 1}`}
              onChange={(e) => setImg(i, { caption: e.target.value })} />
            <div className="sc-inline">
              <button type="button" className="btn-neo" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move image left">←</button>
              <button type="button" className="btn-neo" onClick={() => move(i, 1)} disabled={i === block.images.length - 1} aria-label="Move image right">→</button>
              <button type="button" className="btn-neo btn-neo-cancel" onClick={() => onChange({ ...block, images: block.images.filter((_, j) => j !== i) })}>Remove</button>
            </div>
          </li>
        ))}
      </ul>
      <label className="btn-neo sc-upload">
        {busy ? `Uploading ${busy}…` : "Add BTS images"}
        <input type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif,image/avif" onChange={add} disabled={!!busy} hidden />
      </label>
    </>
  );
}

function BlockFields({ block, onChange, uid }) {
  const set = (patch) => onChange({ ...block, ...patch });
  const text = (key, label, opts = {}) => (
    <div className="neo-form-group">
      <label className="neo-label" htmlFor={`${uid}-${key}`}>{label}</label>
      {opts.area ? (
        <textarea id={`${uid}-${key}`} className="neo-input sc-area" rows={opts.rows || 5} maxLength={opts.max} value={block[key]} placeholder={opts.placeholder}
          onChange={(e) => set({ [key]: e.target.value })} />
      ) : (
        <input id={`${uid}-${key}`} className="neo-input" maxLength={opts.max} value={block[key]} placeholder={opts.placeholder} onChange={(e) => set({ [key]: e.target.value })} />
      )}
    </div>
  );
  switch (block.type) {
    case "heading":
      return text("text", "Heading", { max: 160 });
    case "paragraph":
      return text("text", "Text (a blank line starts a new paragraph)", { area: true, max: 5000, rows: 6 });
    case "quote":
      return (<>{text("text", "Quote", { area: true, max: 600, rows: 3 })}{text("cite", "Who said it", { max: 120 })}</>);
    case "image":
      return (<><ImageField id={`${uid}-src`} label="Image" value={block.src} onChange={(src) => set({ src })} />{text("caption", "Caption", { max: 200 })}</>);
    case "video":
      return (<>{text("src", "Video: YouTube link or MP4 / WebM URL", { max: 500, placeholder: "https://youtu.be/… or https://…/bts.mp4" })}{text("caption", "Caption", { max: 200 })}</>);
    case "gallery":
      return <GalleryField block={block} onChange={onChange} uid={uid} />;
    case "credits":
      return (
        <div className="sc-credits">
          {block.items.map((r, i) => (
            <div className="sc-inline" key={i}>
              <input className="neo-input" placeholder="Role" maxLength={80} value={r.role} aria-label={`Role ${i + 1}`}
                onChange={(e) => set({ items: block.items.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)) })} />
              <input className="neo-input" placeholder="Name" maxLength={120} value={r.name} aria-label={`Name ${i + 1}`}
                onChange={(e) => set({ items: block.items.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
              <button type="button" className="btn-neo btn-neo-cancel" aria-label={`Remove row ${i + 1}`}
                onClick={() => set({ items: block.items.filter((_, j) => j !== i) })}>✕</button>
            </div>
          ))}
          <button type="button" className="btn-neo" onClick={() => set({ items: [...block.items, { role: "", name: "" }] })}>Add row</button>
        </div>
      );
    default:
      return null;
  }
}

// small schematic of each template's layout
function TemplateThumb({ id }) {
  return (
    <div className={`sc-tpl-thumb sc-tpl-thumb--${id}`} aria-hidden="true">
      <i className="h" /><i className="a" /><i className="b" /><i className="c" /><i className="d" />
    </div>
  );
}

export default function AdminShowcase() {
  const [films, setFilms] = useState([]);
  const [loadingList, setLoadingList] = useState(true);
  const [form, setForm] = useState(clone(BLANK));
  const [saved, setSaved] = useState(clone(BLANK)); // last loaded/saved copy, to spot unsaved edits
  const [slugTouched, setSlugTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(null); // { title, message, label, run }
  const [adding, setAdding] = useState("paragraph");
  const uidRef = useRef(0);
  const [keys, setKeys] = useState([]); // stable React keys for blocks

  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(saved), [form, saved]);

  const loadList = useCallback(async () => {
    setLoadingList(true);
    try {
      setFilms(await showcaseService.list(true));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoadingList(false);
    }
  }, []);
  useEffect(() => {
    loadList();
  }, [loadList]);

  const newKeys = (n) => Array.from({ length: n }, () => `b${(uidRef.current += 1)}`);
  const setBlocks = (blocks, ks) => {
    setForm((f) => ({ ...f, blocks }));
    if (ks) setKeys(ks);
  };

  const open = (data) => {
    const next = { ...clone(BLANK), ...data, year: data.year ?? "", blocks: data.blocks || [] };
    setForm(next);
    setSaved(clone(next));
    setKeys(newKeys(next.blocks.length));
    setSlugTouched(!!data.id);
  };
  const guard = (run) => {
    if (!dirty) return run();
    setConfirm({ title: "Discard changes?", message: "This film has unsaved changes.", label: "Discard", run });
  };
  const edit = (f) =>
    guard(async () => {
      try {
        const full = await showcaseService.get(f.slug);
        open(full);
      } catch (err) {
        toast.error(err.message);
      }
    });
  const startNew = () => guard(() => open({ ...BLANK, blocks: clone(templateById("cinematic").starter) }));

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setTitle = (title) => set(slugTouched ? { title } : { title, slug: slugify(title) });

  const applyStarter = () => {
    const run = () => {
      const starter = clone(templateById(form.template).starter);
      setBlocks(starter, newKeys(starter.length));
    };
    if (!form.blocks.length) return run();
    setConfirm({
      title: "Replace the page content?",
      message: `This replaces the current ${form.blocks.length} block(s) with the ${templateById(form.template).name} outline.`,
      label: "Replace",
      run,
    });
  };

  const updateBlock = (i, b) => setBlocks(form.blocks.map((x, j) => (j === i ? b : x)));
  const moveBlock = (i, d) => {
    const j = i + d;
    if (j < 0 || j >= form.blocks.length) return;
    const bs = form.blocks.slice();
    const ks = keys.slice();
    [bs[i], bs[j]] = [bs[j], bs[i]];
    [ks[i], ks[j]] = [ks[j], ks[i]];
    setBlocks(bs, ks);
  };
  const removeBlock = (i) => setBlocks(form.blocks.filter((_, j) => j !== i), keys.filter((_, j) => j !== i));
  const addBlock = () => setBlocks([...form.blocks, emptyBlock(adding)], [...keys, ...newKeys(1)]);

  const save = async () => {
    if (!form.title.trim()) return toast.error("Give the film a title");
    setSaving(true);
    const payload = { ...form, year: form.year === "" ? null : form.year, blocks: cleanBlocks(form.blocks) };
    try {
      const res = form.id ? await showcaseService.update(form.id, payload) : await showcaseService.create(payload);
      const fresh = await showcaseService.get(res.slug);
      open(fresh);
      toast.success(form.id ? "Film saved" : "Film added");
      loadList();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const remove = () =>
    setConfirm({
      title: "Delete this film?",
      message: `"${form.title}" and its page will be removed from the theatre. This can't be undone.`,
      label: "Delete",
      run: async () => {
        try {
          await showcaseService.remove(form.id);
          toast.success("Film deleted");
          open(clone(BLANK));
          loadList();
        } catch (err) {
          toast.error(err.message);
        }
      },
    });

  const editing = form.id || form.title || form.blocks.length;

  return (
    <PageContainer className="sc-page">
      <PageHeader
        eyebrow="Our projects"
        title="Showcase"
        description="Films shown in the theatre behind the Our Projects door, and the project pages they link to."
      >
        <button type="button" className="btn-neo btn-neo-solid" onClick={startNew}>New film</button>
      </PageHeader>

      <div className="sc-grid">
        <PageContentCard className="sc-list" as="nav" aria-label="Films">
          <h2 className="sc-h">Films <span>{films.length}</span></h2>
          {loadingList ? (
            <p className="sc-muted">Loading…</p>
          ) : films.length === 0 ? (
            <p className="sc-muted">No films yet. Until one is published the theatre plays its default line-up of three YouTube music videos.</p>
          ) : (
            <ul>
              {films.map((f) => (
                <li key={f.id}>
                  <button type="button" className={`sc-film${form.id === f.id ? " is-on" : ""}`} onClick={() => edit(f)} aria-current={form.id === f.id}>
                    {f.poster_url ? <img src={mediaUrl(f.poster_url)} alt="" /> : <span className="sc-film-ph" />}
                    <span className="sc-film-txt">
                      <b>{f.title}</b>
                      <small>{[f.artist, templateById(f.template).name].filter(Boolean).join(" · ")}</small>
                    </span>
                    <span className={`sc-badge${f.published ? " is-live" : ""}`}>{f.published ? "Live" : "Draft"}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </PageContentCard>

        <PageContentCard className="sc-editor">
          {!editing ? (
            <div className="sc-empty">
              <p>Pick a film from the list, or start a new one.</p>
              <button type="button" className="btn-neo btn-neo-solid" onClick={startNew}>New film</button>
            </div>
          ) : (
            <form className="neo-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
              <section className="sc-section">
                <h2 className="sc-h">Details</h2>
                <div className="sc-cols">
                  <div className="neo-form-group">
                    <label className="neo-label" htmlFor="sc-title">Title *</label>
                    <input id="sc-title" className="neo-input" required maxLength={120} value={form.title} onChange={(e) => setTitle(e.target.value)} />
                  </div>
                  <div className="neo-form-group">
                    <label className="neo-label" htmlFor="sc-slug">Page address</label>
                    <div className="sc-slug">
                      <span>/films/</span>
                      <input id="sc-slug" className="neo-input" maxLength={80} value={form.slug} pattern="[a-z0-9]+(-[a-z0-9]+)*"
                        title="Lowercase letters, numbers and single hyphens"
                        onChange={(e) => { setSlugTouched(true); set({ slug: e.target.value.toLowerCase() }); }} />
                    </div>
                  </div>
                  <div className="neo-form-group">
                    <label className="neo-label" htmlFor="sc-artist">Artist</label>
                    <input id="sc-artist" className="neo-input" maxLength={120} value={form.artist} onChange={(e) => set({ artist: e.target.value })} />
                  </div>
                  <div className="neo-form-group">
                    <label className="neo-label" htmlFor="sc-year">Year</label>
                    <input id="sc-year" className="neo-input" type="number" min={1900} max={2100} value={form.year} onChange={(e) => set({ year: e.target.value })} />
                  </div>
                </div>
                <div className="neo-form-group">
                  <label className="neo-label" htmlFor="sc-logline">Logline (shown on the theatre screen)</label>
                  <textarea id="sc-logline" className="neo-input sc-area" rows={2} maxLength={300} value={form.logline} onChange={(e) => set({ logline: e.target.value })} />
                </div>
                <div className="sc-cols">
                  <div className="neo-form-group">
                    <label className="neo-label" htmlFor="sc-order">Order in the theatre</label>
                    <input id="sc-order" className="neo-input" type="number" min={-9999} max={9999} value={form.sort_order} onChange={(e) => set({ sort_order: e.target.value })} />
                  </div>
                  <label className="sc-toggle">
                    <input type="checkbox" checked={form.published} onChange={(e) => set({ published: e.target.checked })} />
                    <span>Published (visible in the theatre and on the web)</span>
                  </label>
                </div>
              </section>

              <section className="sc-section">
                <h2 className="sc-h">Film &amp; poster</h2>
                <div className="neo-form-group">
                  <label className="neo-label" htmlFor="sc-video">Film: YouTube link or video file URL</label>
                  <input id="sc-video" className="neo-input" maxLength={500} placeholder="https://youtu.be/… or https://cdn…/film.mp4"
                    value={form.video_url} onChange={(e) => set({ video_url: e.target.value })} />
                  <p className="sc-help">
                    A YouTube link (the video must allow embedding; its thumbnail is used if you don&apos;t upload a poster), or a
                    direct MP4 (H.264) / WebM file on this site or on a host that allows cross-origin playback (CORS). Vimeo links
                    won&apos;t work.
                  </p>
                </div>
                <ImageField id="sc-poster" label="Poster (shown on the theatre screen and the page hero)" value={form.poster_url} onChange={(poster_url) => set({ poster_url })} />
              </section>

              <section className="sc-section">
                <h2 className="sc-h">Page template</h2>
                <div className="sc-tpls" role="radiogroup" aria-label="Page template">
                  {TEMPLATES.map((t) => (
                    <label key={t.id} className={`sc-tpl${form.template === t.id ? " is-on" : ""}`}>
                      <input type="radio" name="sc-template" value={t.id} checked={form.template === t.id} onChange={() => set({ template: t.id })} />
                      <TemplateThumb id={t.id} />
                      <b>{t.name}</b>
                      <small>{t.tagline}</small>
                      <span>{t.description}</span>
                    </label>
                  ))}
                </div>
                <button type="button" className="btn-neo" onClick={applyStarter}>
                  {form.blocks.length ? "Replace content with this template's outline" : "Start from this template's outline"}
                </button>
              </section>

              <section className="sc-section">
                <h2 className="sc-h">Page content <span>{form.blocks.length}</span></h2>
                <p className="sc-help">Empty blocks are skipped when you save, so outline placeholders you don&apos;t fill in won&apos;t show up.</p>
                <ol className="sc-blocks">
                  {form.blocks.map((b, i) => (
                    <li key={keys[i] || i} className="sc-block">
                      <div className="sc-block-head">
                        <b>{BLOCK_TYPES.find((t) => t.type === b.type)?.label}</b>
                        <div className="sc-inline">
                          <button type="button" className="btn-neo" onClick={() => moveBlock(i, -1)} disabled={i === 0} aria-label={`Move block ${i + 1} up`}>↑</button>
                          <button type="button" className="btn-neo" onClick={() => moveBlock(i, 1)} disabled={i === form.blocks.length - 1} aria-label={`Move block ${i + 1} down`}>↓</button>
                          <button type="button" className="btn-neo btn-neo-cancel" onClick={() => removeBlock(i)} aria-label={`Delete block ${i + 1}`}>Delete</button>
                        </div>
                      </div>
                      <BlockFields block={b} uid={keys[i] || `b-${i}`} onChange={(nb) => updateBlock(i, nb)} />
                    </li>
                  ))}
                </ol>
                <div className="sc-inline sc-add">
                  <label className="neo-label" htmlFor="sc-add">Add a block</label>
                  <select id="sc-add" className="neo-input" value={adding} onChange={(e) => setAdding(e.target.value)}>
                    {BLOCK_TYPES.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
                  </select>
                  <button type="button" className="btn-neo" onClick={addBlock}>Add</button>
                </div>
              </section>

              <div className="sc-actions">
                {dirty && <span className="sc-muted">Unsaved changes</span>}
                {form.id && (
                  <>
                    <a className="btn-neo" href={`/films/${saved.slug}`} target="_blank" rel="noopener noreferrer">Preview page</a>
                    {saved.published && (
                      <a className="btn-neo" href={`/theatre?film=${saved.slug}`} target="_blank" rel="noopener noreferrer">Open in theatre</a>
                    )}
                    <button type="button" className="btn-neo btn-neo-cancel" onClick={remove}>Delete</button>
                  </>
                )}
                <button type="submit" className="btn-neo btn-neo-solid" disabled={saving}>{saving ? "Saving…" : form.id ? "Save" : "Add film"}</button>
              </div>
            </form>
          )}
        </PageContentCard>
      </div>

      {confirm && (
        <ConfirmationModal
          title={confirm.title}
          message={confirm.message}
          confirmLabel={confirm.label}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const run = confirm.run;
            setConfirm(null);
            run();
          }}
        />
      )}
    </PageContainer>
  );
}
