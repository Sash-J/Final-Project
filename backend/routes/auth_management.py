import services.auth_operations as auth
from routes.notifications_management import notify_all_admins
from services.avatar import avatar_url, avatar_version, decode_avatar, is_served_image_url
from core import login_throttle
import re
from flask import Blueprint, Response, jsonify, request
from core.session_handler import (
    login_required,
    set_user_session,
    clear_session,
    get_current_user_data,
)

auth_bp = Blueprint("auth_management", __name__)

# Bcrypt instance injected by app.py via init_auth(bcrypt)
_bcrypt = None


def init_auth(bcrypt_instance):
    global _bcrypt
    _bcrypt = bcrypt_instance


def validate_register_data(username, password, role, full_name, telephone, address, gender=None):
    """Deep validation of registration data before database insertion."""

    # Username Validation
    if not re.match(r"^[a-zA-Z_]+$", username):
        return "Username can only contain letters and underscores."

    # Pass Validation
    if " " in password:
        return "Password cannot contain spaces."
    if len(password) < 8 or len(password) > 20:
        return "Password must be between 8 and 20 characters."
    if not any(c.isupper() for c in password) or not any(c.islower() for c in password):
        return "Password must contain both uppercase and lowercase letters."

    num_count = len(re.findall(r"\d", password))
    if num_count > 4:
        return "Password can contain at most 4 numbers."

    special_count = len(re.findall(r"[^a-zA-Z0-9\s]", password))
    if special_count != 1:
        return "Password must contain exactly one special character."

    # Role Guard: dynamically validate against DB assignable roles
    assignable_roles = [r["name"].lower() for r in auth.get_assignable_roles()]
    r_check = role.strip().lower().replace("_", " ")
    if r_check not in assignable_roles and role.strip().lower() not in assignable_roles:
        return "Forbidden role selection."

    # Gender validation (if provided)
    if gender and str(gender).strip().lower() not in ["male", "female", "other", "prefer_not_to_say", "prefer not to say"]:
        return "Invalid gender selection."

    # Metadata Validation
    if len(full_name) > 100:
        return "Full Name is too long (max 100 characters)."
    if not re.match(r"^[a-zA-Z\s]+$", full_name):
        return "Full Name can only contain letters and spaces."

    # Telephone Validation
    clean_phone = re.sub(r"[\s\-()]+", "", telephone)
    if not re.match(r"^\+?\d{10,15}$", clean_phone):
        return "Please enter a valid telephone number (10-15 digits)."

    # Address Validation
    if any(char in address for char in "<>{}[]"):
        return "Address contains prohibited special characters."

    return None


@auth_bp.route("/api/auth/registration-roles", methods=["GET"])
def get_registration_roles():
    """Returns roles allowed for self-registration."""
    roles = auth.get_assignable_roles()
    return jsonify(roles), 200


@auth_bp.route("/api/auth/me", methods=["GET"])
@login_required
def get_current_user():
    from flask import session

    user_id = session.get("user_id")
    user_data = get_current_user_data() or {}
    roles, permissions = auth.get_user_roles_and_permissions(user_id)

    return (
        jsonify(
            {
                "user": user_data,
                "roles": roles,
                "permissions": permissions,
            }
        ),
        200,
    )

# Auth Routes
_dummy_hash = None


def _check_password(user, username, password):
    """bcrypt check that costs the same whether or not the user exists, so
    response time doesn't reveal valid usernames."""
    global _dummy_hash
    if user and user["username"] == username and user.get("password_hash"):
        return _bcrypt.check_password_hash(user["password_hash"], password)
    if _dummy_hash is None:
        _dummy_hash = _bcrypt.generate_password_hash("timing-equaliser").decode("utf-8")
    _bcrypt.check_password_hash(_dummy_hash, password)
    return False


@auth_bp.route("/api/login", methods=["POST"])
def login():
    data = request.get_json(silent=True) or {}
    username = data.get("username")
    password = data.get("password")
    client_ip = request.remote_addr

    wait = login_throttle.retry_after(client_ip, username)
    if wait:
        resp = jsonify({"error": f"Too many failed login attempts. Try again in {wait // 60 + 1} minute(s)."})
        resp.headers["Retry-After"] = str(wait)
        return resp, 429

    if not isinstance(username, str) or not isinstance(password, str) or not username or not password:
        login_throttle.record_failure(client_ip, username if isinstance(username, str) else None)
        return jsonify({"error": "Invalid credentials"}), 401

    user = auth.get_user_by_username(username)
    if _check_password(user, username, password):
        login_throttle.record_success(username)
        if user["username"].lower() == "admin" and user.get("role") is None:
            auth.update_user_role(user["id"], "admin")
            user["role"] = "admin"
            
        if user["username"].lower() == "manager" and user.get("role") is None:
            auth.update_user_role(user["id"], "manager")
            user["role"] = "manager"
            
        if not user.get("is_approved"):
            return (
                jsonify({"error": "Your account is pending admin approval"}),
                403,
            )

        roles, permissions = auth.get_user_roles_and_permissions(user["id"])
        user["roles"] = roles
        user["permissions"] = permissions
        set_user_session(user)

        profile = auth.get_user_profile(user["id"])
        primary_role = roles[0] if roles else (user.get("role") or "")
        return (
            jsonify(
                {
                    "message": "Logged in successfully",
                    "user": {
                        "id": user["id"],
                        "username": user["username"],
                        "role": primary_role,
                        "roles": roles,
                        "permissions": permissions,
                        "theme_mode": user.get("theme_mode", "dark"),
                        "profile_image": (
                            avatar_url(user["id"], profile.get("profile_image")) if profile else ""
                        ),
                    },
                }
            ),
            200,
        )
    # No sleep here: it held a whole worker process per failed attempt.
    # Brute force is limited by core/login_throttle.py instead (HTTP 429).
    login_throttle.record_failure(client_ip, username)
    return jsonify({"error": "Invalid credentials"}), 401


@auth_bp.route("/api/logout", methods=["POST"])
def logout():
    clear_session()
    return jsonify({"message": "Logged out successfully"}), 200


@auth_bp.route("/api/me", methods=["GET"])
def get_me():
    from flask import session

    user_data = get_current_user_data()
    if user_data:
        user_id = session.get("user_id")
        profile = auth.get_user_profile(user_id)
        if profile:
            user_data["profile_image"] = avatar_url(user_id, profile.get("profile_image"))
        roles, permissions = auth.get_user_roles_and_permissions(user_id)
        user_data["roles"] = roles
        user_data["permissions"] = permissions
        session["user_roles"] = roles
        session["user_permissions"] = permissions
        if roles:
            session["user_role"] = roles[0]
        return (
            jsonify(
                {
                    "logged_in": True,
                    "user": user_data,
                    "roles": roles,
                    "permissions": permissions,
                }
            ),
            200,
        )
    return jsonify({"logged_in": False}), 200


@auth_bp.route("/api/check-connection", methods=["GET"])
def check_connection():
    try:
        auth.get_user_by_username("ping")
        return (
            jsonify(
                {
                    "status": "Database connection OK",
                    "message": "Backend is online and communicating with MySQL.",
                }
            ),
            200,
        )
    except Exception as e:
        return jsonify({"status": "Database connection FAILED", "error": str(e)}), 500


@auth_bp.route("/api/register", methods=["POST"])
def register():
    data = request.get_json() or {}
    username = data.get("username", "").strip()
    password = data.get("password")
    role = data.get("role", "Client").strip()
    full_name = data.get("full_name", "").strip()
    address = data.get("address", "").strip()
    telephone = data.get("telephone", "").strip()
    gender = data.get("gender", "").strip().lower()
    skill = data.get("skill", "").strip()

    if not username or not password:
        return jsonify({"error": "Username and password are required"}), 400

    # security check, help from ChatGPT
    validation_error = validate_register_data(
        username, password, role, full_name, telephone, address, gender=gender
    )
    if validation_error:
        return jsonify({"error": validation_error}), 400

    existing_user = auth.get_user_by_username(username)
    if existing_user:
        return jsonify({"error": "Username already exists"}), 400

    # Determine initial verification level per role matrix
    v_level = auth.get_tier_for_role(role)

    hashed = _bcrypt.generate_password_hash(password).decode("utf-8")
    new_user_id = auth.create_user(
        username=username,
        password_hash=hashed,
        role=role,
        is_approved=0,
        full_name=full_name,
        address=address,
        telephone=telephone,
        gender=gender,
        skill=skill,
        verified_level=v_level,
    )
    notify_all_admins(f"New user registered: {username} ({role}). Awaiting approval.", "info")
    return (
        jsonify(
            {
                "message": "Registration successful. Pending admin approval.",
                "id": new_user_id,
            }
        ),
        201,
    )


@auth_bp.route("/api/users/<int:user_id>/avatar", methods=["GET"])
@login_required
def get_user_avatar(user_id):
    """Serve a stored avatar as an image. URLs carry ?v=<content hash>, so the
    browser may cache them indefinitely; a new upload changes the URL."""
    raw = auth.get_user_avatar_raw(user_id)
    decoded = decode_avatar(raw)
    if not decoded:
        return jsonify({"error": "No avatar"}), 404
    mimetype, data = decoded
    etag = f'"{avatar_version(raw)}"'
    headers = {
        "Cache-Control": "private, max-age=31536000, immutable",
        "ETag": etag,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
    }
    if request.headers.get("If-None-Match") == etag:
        return Response(status=304, headers=headers)
    return Response(data, mimetype=mimetype, headers=headers)


@auth_bp.route("/api/profile", methods=["GET"])
@login_required
def get_profile():
    from core.session_handler import get_current_user_id

    user_id = get_current_user_id()
    profile = auth.get_user_profile(user_id)
    if not profile:
        return jsonify({"error": "User not found"}), 404
    return jsonify(profile), 200


@auth_bp.route("/api/profile", methods=["PUT"])
@login_required
def update_profile():
    from flask import session
    from core.session_handler import get_current_user_id

    user_id = get_current_user_id()
    data = request.get_json() or {}

    username = data.get("username", "").strip()
    full_name = data.get("full_name", "").strip()
    email = data.get("email", "").strip()
    new_password = data.get("password")

    if not username:
        return jsonify({"error": "Username is required"}), 400

    # Validate Username format
    if not re.match(r"^[a-zA-Z0-9_]+$", username):
        return (
            jsonify(
                {"error": "Username can only contain letters, numbers and underscores."}
            ),
            400,
        )

    if email and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        return jsonify({"error": "Please enter a valid email address format"}), 400

    # Check if username is taken by someone else
    existing = auth.get_user_by_username(username)
    if existing and existing["id"] != user_id:
        return jsonify({"error": "Username already taken"}), 400

    hashed_pass = None
    if new_password:
        if " " in new_password:
            return jsonify({"error": "Password cannot contain spaces"}), 400
        if len(new_password) < 8 or len(new_password) > 20:
            return (
                jsonify({"error": "Password must be between 8 and 20 characters"}),
                400,
            )
        if not any(c.isupper() for c in new_password) or not any(c.islower() for c in new_password):
            return (
                jsonify({"error": "Password must contain both uppercase and lowercase letters"}),
                400,
            )
        hashed_pass = _bcrypt.generate_password_hash(new_password).decode("utf-8")

    try:
        current_profile = auth.get_user_profile(user_id)
        existing_theme = (
            current_profile.get("theme_mode", "dark") if current_profile else "dark"
        )

        db_data = {
            "username": username,
            "full_name": full_name,
            "email": email,
            # A served avatar URL echoed back by a client means "unchanged".
            "profile_image": (
                current_profile.get("profile_image") if current_profile else None
            )
            if is_served_image_url(data.get("profile_image"))
            else data.get("profile_image"),
            "theme_mode": data.get("theme_mode", existing_theme),
            "email_notifications": 1 if data.get("email_notifications") else 0,
            "pause_notifications": 1 if data.get("pause_notifications") else 0,
        }
        auth.update_user_profile(user_id, db_data, hashed_pass)
        session["username"] = username
        session["theme_mode"] = db_data["theme_mode"]
        return jsonify({"message": "Profile updated successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@auth_bp.route("/api/profile/theme", methods=["PUT"])
@login_required
def update_theme():
    from flask import session
    from core.session_handler import get_current_user_id

    user_id = get_current_user_id()
    data = request.get_json() or {}
    theme_mode = data.get("theme_mode", "dark")
    if theme_mode not in ["light", "dark"]:
        return jsonify({"error": "Invalid theme mode"}), 400
    try:
        auth.update_user_theme(user_id, theme_mode)
        session["theme_mode"] = theme_mode
        return jsonify({"message": "Theme updated successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500
