import sys
import os
from flask import Flask, jsonify, request, g
from flask_cors import CORS
from flask_bcrypt import Bcrypt
from dotenv import load_dotenv
from werkzeug.exceptions import RequestEntityTooLarge

load_dotenv()

sys.path.append(os.path.dirname(os.path.abspath(__file__)))
from services.sanitizer import sanitize_data
from services.http_performance import apply_cache_and_compression
from services import app_cache

app = Flask(__name__)

# Intelligent Cookie Detection
is_production = os.getenv("FLASK_ENV") == "production"

# SECRET_KEY signs the session cookie that holds user roles/permissions.
# A known or default value would let anyone forge an admin session.
_secret_key = os.getenv("SECRET_KEY")
if not _secret_key:
    if is_production:
        raise RuntimeError("SECRET_KEY environment variable is required in production.")
    import secrets

    _secret_key = secrets.token_hex(32)
    print("WARNING: SECRET_KEY not set; using a temporary random key (sessions reset on restart).")
app.secret_key = _secret_key

cookie_settings = {
    "SESSION_COOKIE_HTTPONLY": True,
    "SESSION_COOKIE_SECURE": is_production,
    "SESSION_COOKIE_SAMESITE": "Lax",
}

if is_production:
    cookie_settings["SESSION_COOKIE_DOMAIN"] = ".visiondivision.lk"

# The cookie is shared across *.visiondivision.lk, so a second deployment
# (e.g. api-dev) must use its own name or it overwrites the live session.
_cookie_name = (os.getenv("SESSION_COOKIE_NAME") or "").strip()
if _cookie_name:
    cookie_settings["SESSION_COOKIE_NAME"] = _cookie_name

app.config.update(cookie_settings)

# Largest request body accepted (HTTP 413 above it). The biggest legitimate
# JSON bodies are image uploads: showcase media is capped at a 4 MiB data URL
# (services/showcase_operations.py), avatars and covers at 2 MB files (~2.7 MB
# base64). Every JSON body is parsed and sanitised before authentication.
app.config["MAX_CONTENT_LENGTH"] = 10 * 1024 * 1024

from core.cors_config import ALLOWED_ORIGINS, is_allowed_origin  # noqa: E402

CORS(app, supports_credentials=True, origins=ALLOWED_ORIGINS)

from flask import session  # noqa: E402
from core import rate_limit  # noqa: E402


@app.before_request
def enforce_rate_limit():
    """Reject clients that exceed the per-minute API limits (HTTP 429)."""
    if not rate_limit.is_enabled():
        return None
    key = rate_limit.client_key(session.get("user_id"), request.remote_addr)
    allowed, wait, _rule = rate_limit.check(request.method, request.path, key)
    if allowed:
        return None
    # The wait is in the body too: browsers hide Retry-After from cross-origin JS,
    # and the frontend already displays response.data.error.
    unit = "second" if wait == 1 else "seconds"
    resp = jsonify({
        "error": f"Too many requests. Please wait {wait} {unit} and try again.",
        "retry_after": wait,
    })
    resp.status_code = 429
    resp.headers["Retry-After"] = str(wait)
    return resp


@app.before_request
def sanitize_incoming_requests():
    """
    Defense-in-depth sanitization for all incoming JSON requests.
    Strips XSS vectors, script tags, dangerous protocols, and HTML markup
    before payloads reach route handlers, services, or the database.
    """
    if request.is_json:
        try:
            data = request.get_json(silent=True)
            if data is not None:
                sanitized = sanitize_data(data)
                request._cached_json = (sanitized, sanitized)
        except RequestEntityTooLarge:
            raise
        except RecursionError:
            # Nesting deeper than the sanitiser can walk; passing it on
            # unsanitised would let any markup inside it through.
            return jsonify({"error": "Request body is nested too deeply"}), 400
        except Exception:
            pass


@app.errorhandler(RequestEntityTooLarge)
def request_too_large(_err):
    limit_mb = app.config["MAX_CONTENT_LENGTH"] // (1024 * 1024)
    return jsonify({"error": f"Request is too large (limit {limit_mb} MB)"}), 413


from core.project_access import can_access_project  # noqa: E402
from core.session_handler import is_logged_in  # noqa: E402


@app.before_request
def enforce_project_assignment():
    """Clients and crew may only reach projects they are assigned to. Applied
    here to every route with <project_id> in its URL, reads and writes, so a
    new project route can't forget it. Login and permission checks stay in
    each route's decorators; anonymous requests are left to them (401)."""
    if request.method == "OPTIONS":
        return None
    project_id = (request.view_args or {}).get("project_id")
    if project_id is None or not is_logged_in():
        return None
    if not can_access_project(project_id):
        return jsonify({"error": "Unauthorized"}), 403
    return None


@app.after_request
def add_cors_headers(response):
    # Any successful write may change cached aggregates (reports, summaries).
    # Telemetry beacons write only to an in-memory buffer, so they are skipped.
    if (
        request.method in ("POST", "PUT", "PATCH", "DELETE")
        and response.status_code < 400
        and not request.path.startswith("/api/telemetry/")
    ):
        app_cache.clear()

    # Attach database query audit diagnostic headers
    try:
        db_count = getattr(g, "db_query_count", 0)
        db_time = getattr(g, "db_total_time_ms", 0.0)
        if db_count > 0:
            response.headers["X-DB-Queries"] = str(db_count)
            response.headers["X-DB-Time-MS"] = f"{db_time:.1f}"
            if db_count >= 10:
                print(f"[DB AUDIT ALERT] Potential N+1 query loop: {request.method} {request.path} executed {db_count} DB queries in {db_time:.1f}ms")
    except Exception:
        pass

    try:
        response = apply_cache_and_compression(response)
    except Exception:
        pass

    origin = request.headers.get("Origin")
    if origin:
        # Authorized origins (exact allowlist; see core/cors_config.py)
        if is_allowed_origin(origin):
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Credentials"] = "true"
            response.headers["Access-Control-Allow-Headers"] = (
                "Content-Type,Authorization,If-None-Match"
            )
            response.headers["Access-Control-Allow-Methods"] = (
                "GET,PUT,POST,DELETE,OPTIONS"
            )
    return response


from services.database import release_request_connections  # noqa: E402

# Return any DB connection a route forgot to close (e.g. on an exception) to
# the pool. Without this, each leak permanently shrinks the 2-connection pool
# and every later request in that worker waits ~5 s in get_connection().
app.teardown_appcontext(release_request_connections)


@app.route("/api/health")
def health():
    return (
        jsonify({"status": "healthy", "message": "Vision Division API is Online!"}),
        200,
    )


bcrypt = Bcrypt(app)


from routes.auth_management import auth_bp, init_auth
from routes.user_management import user_mgmt_bp
from routes.project_management import project_bp
from routes.budget_management import budget_bp
from routes.schedule_management import schedule_bp
from routes.milestone_management import milestone_bp
from routes.notifications_management import notifications_bp
from routes.telemetry import telemetry_bp
from routes.finance_management import finance_bp
from routes.showcase_management import showcase_bp

init_auth(bcrypt)

# Register Blueprints and Run Migrations
app.register_blueprint(auth_bp)
app.register_blueprint(user_mgmt_bp)
app.register_blueprint(project_bp)
app.register_blueprint(budget_bp)
app.register_blueprint(schedule_bp)
app.register_blueprint(milestone_bp)
app.register_blueprint(notifications_bp)
app.register_blueprint(telemetry_bp)
app.register_blueprint(finance_bp)
app.register_blueprint(showcase_bp)


@app.route("/", methods=["GET"])
def home():
    return jsonify({"message": "Budget API is active and running!"}), 200


if __name__ == "__main__":
    print("Server starting on port 5000...")
    try:
        from services.db_operations import (
            run_budget_migration,
            run_project_locations_migration,
            create_role_permissions,
            create_user_roles,
            sync_verified_levels_migration,
            run_indexing_migration,
        )
        from services.finance_migrations import run_finance_migrations

        run_finance_migrations()
        run_indexing_migration()
        run_budget_migration()
        run_project_locations_migration()
        create_role_permissions()
        create_user_roles()
        sync_verified_levels_migration()
        print("Startup migrations successfully completed.")
    except Exception as e:
        print("Error running migrations on startup:", e)

    print("Server started on port 5000")
    debug_mode = os.getenv("FLASK_DEBUG", "False").lower() in ("true", "1")
    # use_reloader=False prevents subprocess duplication on Windows that locks the remote MySQL pool
    app.run(debug=debug_mode, host="127.0.0.1", port=5000, use_reloader=False)
