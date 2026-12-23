"""Public film showcase: read endpoints are open (published films only),
writes need the `showcase.manage` permission (admins always pass)."""

from flask import Blueprint, Response, jsonify, request

import services.showcase_operations as showcase
from services.avatar import decode_avatar
from core.session_handler import get_current_user_id, has_permission, permissions_required

showcase_bp = Blueprint("showcase_management", __name__)

MANAGE = "showcase.manage"


def _is_duplicate(err):
    return getattr(err, "errno", None) == 1062 or "Duplicate entry" in str(err)


@showcase_bp.route("/api/showcase", methods=["GET"])
def showcase_list():
    include_drafts = request.args.get("all") == "1" and has_permission(MANAGE)
    resp = jsonify(showcase.list_showcase(include_drafts=include_drafts))
    # admin edits must show up straight away (the editor re-reads right after saving), so browsers revalidate
    resp.headers["Cache-Control"] = "no-store" if include_drafts else "no-cache"
    return resp, 200


@showcase_bp.route("/api/showcase/<string:slug>", methods=["GET"])
def showcase_detail(slug):
    item = showcase.get_showcase(slug=slug.lower()[:80])
    if not item or (not item["published"] and not has_permission(MANAGE)):
        return jsonify({"error": "Film not found"}), 404
    resp = jsonify(item)
    resp.headers["Cache-Control"] = "no-cache" if item["published"] else "no-store"
    return resp, 200


@showcase_bp.route("/api/showcase", methods=["POST"])
@permissions_required(MANAGE)
def showcase_create():
    try:
        clean = showcase.validate_showcase(request.get_json(silent=True))
    except showcase.ValidationError as e:
        return jsonify({"error": str(e)}), 400
    if showcase.slug_taken(clean["slug"]):
        return jsonify({"error": f'The slug "{clean["slug"]}" is already used by another film'}), 409
    try:
        new_id = showcase.insert_showcase(clean)
    except Exception as e:  # unique-key race
        if _is_duplicate(e):
            return jsonify({"error": f'The slug "{clean["slug"]}" is already used by another film'}), 409
        raise
    return jsonify({"message": "Film added", "id": new_id, "slug": clean["slug"]}), 201


@showcase_bp.route("/api/showcase/<int:showcase_id>", methods=["PUT"])
@permissions_required(MANAGE)
def showcase_update(showcase_id):
    if not showcase.get_showcase(showcase_id=showcase_id):
        return jsonify({"error": "Film not found"}), 404
    try:
        clean = showcase.validate_showcase(request.get_json(silent=True))
    except showcase.ValidationError as e:
        return jsonify({"error": str(e)}), 400
    if showcase.slug_taken(clean["slug"], exclude_id=showcase_id):
        return jsonify({"error": f'The slug "{clean["slug"]}" is already used by another film'}), 409
    try:
        showcase.update_showcase(showcase_id, clean)
    except Exception as e:
        if _is_duplicate(e):
            return jsonify({"error": f'The slug "{clean["slug"]}" is already used by another film'}), 409
        raise
    return jsonify({"message": "Film saved", "id": showcase_id, "slug": clean["slug"]}), 200


@showcase_bp.route("/api/showcase/<int:showcase_id>", methods=["DELETE"])
@permissions_required(MANAGE)
def showcase_delete(showcase_id):
    if not showcase.delete_showcase(showcase_id):
        return jsonify({"error": "Film not found"}), 404
    return jsonify({"message": "Film deleted"}), 200


@showcase_bp.route("/api/showcase/media", methods=["POST"])
@permissions_required(MANAGE)
def showcase_media_upload():
    data = request.get_json(silent=True) or {}
    try:
        raw = showcase.validate_media(data.get("image"))
    except showcase.ValidationError as e:
        return jsonify({"error": str(e)}), 400
    if not decode_avatar(raw):
        return jsonify({"error": "The image could not be read"}), 400
    media_id = showcase.insert_media(raw, get_current_user_id())
    # stored relative; the client prefixes the API origin
    return jsonify({"url": f"/api/showcase/media/{media_id}?v={showcase.media_version(raw)}"}), 201


@showcase_bp.route("/api/showcase/media/<int:media_id>", methods=["GET"])
def showcase_media_get(media_id):
    raw = showcase.get_media_raw(media_id)
    decoded = decode_avatar(raw)
    if not decoded:
        return jsonify({"error": "No image"}), 404
    mimetype, data = decoded
    etag = f'"{showcase.media_version(raw)}"'
    headers = {
        "Cache-Control": "public, max-age=31536000, immutable",
        "ETag": etag,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
        # served to <img> and to WebGL textures (the theatre screen) on the site origin
        "Cross-Origin-Resource-Policy": "cross-origin",
    }
    if request.headers.get("If-None-Match") == etag:
        return Response(status=304, headers=headers)
    return Response(data, mimetype=mimetype, headers=headers)
