from flask import g, session, request, jsonify
from functools import wraps

_UNSET = object()


def _current_account():
    """The signed-in user's account as the database reports it now, or None.

    Authorisation uses this, not the roles and permissions copied into the
    cookie at login, so a demotion, deletion or un-approval reaches existing
    sessions on their next request. A session issued before the account's
    session_version was bumped (logout) is no longer valid and is cleared.
    Loaded once per request; services.auth_operations caches it briefly.
    """
    account = g.get("_account", _UNSET)
    if account is not _UNSET:
        return account
    account = None
    user_id = session.get("user_id")
    if user_id is not None:
        import services.auth_operations as auth

        account = auth.get_account_state(user_id)
        if (
            account is None
            or not account.get("is_approved")
            or int(account.get("session_version") or 0) != int(session.get("sv") or 0)
        ):
            account = None
            session.clear()
    g._account = account
    return account


# Login required decorator
def login_required(f):
    @wraps(f)
    def decorated_function(*args, **kwargs):
        if _current_account() is None:
            return jsonify({"error": "Login required"}), 401
        return f(*args, **kwargs)

    return decorated_function


def _normalize_role(r):
    """Helper to produce consistent role strings for comparison."""
    if not r:
        return ""
    return str(r).strip().lower().replace("_", " ")


def _roles_match(required, user_roles):
    """True if any normalised required role is held. "client" matches every
    client role, and "crew" matches crew and department heads."""
    norm_user = {_normalize_role(r) for r in user_roles}
    if required & norm_user:
        return True
    for r in required:
        if r == "client" and any(u.startswith("client") for u in norm_user):
            return True
        if r == "crew" and any(u in ("crew", "department head") for u in norm_user):
            return True
    return False


# Check role decorator (case-insensitive & matches against all assigned DB roles)
def roles_required(*roles):
    norm_required = {_normalize_role(r) for r in roles}

    def decorator(f):
        @wraps(f)
        def decorated_function(*args, **kwargs):
            if request.method == "OPTIONS":
                return f(*args, **kwargs)

            account = _current_account()
            if account is None:
                return jsonify({"error": "Login required"}), 401

            if not _roles_match(norm_required, account["roles"]):
                return jsonify({"error": "Unauthorized"}), 403
            return f(*args, **kwargs)

        return decorated_function

    return decorator


# Check permission decorator
def permissions_required(*permissions):
    """Requires the user to have at least one of the specified DB permissions."""
    norm_required = {p.strip().lower() for p in permissions}

    def decorator(f):
        @wraps(f)
        def decorated_function(*args, **kwargs):
            if request.method == "OPTIONS":
                return f(*args, **kwargs)

            account = _current_account()
            if account is None:
                return jsonify({"error": "Login required"}), 401

            # Admins automatically have full access
            if "admin" in {_normalize_role(r) for r in account["roles"]}:
                return f(*args, **kwargs)

            user_permissions = {p.strip().lower() for p in account["permissions"]}
            if not (norm_required & user_permissions):
                return jsonify({"error": "Forbidden: missing required permission"}), 403
            return f(*args, **kwargs)

        return decorated_function

    return decorator


def set_user_session(user):
    """Stores the user's identity in the Flask session. Roles and permissions are
    not stored: authorisation reads them from the database (_current_account)."""
    session["user_id"] = user["id"]
    session["username"] = user["username"]
    session["theme_mode"] = user.get("theme_mode", "dark")
    # Ties the session to the account's current session_version (see _current_account).
    session["sv"] = int(user.get("session_version") or 0)
    g.pop("_account", None)


def clear_session():
    """Clears the current Flask session."""
    session.clear()
    g.pop("_account", None)


def get_current_user_id():
    """Returns the ID of the currently logged-in user, or None."""
    return session.get("user_id")


def get_current_user_role():
    """Returns the primary role of the currently logged-in user, or None."""
    roles = get_current_user_roles()
    return roles[0] if roles else None


def get_current_user_roles():
    """Returns all assigned DB roles of the currently logged-in user."""
    account = _current_account()
    return list(account["roles"]) if account else []


def get_current_user_permissions():
    """Returns all assigned DB permissions of the currently logged-in user."""
    account = _current_account()
    return list(account["permissions"]) if account else []


def is_logged_in():
    """Checks if a user is currently logged in with a still-valid session."""
    return _current_account() is not None


def has_role(*roles):
    """Helper to check if current user has any of the specified roles."""
    account = _current_account()
    if account is None:
        return False
    return _roles_match({_normalize_role(r) for r in roles}, account["roles"])


def has_permission(*permissions):
    """Helper to check if current user has any of the specified permissions."""
    account = _current_account()
    if account is None:
        return False
    if "admin" in {_normalize_role(r) for r in account["roles"]}:
        return True
    user_permissions = {p.strip().lower() for p in account["permissions"]}
    norm_required = {p.strip().lower() for p in permissions}
    return bool(norm_required & user_permissions)


def get_current_user_data():
    """Returns basic data for the logged-in user, including RBAC info, or None."""
    account = _current_account()
    if account is None:
        return None
    roles = list(account["roles"])
    return {
        "id": session.get("user_id"),
        "username": session.get("username"),
        "role": roles[0] if roles else "",
        "roles": roles,
        "permissions": list(account["permissions"]),
        "theme_mode": session.get("theme_mode", "dark"),
        "profile_image": "",
    }


