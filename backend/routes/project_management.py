import re
from flask import Blueprint, Response, jsonify, request
from flask_cors import cross_origin
from core.cors_config import ALLOWED_ORIGINS
from routes.notifications_management import notify_all_admins
import services.db_operations as db
import services.auth_operations as auth
from services.avatar import avatar_version, decode_avatar, is_served_image_url
try:
    from services.query_auditor import get_performance_audit_summary
except ImportError:
    from backend.services.query_auditor import get_performance_audit_summary
from core.session_handler import (
    permissions_required,
    login_required,
    get_current_user_id,
    has_permission,
    has_role,
)
from core.project_access import accessible_project_ids, can_access_project

project_bp = Blueprint("project_management", __name__)


def _scoped_child_denied(project_id_of, child_id):
    """Clients and crew are limited to their assigned projects (app.py checks
    URLs with a project id). These routes name a department or equipment item
    instead, so resolve its project: 404 if it doesn't exist, 403 if it is on
    another project. Staff aren't limited and skip the lookup."""
    if accessible_project_ids() is None:
        return None
    project_id = project_id_of(child_id)
    if project_id is None:
        return jsonify({"error": "Not found"}), 404
    if not can_access_project(project_id):
        return jsonify({"error": "Unauthorized"}), 403
    return None


def _route_on_unassigned_project(route_id):
    """True if route_id is an existing map route on a project the caller can't
    reach. The URL's project is checked centrally, but the route id isn't tied to it."""
    if accessible_project_ids() is None:
        return False
    owner = db.get_map_route_project_id(route_id)
    return owner is not None and not can_access_project(owner)


@project_bp.route("/getTable", methods=["GET"])
@permissions_required("project.view")
def getTable():
    return jsonify({"tables": db.get_tables()}), 200


@project_bp.route("/api/audit/database-performance", methods=["GET"])
@permissions_required("project.view")
def database_performance_audit_get():
    """Returns database query performance metrics and slow query audit history."""
    return jsonify(get_performance_audit_summary()), 200


@project_bp.route("/api/projects", methods=["GET"])
@permissions_required("project.view")
def projects_get():
    user_id = get_current_user_id()
    if not has_role("admin", "manager", "director"):
        if has_role("client"):
            return jsonify(auth.get_client_projects(user_id)), 200
        elif has_role("crew"):
            return jsonify(auth.get_crew_projects(user_id)), 200
    return jsonify(db.get_projects()), 200


@project_bp.route("/api/projects/<int:project_id>", methods=["GET"])
@permissions_required("project.view")
def project_detail_get(project_id):
    user_id = get_current_user_id()
    if not has_role("admin", "manager", "director"):
        if has_role("client"):
            client_project_ids = auth.get_client_project_ids(user_id)
            if project_id not in client_project_ids:
                return jsonify({"error": "Unauthorized"}), 403
        elif has_role("crew"):
            crew_project_ids = auth.get_crew_project_ids(user_id)
            if project_id not in crew_project_ids:
                return jsonify({"error": "Unauthorized"}), 403
    project = db.get_project_by_id(project_id)
    if not project:
        return jsonify({"error": "Project not found"}), 404
    return jsonify(project), 200


@project_bp.route("/api/projects/<int:project_id>/image", methods=["GET"])
@permissions_required("project.view")
def project_image_get(project_id):
    """Serve a project's cover image. URLs carry ?v=<content hash> so the
    browser can cache them indefinitely; a new upload changes the URL."""
    raw = db.get_project_image_raw(project_id)
    decoded = decode_avatar(raw)
    if not decoded:
        return jsonify({"error": "No image"}), 404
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


@project_bp.route("/api/projects", methods=["POST"])
@permissions_required("project.create")
def projects_post():
    data = request.get_json()
    project_name = data.get("project_name", "").strip()
    code_name = data.get("code_name", "").strip() or None
    start_date = data.get("start_date") or None
    end_date = data.get("end_date") or None
    color = data.get("color", "#00c6e6")

    if not project_name or len(project_name) < 2 or len(project_name) > 100:
        return jsonify({"error": "Project name must be between 2 and 100 characters"}), 400

    if code_name and len(code_name) > 30:
        return jsonify({"error": "Code name cannot exceed 30 characters"}), 400

    if start_date and not re.match(r"^\d{4}-\d{2}-\d{2}$", str(start_date).strip()):
        return jsonify({"error": "Start date must be in YYYY-MM-DD format"}), 400

    if end_date and not re.match(r"^\d{4}-\d{2}-\d{2}$", str(end_date).strip()):
        return jsonify({"error": "Target delivery date must be in YYYY-MM-DD format"}), 400

    if start_date and end_date and str(end_date).strip() < str(start_date).strip():
        return jsonify({"error": "Target delivery date cannot precede project start date"}), 400

    existing_project = db.check_color_exists(color)
    if existing_project:
        return (
            jsonify(
                {"error": f"Color already assigned to project: {existing_project}"}
            ),
            400,
        )

    project_image_input = data.get("project_image") or data.get("project_image_url")
    project_image_url = None
    if project_image_input:
        img_str = str(project_image_input).strip()
        if img_str.startswith("image/"):
            img_str = f"data:{img_str}"
        if img_str:
            project_image_url = img_str
    
    route_locations = data.get("route_locations", [])

    # Keyword args: a stray positional `location` (no such column) previously
    # overflowed the signature and made every project creation fail with 500.
    new_id = db.insert_project(
        project_name,
        code_name=code_name,
        start_date=start_date,
        end_date=end_date,
        color=color,
        project_image=project_image_url,
        route_locations=route_locations,
    )

    raw_clients = data.get("client_ids", [])
    if isinstance(raw_clients, (int, str)):
        raw_clients = [raw_clients]
    if isinstance(raw_clients, list):
        for c_id in raw_clients:
            try:
                auth.assign_client_to_project(int(c_id), new_id)
            except Exception as e:
                print(f"Error assigning client {c_id} to project {new_id}:", e)

    raw_crew = data.get("crew_ids", [])
    if isinstance(raw_crew, (int, str)):
        raw_crew = [raw_crew]
    if isinstance(raw_crew, list):
        for cr_id in raw_crew:
            try:
                auth.assign_crew_to_project(int(cr_id), new_id)
            except Exception as e:
                print(f"Error assigning crew {cr_id} to project {new_id}:", e)

    notify_all_admins(f"New project created: {project_name}.", "info")
    return jsonify({"message": "Project added successfully", "id": new_id}), 201


@project_bp.route("/api/projects/<int:project_id>/status", methods=["PUT"])
@login_required
def update_project_status_endpoint(project_id):
    user_id = get_current_user_id()
    data = request.get_json()
    status = data.get("status")
    if status not in ["in_progress", "completed"]:
        return jsonify({"error": "Invalid status"}), 400

    has_perm = has_permission("project.status", "project.edit")
    is_assigned_client = has_role("client") and user_id in auth.get_project_clients(project_id)
    if not (has_perm or is_assigned_client):
        return jsonify({"error": "Forbidden: missing permission to update status"}), 403

    try:
        db.update_project_status(project_id, status)
        return jsonify({"message": f"Project marked as {status}"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@project_bp.route("/api/projects/<int:project_id>", methods=["PUT"])
@permissions_required("project.edit")
@cross_origin(supports_credentials=True, origins=ALLOWED_ORIGINS)
def projects_put(project_id):
    try:
        data = request.get_json()
        project_name = data.get("project_name", "").strip()
        code_name = data.get("code_name", "").strip() or None
        start_date = data.get("start_date") or None
        end_date = data.get("end_date") or None
        color = data.get("color", "#00c6e6")

        if not project_name or len(project_name) < 2 or len(project_name) > 100:
            return jsonify({"error": "Project name must be between 2 and 100 characters"}), 400

        if code_name and len(code_name) > 30:
            return jsonify({"error": "Code name cannot exceed 30 characters"}), 400

        if start_date and not re.match(r"^\d{4}-\d{2}-\d{2}$", str(start_date).strip()):
            return jsonify({"error": "Start date must be in YYYY-MM-DD format"}), 400

        if end_date and not re.match(r"^\d{4}-\d{2}-\d{2}$", str(end_date).strip()):
            return jsonify({"error": "Target delivery date must be in YYYY-MM-DD format"}), 400

        if start_date and end_date and str(end_date).strip() < str(start_date).strip():
            return jsonify({"error": "Target delivery date cannot precede project start date"}), 400

        existing_project = db.check_color_exists(color, exclude_project_id=project_id)
        if existing_project:
            return (
                jsonify(
                    {"error": f"Color already assigned to project: {existing_project}"}
                ),
                400,
            )
        # Handle cover image persistence on project update
        project_image_url = None
        incoming_img = data.get("project_image") if "project_image" in data else data.get("project_image_url")
        if ("project_image" in data or "project_image_url" in data) and not is_served_image_url(incoming_img):
            if incoming_img:
                img_str = str(incoming_img).strip()
                if img_str.startswith("image/"):
                    img_str = f"data:{img_str}"
                project_image_url = img_str
            else:
                project_image_url = None
        else:
            # Not in payload (or our served URL echoed back): keep the stored image.
            project_image_url = db.get_project_image_raw(project_id)
            
        route_locations = data.get("route_locations")
        
        db.update_project(
            project_id,
            project_name,
            code_name,
            start_date,
            end_date,
            color,
            project_image_url,
            route_locations,
        )

        raw_clients = data.get("client_ids", [])
        if isinstance(raw_clients, (int, str)):
            raw_clients = [raw_clients]
        if isinstance(raw_clients, list):
            auth.clear_project_clients(project_id)
            for c_id in raw_clients:
                try:
                    auth.assign_client_to_project(int(c_id), project_id)
                except Exception as e:
                    print(f"Error assigning client {c_id} to project {project_id}:", e)

        # assign crew
        raw_crew = data.get("crew_ids", [])
        if isinstance(raw_crew, (int, str)):
            raw_crew = [raw_crew]
        if isinstance(raw_crew, list):
            auth.clear_project_crew(project_id)
            for cr_id in raw_crew:
                try:
                    auth.assign_crew_to_project(int(cr_id), project_id)
                except Exception as e:
                    print(f"Error assigning crew {cr_id} to project {project_id}:", e)

        return jsonify({"message": "Project updated successfully"}), 200
    except Exception as e:
        import traceback

        traceback.print_exc()
        return jsonify({"error": str(e)}), 500


@project_bp.route("/api/projects/<int:project_id>", methods=["DELETE"])
@permissions_required("project.delete")
def projects_delete(project_id):
    try:
        db.delete_project(project_id)
        return jsonify({"message": "Project deleted successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@project_bp.route("/api/projects/<int:project_id>/hierarchy", methods=["PUT"])
@permissions_required(
    "production.edit",
    "hierarchy.node.edit",
    "hierarchy.node.add",
    "hierarchy.node.delete",
    "hierarchy.node.drag",
    "hierarchy.delete",
)
@cross_origin(supports_credentials=True, origins=ALLOWED_ORIGINS)
def update_project_hierarchy_endpoint(project_id):
    import json
    data = request.get_json()
    hierarchy_data = data.get("hierarchyData")
    try:
        hierarchy_str = json.dumps(hierarchy_data) if hierarchy_data else None
        db.update_project_crew_hierarchy(project_id, hierarchy_str)
        return jsonify({"message": "Hierarchy updated successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@project_bp.route("/api/projects/<int:project_id>/equipment", methods=["PUT"])
@permissions_required("production.edit")
@cross_origin(supports_credentials=True, origins=ALLOWED_ORIGINS)
def update_project_equipment_endpoint(project_id):
    import json
    data = request.get_json()
    equipment_data = data.get("equipmentData")
    try:
        equipment_str = json.dumps(equipment_data) if equipment_data else None
        db.update_project_equipment(project_id, equipment_str)
        return jsonify({"message": "Equipment updated successfully"}), 200
    except Exception as e:
        with open('api_error.log', 'a') as f:
            f.write(f"ERROR: {str(e)}\\n")
            import traceback
            f.write(traceback.format_exc())
        return jsonify({"error": str(e)}), 500


# Payments
@project_bp.route("/api/projects/<int:project_id>/payments", methods=["GET"])
@permissions_required("finance.view")
def get_project_payments(project_id):
    try:
        payments = db.get_payments_for_project(project_id)
        return jsonify(payments), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@project_bp.route("/api/finance/signatories", methods=["GET"])
@permissions_required("finance.view")
def get_finance_signatories():
    try:
        signatories = db.get_eligible_signatories()
        return jsonify(signatories), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@project_bp.route("/api/projects/<int:project_id>/payments", methods=["POST"])
@permissions_required("finance.edit")
def post_project_payment(project_id):
    try:
        data = request.get_json()
        amount = data.get("amount")
        payment_date = data.get("payment_date")
        notes = data.get("notes", "")
        bank_ref = data.get("bank_ref")
        payment_method = data.get("payment_method", "Bank Transfer")
        description = data.get("description")
        signatory_id = data.get("signatory_id")
        signatory_name = data.get("signatory_name")
        signatory_role = data.get("signatory_role")

        if amount is None or not payment_date:
            return jsonify({"error": "Amount and Payment Date are required"}), 400

        try:
            amount_val = float(amount)
        except (ValueError, TypeError):
            return jsonify({"error": "Payment amount must be a valid number"}), 400

        if amount_val <= 0:
            return jsonify({"error": "Payment amount must be greater than 0"}), 400

        if amount_val > 1000000000:
            return jsonify({"error": "Payment amount exceeds maximum allowable limit (1,000,000,000)"}), 400

        payment_date_str = str(payment_date).strip()
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", payment_date_str):
            return jsonify({"error": "Payment date must be in YYYY-MM-DD format"}), 400

        if description and len(str(description).strip()) > 150:
            return jsonify({"error": "Description cannot exceed 150 characters"}), 400

        if bank_ref and len(str(bank_ref).strip()) > 50:
            return jsonify({"error": "Bank reference cannot exceed 50 characters"}), 400

        new_id = db.insert_payment(
            project_id, amount_val, payment_date_str, notes, bank_ref, payment_method, description,
            signatory_id=signatory_id, signatory_name=signatory_name, signatory_role=signatory_role
        )
        return jsonify({"message": "Payment recorded successfully", "id": new_id}), 201
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@project_bp.route("/api/projects/<int:project_id>/payments/<int:payment_id>", methods=["PUT"])
@permissions_required("finance.edit")
def put_project_payment(project_id, payment_id):
    try:
        data = request.get_json()
        amount = data.get("amount")
        payment_date = data.get("payment_date")
        notes = data.get("notes")
        bank_ref = data.get("bank_ref")
        payment_method = data.get("payment_method")
        description = data.get("description")
        signatory_id = data.get("signatory_id")
        signatory_name = data.get("signatory_name")
        signatory_role = data.get("signatory_role")

        published_to_client = data.get("published_to_client")
        transmittal_note = data.get("transmittal_note")

        if amount is not None:
            try:
                amount_val = float(amount)
                if amount_val <= 0:
                    return jsonify({"error": "Payment amount must be greater than 0"}), 400
                if amount_val > 1000000000:
                    return jsonify({"error": "Payment amount exceeds maximum allowable limit (1,000,000,000)"}), 400
                amount = amount_val
            except (ValueError, TypeError):
                return jsonify({"error": "Payment amount must be a valid number"}), 400

        if payment_date is not None:
            payment_date_str = str(payment_date).strip()
            if not re.match(r"^\d{4}-\d{2}-\d{2}$", payment_date_str):
                return jsonify({"error": "Payment date must be in YYYY-MM-DD format"}), 400
            payment_date = payment_date_str

        if description is not None and len(str(description).strip()) > 150:
            return jsonify({"error": "Description cannot exceed 150 characters"}), 400

        if bank_ref is not None and len(str(bank_ref).strip()) > 50:
            return jsonify({"error": "Bank reference cannot exceed 50 characters"}), 400

        db.update_payment(
            payment_id, project_id, amount, payment_date, notes, bank_ref, payment_method, description,
            signatory_id=signatory_id, signatory_name=signatory_name, signatory_role=signatory_role,
            published_to_client=published_to_client
        )

        if published_to_client is True:
            try:
                from routes.notifications_management import create_notifications
                client_ids = auth.get_project_clients(project_id)
                proj = db.get_project_by_id(project_id) or {}
                p_name = proj.get("project_name", "Project")
                note_suffix = f" Note: {transmittal_note}" if transmittal_note else ""
                create_notifications(
                    client_ids,
                    f"Official payment confirmation receipt has been published for {p_name}.{note_suffix}",
                    "success"
                )
            except Exception as notify_err:
                print(f"Notice: Failed to dispatch payment publication notifications: {notify_err}")
        return jsonify({"message": "Payment updated successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@project_bp.route("/api/projects/<int:project_id>/crew", methods=["GET"])
@permissions_required("project.view")
def get_project_crew_members(project_id):
    try:
        return jsonify(auth.get_project_crew_profiles(project_id)), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500

# --- EQUIPMENT RELATIONAL DB ENDPOINTS ---

@project_bp.route("/api/projects/<int:project_id>/equipment_full", methods=["GET"])
@permissions_required("production.view", "equipment.view")
def get_project_equipment_full(project_id):
    try:
        data = db.get_project_equipment_full(project_id)
        return jsonify(data), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@project_bp.route("/api/projects/<int:project_id>/departments", methods=["POST"])
@permissions_required("equipment.edit", "production.edit")
def create_equipment_department(project_id):
    data = request.get_json()
    name = data.get('name', 'New Department')
    try:
        dept = db.create_equipment_department(project_id, name)
        return jsonify(dept), 201
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@project_bp.route("/api/departments/<int:department_id>", methods=["PUT"])
@permissions_required("equipment.edit", "production.edit")
def update_equipment_department(department_id):
    denied = _scoped_child_denied(db.get_equipment_department_project_id, department_id)
    if denied:
        return denied
    data = request.get_json()
    name = data.get('name')
    if not name:
        return jsonify({"error": "Name required"}), 400
    try:
        db.update_equipment_department(department_id, name)
        return jsonify({"success": True}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@project_bp.route("/api/departments/<int:department_id>", methods=["DELETE"])
@permissions_required("equipment.edit", "production.edit")
def delete_equipment_department(department_id):
    denied = _scoped_child_denied(db.get_equipment_department_project_id, department_id)
    if denied:
        return denied
    try:
        db.delete_equipment_department(department_id)
        return jsonify({"success": True}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@project_bp.route("/api/departments/<int:department_id>/items", methods=["POST"])
@permissions_required("equipment.edit", "production.edit")
def create_equipment_item(department_id):
    denied = _scoped_child_denied(db.get_equipment_department_project_id, department_id)
    if denied:
        return denied
    data = request.get_json()
    name = data.get('name', 'New Equipment')
    qty = data.get('qty', 1)
    try:
        item = db.create_equipment_item(department_id, name, qty)
        return jsonify(item), 201
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@project_bp.route("/api/equipment/<int:item_id>", methods=["PUT"])
@permissions_required("equipment.edit", "production.edit")
def update_equipment_item(item_id):
    denied = _scoped_child_denied(db.get_equipment_item_project_id, item_id)
    if denied:
        return denied
    data = request.get_json()
    name = data.get('name')
    qty = data.get('qty')
    try:
        db.update_equipment_item(item_id, name, qty)
        return jsonify({"success": True}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@project_bp.route("/api/equipment/<int:item_id>", methods=["DELETE"])
@permissions_required("equipment.edit", "production.edit")
def delete_equipment_item(item_id):
    denied = _scoped_child_denied(db.get_equipment_item_project_id, item_id)
    if denied:
        return denied
    try:
        db.delete_equipment_item(item_id)
        return jsonify({"success": True}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@project_bp.route("/api/projects/<int:project_id>/routes/<string:route_id>", methods=["PUT"])
@permissions_required("map.route.edit", "map.route.create", "project.edit")
@cross_origin(supports_credentials=True, origins=ALLOWED_ORIGINS)
def update_route(project_id, route_id):
    if _route_on_unassigned_project(route_id):
        return jsonify({"error": "Unauthorized"}), 403
    route_data = request.json
    try:
        from services.db_operations import update_project_route
        update_project_route(project_id, route_id, route_data)
        return jsonify({"status": "success", "message": "Route updated successfully"})
    except Exception as e:
        print(f"Error updating route: {e}")
        return jsonify({"status": "error", "message": str(e)}), 500

@project_bp.route("/api/projects/<int:project_id>/routes/<string:route_id>", methods=["DELETE"])
@permissions_required("map.route.delete", "project.edit")
@cross_origin(supports_credentials=True, origins=ALLOWED_ORIGINS)
def delete_route(project_id, route_id):
    if _route_on_unassigned_project(route_id):
        return jsonify({"error": "Unauthorized"}), 403
    try:
        from services.db_operations import delete_project_route
        delete_project_route(project_id, route_id)
        return jsonify({"status": "success", "message": "Route deleted successfully"})
    except Exception as e:
        print(f"Error deleting route: {e}")
        return jsonify({"status": "error", "message": str(e)}), 500
