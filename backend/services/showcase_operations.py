"""Public film showcase ("Our Projects" theatre + project pages).

Separate from the internal `projects` table (client jobs, budgets, crew):
a showcase entry is a published film with a reel, a poster and a page built
from content blocks in one of three templates.

Tables are created on first use (CREATE TABLE IF NOT EXISTS), because the
hosted app (passenger_wsgi) does not run the startup migrations in app.py.
"""

import json
import re
import threading
import zlib

try:
    from .database import get_connection
except ImportError:  # pragma: no cover
    from services.database import get_connection

TEMPLATES = ("cinematic", "editorial", "journal")
BLOCK_TYPES = ("heading", "paragraph", "image", "gallery", "video", "quote", "credits")
RESERVED_SLUGS = {"media", "new"}

MAX_BLOCKS = 60
MAX_GALLERY_IMAGES = 40
MAX_CREDITS = 60
# A compressed 1920px WebP is ~300-600 KB; a data URL is ~4/3 of that.
MAX_MEDIA_DATA_URL = 4 * 1024 * 1024

_SLUG = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
_MEDIA_DATA_URL = re.compile(r"^data:image/(?:png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=\s]+$", re.IGNORECASE)

_ensured = False
_ensure_lock = threading.Lock()

_SCHEMA = (
    """
    CREATE TABLE IF NOT EXISTS showcase_projects (
        id INT AUTO_INCREMENT PRIMARY KEY,
        slug VARCHAR(80) NOT NULL,
        title VARCHAR(120) NOT NULL,
        artist VARCHAR(120) NOT NULL DEFAULT '',
        year SMALLINT NULL,
        logline VARCHAR(300) NOT NULL DEFAULT '',
        video_url VARCHAR(500) NOT NULL DEFAULT '',
        poster_url VARCHAR(500) NOT NULL DEFAULT '',
        template VARCHAR(20) NOT NULL DEFAULT 'cinematic',
        blocks LONGTEXT NULL,
        published TINYINT(1) NOT NULL DEFAULT 0,
        sort_order INT NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_showcase_slug (slug),
        KEY idx_showcase_published_order (published, sort_order, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    """,
    """
    CREATE TABLE IF NOT EXISTS showcase_media (
        id INT AUTO_INCREMENT PRIMARY KEY,
        data MEDIUMTEXT NOT NULL,
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    """,
)


def ensure_tables():
    global _ensured
    if _ensured:
        return
    with _ensure_lock:
        if _ensured:
            return
        conn = get_connection()
        cursor = conn.cursor()
        try:
            for stmt in _SCHEMA:
                cursor.execute(stmt)
            conn.commit()
            _ensured = True
        finally:
            cursor.close()
            conn.close()


# ---------------------------------------------------------------- validation

class ValidationError(ValueError):
    pass


def _text(value, field, max_len, required=False):
    s = "" if value is None else str(value).strip()
    if required and not s:
        raise ValidationError(f"{field} is required")
    if len(s) > max_len:
        raise ValidationError(f"{field} cannot exceed {max_len} characters")
    return s


def _url(value, field, required=False):
    """http(s) URL or a site-relative path. Nothing else (no data:, javascript:, //host)."""
    s = _text(value, field, 500, required)
    if not s:
        return ""
    if s.startswith("/") and not s.startswith("//"):
        return s
    if re.match(r"^https?://[^\s/]+", s, re.IGNORECASE):
        return s
    raise ValidationError(f"{field} must be an http(s) URL or a path starting with /")


def slugify(text):
    s = re.sub(r"[^a-z0-9]+", "-", str(text or "").lower()).strip("-")
    return s[:80].strip("-")


def _block(raw, i):
    if not isinstance(raw, dict):
        raise ValidationError(f"Block {i + 1} is invalid")
    t = raw.get("type")
    if t not in BLOCK_TYPES:
        raise ValidationError(f"Block {i + 1} has an unknown type")
    where = f"Block {i + 1} ({t})"
    if t == "heading":
        return {"type": t, "text": _text(raw.get("text"), f"{where} text", 160, True)}
    if t == "paragraph":
        return {"type": t, "text": _text(raw.get("text"), f"{where} text", 5000, True)}
    if t == "image":
        return {"type": t, "src": _url(raw.get("src"), f"{where} image", True),
                "caption": _text(raw.get("caption"), f"{where} caption", 200)}
    if t == "video":
        return {"type": t, "src": _url(raw.get("src"), f"{where} video", True),
                "caption": _text(raw.get("caption"), f"{where} caption", 200)}
    if t == "quote":
        return {"type": t, "text": _text(raw.get("text"), f"{where} text", 600, True),
                "cite": _text(raw.get("cite"), f"{where} citation", 120)}
    if t == "gallery":
        images = raw.get("images") or []
        if not isinstance(images, list) or len(images) > MAX_GALLERY_IMAGES:
            raise ValidationError(f"{where} can hold up to {MAX_GALLERY_IMAGES} images")
        clean = []
        for j, im in enumerate(images):
            if not isinstance(im, dict):
                raise ValidationError(f"{where} image {j + 1} is invalid")
            clean.append({"src": _url(im.get("src"), f"{where} image {j + 1}", True),
                          "caption": _text(im.get("caption"), f"{where} caption {j + 1}", 200)})
        return {"type": t, "title": _text(raw.get("title"), f"{where} title", 120), "images": clean}
    # credits
    items = raw.get("items") or []
    if not isinstance(items, list) or len(items) > MAX_CREDITS:
        raise ValidationError(f"{where} can hold up to {MAX_CREDITS} rows")
    clean = []
    for j, row in enumerate(items):
        if not isinstance(row, dict):
            raise ValidationError(f"{where} row {j + 1} is invalid")
        role = _text(row.get("role"), f"{where} role {j + 1}", 80)
        name = _text(row.get("name"), f"{where} name {j + 1}", 120)
        if role or name:
            clean.append({"role": role, "name": name})
    return {"type": t, "items": clean}


def validate_showcase(data):
    """Return a clean dict for insert/update, or raise ValidationError."""
    if not isinstance(data, dict):
        raise ValidationError("Invalid request body")
    title = _text(data.get("title"), "Title", 120, True)
    slug = _text(data.get("slug"), "Slug", 80) or slugify(title)
    slug = slug.lower()
    if not _SLUG.match(slug):
        raise ValidationError("Slug may only contain lowercase letters, numbers and single hyphens")
    if slug in RESERVED_SLUGS:
        raise ValidationError(f'"{slug}" is reserved; choose another slug')

    year = data.get("year")
    if year in (None, ""):
        year = None
    else:
        try:
            year = int(year)
        except (TypeError, ValueError):
            raise ValidationError("Year must be a number")
        if not 1900 <= year <= 2100:
            raise ValidationError("Year must be between 1900 and 2100")

    template = data.get("template") or "cinematic"
    if template not in TEMPLATES:
        raise ValidationError("Unknown template")

    blocks = data.get("blocks") or []
    if not isinstance(blocks, list):
        raise ValidationError("Blocks must be a list")
    if len(blocks) > MAX_BLOCKS:
        raise ValidationError(f"A page can hold up to {MAX_BLOCKS} blocks")

    try:
        sort_order = int(data.get("sort_order") or 0)
    except (TypeError, ValueError):
        raise ValidationError("Sort order must be a number")

    return {
        "slug": slug,
        "title": title,
        "artist": _text(data.get("artist"), "Artist", 120),
        "year": year,
        "logline": _text(data.get("logline"), "Logline", 300),
        "video_url": _url(data.get("video_url"), "Video URL"),
        "poster_url": _url(data.get("poster_url"), "Poster"),
        "template": template,
        "blocks": [_block(b, i) for i, b in enumerate(blocks)],
        "published": bool(data.get("published")),
        "sort_order": max(-9999, min(9999, sort_order)),
    }


def validate_media(data_url):
    if not isinstance(data_url, str) or not _MEDIA_DATA_URL.match(data_url.strip()):
        raise ValidationError("Upload a PNG, JPEG, WebP, GIF or AVIF image")
    if len(data_url) > MAX_MEDIA_DATA_URL:
        raise ValidationError("Image is too large (max ~3 MB)")
    return data_url.strip()


def media_version(raw):
    return format(zlib.crc32(raw.encode("utf-8", "ignore")) & 0xFFFFFFFF, "08x")


# ------------------------------------------------------------------ queries

_LIST_COLS = "id, slug, title, artist, year, logline, video_url, poster_url, template, published, sort_order, updated_at"


def _row(row, with_blocks=False):
    if not row:
        return None
    out = dict(row)
    out["published"] = bool(out.get("published"))
    if out.get("updated_at") is not None:
        out["updated_at"] = out["updated_at"].isoformat()
    if with_blocks:
        try:
            out["blocks"] = json.loads(out.get("blocks") or "[]")
        except (TypeError, ValueError):
            out["blocks"] = []
    return out


def list_showcase(include_drafts=False):
    ensure_tables()
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    try:
        where = "" if include_drafts else "WHERE published = 1"
        cursor.execute(f"SELECT {_LIST_COLS} FROM showcase_projects {where} ORDER BY sort_order, id")
        return [_row(r) for r in cursor.fetchall()]
    finally:
        cursor.close()
        conn.close()


def get_showcase(slug=None, showcase_id=None):
    ensure_tables()
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    try:
        if showcase_id is not None:
            cursor.execute(f"SELECT {_LIST_COLS}, blocks FROM showcase_projects WHERE id = %s", (showcase_id,))
        else:
            cursor.execute(f"SELECT {_LIST_COLS}, blocks FROM showcase_projects WHERE slug = %s", (slug,))
        return _row(cursor.fetchone(), with_blocks=True)
    finally:
        cursor.close()
        conn.close()


def slug_taken(slug, exclude_id=None):
    ensure_tables()
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT id FROM showcase_projects WHERE slug = %s AND id <> %s", (slug, exclude_id or 0))
        return cursor.fetchone() is not None
    finally:
        cursor.close()
        conn.close()


def _values(clean):
    return (clean["slug"], clean["title"], clean["artist"], clean["year"], clean["logline"],
            clean["video_url"], clean["poster_url"], clean["template"], json.dumps(clean["blocks"]),
            1 if clean["published"] else 0, clean["sort_order"])


def insert_showcase(clean):
    ensure_tables()
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute(
            """INSERT INTO showcase_projects
               (slug, title, artist, year, logline, video_url, poster_url, template, blocks, published, sort_order)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            _values(clean),
        )
        conn.commit()
        return cursor.lastrowid
    finally:
        cursor.close()
        conn.close()


def update_showcase(showcase_id, clean):
    ensure_tables()
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute(
            """UPDATE showcase_projects SET slug = %s, title = %s, artist = %s, year = %s, logline = %s,
               video_url = %s, poster_url = %s, template = %s, blocks = %s, published = %s, sort_order = %s
               WHERE id = %s""",
            _values(clean) + (showcase_id,),
        )
        conn.commit()
        return cursor.rowcount
    finally:
        cursor.close()
        conn.close()


def delete_showcase(showcase_id):
    ensure_tables()
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("DELETE FROM showcase_projects WHERE id = %s", (showcase_id,))
        conn.commit()
        return cursor.rowcount
    finally:
        cursor.close()
        conn.close()


def insert_media(data_url, user_id=None):
    ensure_tables()
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("INSERT INTO showcase_media (data, created_by) VALUES (%s, %s)", (data_url, user_id))
        conn.commit()
        return cursor.lastrowid
    finally:
        cursor.close()
        conn.close()


def get_media_raw(media_id):
    ensure_tables()
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT data FROM showcase_media WHERE id = %s", (media_id,))
        row = cursor.fetchone()
        return row[0] if row else None
    finally:
        cursor.close()
        conn.close()
