"""Profile-image helpers.

Avatars are stored in users.profile_image as base64 data URLs (~50-100 KB).
Embedding them in JSON made every user/crew list and /api/me megabytes-heavy
and uncacheable. API responses now carry a short, versioned URL instead and the
browser fetches (and caches) the image once from GET /api/users/<id>/avatar.
"""

import base64
import binascii
import os
import re
import zlib

# Raster types only: never serve SVG (script-capable) from the API origin.
_DATA_URL = re.compile(r"^data:(image/(?:png|jpeg|jpg|gif|webp|avif));base64,", re.IGNORECASE)


def avatar_version(raw):
    if isinstance(raw, str) and raw.startswith("image/"):
        raw = f"data:{raw}"
    return format(zlib.crc32(raw.encode("utf-8", "ignore")) & 0xFFFFFFFF, "08x")


def _public_base():
    """Absolute API origin in production (the SPA runs on another subdomain);
    relative locally so the CRA dev proxy and its cookies are used."""
    configured = os.getenv("API_PUBLIC_URL", "").strip().rstrip("/")
    if configured:
        return configured
    if os.getenv("FLASK_ENV") == "production":
        try:
            from flask import has_request_context, request

            if has_request_context():
                return f"https://{request.host}"
        except Exception:
            pass
    return ""


def _stored_image_url(path, owner_id, raw):
    if not raw:
        return ""
    if not isinstance(raw, str) or not owner_id:
        return raw
    if raw.startswith("image/"):  # legacy rows saved without the "data:" prefix
        raw = f"data:{raw}"
    if not raw.startswith("data:"):
        return raw  # external URL: leave as-is
    return f"{_public_base()}{path.format(id=int(owner_id))}?v={avatar_version(raw)}"


def avatar_url(user_id, raw):
    """Replace an inline data-URL avatar with a cacheable URL. External URLs
    and empty values pass through unchanged."""
    return _stored_image_url("/api/users/{id}/avatar", user_id, raw)


def project_image_url(project_id, raw):
    """Same as avatar_url, for project cover images."""
    return _stored_image_url("/api/projects/{id}/image", project_id, raw)


def is_served_image_url(value):
    """True when a client echoes back one of our served image URLs, meaning
    'keep the stored image unchanged'."""
    v = str(value or "")
    return "/avatar?v=" in v or "/image?v=" in v


def apply_avatar_urls(rows, id_key="id", image_key="profile_image"):
    """In-place conversion for a list of dict rows; returns the list."""
    for row in rows or []:
        if isinstance(row, dict) and image_key in row:
            row[image_key] = avatar_url(row.get(id_key), row.get(image_key))
    return rows


def decode_avatar(raw):
    """Return (mimetype, bytes) for a stored data-URL avatar, or None."""
    if not raw or not isinstance(raw, str):
        return None
    if raw.startswith("image/"):
        raw = f"data:{raw}"
    m = _DATA_URL.match(raw)
    if not m:
        return None
    mimetype = m.group(1).lower().replace("image/jpg", "image/jpeg")
    try:
        data = base64.b64decode(raw[m.end():], validate=False)
    except (binascii.Error, ValueError):
        return None
    return (mimetype, data) if data else None
