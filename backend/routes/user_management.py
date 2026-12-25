from flask import Blueprint, jsonify, request
import services.auth_operations as auth
from core.session_handler import (
    login_required,
    permissions_required,
    get_current_user_id,
    get_current_user_permissions,
    has_role,
)

user_mgmt_bp = Blueprint("user_management", __name__)


def _is_valid_role(role):
    if not role:
        return False
    all_roles = {r["name"].lower() for r in auth.get_all_roles()}
    clean = str(role).strip().lower().replace("_", " ")
    return clean in all_roles or str(role).strip().lower() in all_roles


def _norm_role(name):
    return str(name or "").strip().lower().replace("_", " ")


def _grants_admin(role):
    """True if role (a name or a numeric id, as update_user_role accepts) is Admin."""
    value = str(role).strip()
    try:
        role_id = int(value) if value.isdigit() else None
    except ValueError:  # superscript digits: str.isdigit() accepts them, int() does not
        role_id = None
    for r in auth.get_all_roles():
        if r["id"] == role_id or _norm_role(r["name"]) == _norm_role(value):
            return _norm_role(r["name"]) == "admin"
    return False


def _user_id(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _is_self(user_id):
    return user_id == _user_id(get_current_user_id())


def _admin_rank_denied(user_id, new_role=None):
    """403 unless the caller outranks the change: only an Admin may grant the
    Admin role or change, reject or delete an Admin account. Otherwise None."""
    if has_role("admin"):
        return None
    if new_role is not None and _grants_admin(new_role):
        return jsonify({"error": "Only an Admin can grant the Admin role"}), 403
    target = auth.get_account_state(user_id, use_cache=False)
    if target and any(_norm_role(r) == "admin" for r in target["roles"]):
        return jsonify({"error": "Only an Admin can change an Admin account"}), 403
    return None


_SELF_EDIT_ERROR = {"error": "You cannot change your own role or permissions"}


@user_mgmt_bp.route("/api/admin/pending-users", methods=["GET"])
@permissions_required("user.view")
def pending_users_get():
    return jsonify(auth.get_pending_users()), 200


@user_mgmt_bp.route("/api/admin/users", methods=["GET"])
@permissions_required("user.view")
def users_get():
    return jsonify(auth.get_all_users()), 200


@user_mgmt_bp.route("/api/clients", methods=["GET"])
@permissions_required("user.view", "project.view")
def clients_get():
    return jsonify(auth.get_clients()), 200


@user_mgmt_bp.route("/api/admin/approve-user", methods=["POST"])
@permissions_required("user.approve")
def approve_user_post():
    data = request.get_json() or {}
    user_id = _user_id(data.get("user_id"))
    role = data.get("role")
    if not user_id:
        return jsonify({"error": "user_id is required"}), 400
    denied = _admin_rank_denied(user_id, new_role=role if role else None)
    if denied:
        return denied
    try:
        if role:
            auth.update_user_role(user_id, role)
        auth.approve_user(user_id)
        return jsonify({"message": "User approved successfully"}), 200
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except Exception as e:
        import traceback
        traceback.print_exc()
        return jsonify({"error": "Server error", "detail": str(e)}), 500


@user_mgmt_bp.route("/api/admin/reject-user", methods=["POST"])
@permissions_required("user.reject")
def reject_user_post():
    data = request.get_json() or {}
    user_id = _user_id(data.get("user_id"))
    if not user_id:
        return jsonify({"error": "user_id is required"}), 400
    # Rejecting is for registrations awaiting approval; removing an approved
    # account goes through delete-user (and its own permission).
    target = auth.get_account_state(user_id, use_cache=False)
    if target is None:
        return jsonify({"error": "User not found"}), 404
    if target["is_approved"]:
        return jsonify({"error": "Only pending registrations can be rejected"}), 400
    denied = _admin_rank_denied(user_id)
    if denied:
        return denied
    auth.delete_user(user_id)
    return jsonify({"message": "User registration rejected and removed"}), 200


@user_mgmt_bp.route("/api/admin/delete-user", methods=["POST"])
@permissions_required("user.delete", "employee.delete")
def delete_user_post():
    data = request.get_json() or {}
    user_id = _user_id(data.get("user_id"))
    if not user_id:
        return jsonify({"error": "user_id is required"}), 400
    if user_id == 1:
        return jsonify({"error": "Cannot delete the primary admin account"}), 400
    denied = _admin_rank_denied(user_id)
    if denied:
        return denied
    auth.delete_user(user_id)
    return jsonify({"message": "User account deleted successfully"}), 200


@user_mgmt_bp.route("/api/admin/update-user-role", methods=["POST"])
@permissions_required("user.edit")
def update_user_role_post():
    data = request.get_json() or {}
    user_id = _user_id(data.get("user_id"))
    role = data.get("role")
    if not user_id or not role:
        return jsonify({"error": "user_id and role are required"}), 400
    if _is_self(user_id):
        return jsonify(_SELF_EDIT_ERROR), 403
    denied = _admin_rank_denied(user_id, new_role=role)
    if denied:
        return denied
    try:
        auth.update_user_role(user_id, role)
        return jsonify({"message": "User role updated successfully"}), 200
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except Exception as e:
        import traceback
        traceback.print_exc()
        return jsonify({"error": "Server error", "detail": str(e)}), 500


@user_mgmt_bp.route("/api/admin/roles", methods=["GET"])
@permissions_required("user.view")
def roles_get():
    return jsonify(auth.get_all_roles()), 200


@user_mgmt_bp.route("/api/admin/permissions", methods=["GET"])
@permissions_required("user.view")
def permissions_get():
    return jsonify(auth.get_all_permissions()), 200


@user_mgmt_bp.route("/api/crew", methods=["GET"])
@login_required
def get_crew_endpoint():
    return jsonify(auth.get_crew_users()), 200


@user_mgmt_bp.route("/api/admin/assign-client", methods=["POST"])
@permissions_required("user.edit", "project.edit")
def assign_client_post():
    data = request.get_json()
    user_id = data.get("user_id")
    project_id = data.get("project_id")
    if not user_id or not project_id:
        return jsonify({"error": "user_id and project_id are required"}), 400
    try:
        auth.assign_client_to_project(user_id, project_id)
        return jsonify({"message": "Client assigned to project successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@user_mgmt_bp.route("/api/admin/remove-client", methods=["POST"])
@permissions_required("user.edit", "project.edit")
def remove_client_post():
    data = request.get_json()
    user_id = data.get("user_id")
    project_id = data.get("project_id")
    if not user_id or not project_id:
        return jsonify({"error": "user_id and project_id are required"}), 400
    try:
        auth.remove_client_from_project(user_id, project_id)
        return jsonify({"message": "Client removed from project successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@user_mgmt_bp.route("/api/projects/<int:project_id>/clients", methods=["GET"])
@permissions_required("user.view", "project.view")
def project_clients_get(project_id):
    return jsonify(auth.get_project_clients(project_id)), 200


@user_mgmt_bp.route("/api/admin/users/<int:user_id>/permissions", methods=["GET"])
@permissions_required("user.permissions", "user.view", "user.edit")
def get_user_permissions_endpoint(user_id):
    try:
        detail = auth.get_user_permissions_detail(user_id)
        if not detail:
            return jsonify({"error": "User not found"}), 404
        return jsonify(detail), 200
    except Exception as e:
        return jsonify({"error": f"Failed to retrieve user permissions: {str(e)}"}), 500


@user_mgmt_bp.route("/api/admin/users/<int:user_id>/permissions", methods=["PUT"])
@permissions_required("user.permissions", "user.edit")
def update_user_permissions_endpoint(user_id):
    data = request.get_json() or {}
    grants = data.get("grants", [])
    revokes = data.get("revokes", [])
    if not all(isinstance(v, list) and all(isinstance(p, str) for p in v) for v in (grants, revokes)):
        return jsonify({"error": "grants and revokes must be lists of permission names"}), 400
    if _is_self(user_id):
        return jsonify(_SELF_EDIT_ERROR), 403
    denied = _admin_rank_denied(user_id)
    if denied:
        return denied
    if not has_role("admin"):
        not_held = sorted(set(grants) - set(get_current_user_permissions()))
        if not_held:
            return jsonify({"error": "You cannot grant permissions you do not have: " + ", ".join(not_held)}), 403
    try:
        auth.update_user_permissions(user_id, grants=grants, revokes=revokes)
        return jsonify({"message": "User permissions updated successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@user_mgmt_bp.route("/api/admin/users/<int:user_id>/permissions/reset", methods=["POST"])
@permissions_required("user.permissions", "user.edit")
def reset_user_permissions_endpoint(user_id):
    # Resetting can also restore permissions an Admin revoked, so it gets the same checks as editing.
    if _is_self(user_id):
        return jsonify(_SELF_EDIT_ERROR), 403
    denied = _admin_rank_denied(user_id)
    if denied:
        return denied
    try:
        auth.reset_user_permissions(user_id)
        return jsonify({"message": "User permissions reset to role defaults"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500
