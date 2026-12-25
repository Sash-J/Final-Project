# pyrefly: ignore [missing-import]
import re
from flask import Blueprint, jsonify, request
from routes.notifications_management import (
    notify_all_admins,
    notify_project_stakeholders,
)
import services.db_operations as db
import services.auth_operations as auth
from services import app_cache
from core.session_handler import (
    login_required,
    permissions_required,
    get_current_user_id,
    get_current_user_role,
    has_role,
)
from core.project_access import accessible_project_ids

budget_bp = Blueprint("budget_management", __name__)


# Departments
@budget_bp.route("/api/departments", methods=["GET"])
@login_required
def departments_get():
    return jsonify(db.get_departments()), 200


@budget_bp.route("/api/departments", methods=["POST"])
@permissions_required("budget.edit")
def departments_post():
    data = request.get_json()
    department_name = data.get("department_name", "").strip()
    phase_id = data.get("phase_id", 2)
    if not department_name or not phase_id:
        return jsonify({"error": "department_name and phase_id are required"}), 400
    new_id = db.insert_department(department_name, phase_id)
    return jsonify({"message": "Department added successfully", "id": new_id}), 201


@budget_bp.route("/api/departments/reorder", methods=["POST"])
@permissions_required("budget.edit")
def departments_reorder():
    data = request.get_json()
    ordered_ids = data.get("ordered_ids", [])
    if not ordered_ids:
        return jsonify({"error": "ordered_ids are required"}), 400
    try:
        db.update_departments_order(ordered_ids)
        return jsonify({"message": "Departments reordered successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@budget_bp.route("/api/phases", methods=["GET"])
@login_required
def phases_get():
    return jsonify(db.get_phases()), 200


# Categories
@budget_bp.route("/api/categories", methods=["GET"])
@login_required
def categories_get():
    return jsonify(db.get_categories()), 200


@budget_bp.route("/api/categories", methods=["POST"])
@permissions_required("budget.edit")
def categories_post():
    data = request.get_json()
    category_name = data.get("category_name", "").strip()
    department_id = data.get("department_id")
    if not category_name or not department_id:
        return jsonify({"error": "category_name and department_id are required"}), 400
    new_id = db.insert_category(category_name, department_id)
    return jsonify({"message": "Category added successfully", "id": new_id}), 201


@budget_bp.route("/api/categories/reorder", methods=["POST"])
@permissions_required("budget.edit")
def categories_reorder():
    data = request.get_json()
    ordered_ids = data.get("ordered_ids", [])
    if not ordered_ids:
        return jsonify({"error": "ordered_ids are required"}), 400
    try:
        db.update_categories_order(ordered_ids)
        return jsonify({"message": "Categories reordered successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


# Budget Items
@budget_bp.route("/api/budget-items", methods=["GET"])
@login_required
def budget_items_get():
    return jsonify(db.get_budget_items()), 200


@budget_bp.route("/api/budget-items", methods=["POST"])
@permissions_required("budget.edit")
def budget_items_post():
    data = request.get_json()
    item_name = data.get("item_name", "").strip()
    category_id = data.get("category_id")
    if not item_name or not category_id:
        return jsonify({"error": "item_name and category_id are required"}), 400
    new_id = db.insert_budget_item(item_name, category_id)
    return jsonify({"message": "Budget item added successfully", "id": new_id}), 201


@budget_bp.route("/api/budget-items/reorder", methods=["POST"])
@permissions_required("budget.edit")
def budget_items_reorder():
    data = request.get_json()
    ordered_ids = data.get("ordered_ids", [])
    if not ordered_ids:
        return jsonify({"error": "ordered_ids are required"}), 400
    try:
        db.update_budget_items_order(ordered_ids)
        return jsonify({"message": "Budget items reordered successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


# Budget Values
@budget_bp.route("/api/budget-values", methods=["GET"])
@permissions_required("budget.view", "production.view")
def budget_values_get():
    # Every project's rows, unpublished versions included: not for clients or
    # crew, who use /api/budget-values/project/<id> (assignment + publishing).
    if accessible_project_ids() is not None:
        return jsonify({"error": "Unauthorized"}), 403
    return jsonify(db.get_budget_values()), 200


@budget_bp.route("/api/budget-values", methods=["POST"])
@permissions_required("budget.edit")
def budget_values_post():
    data = request.get_json()
    project_id = data.get("project_id")
    budget_item_id = data.get("budget_item_id")
    quantity = data.get("quantity", 0)
    rate = data.get("rate", 0)
    total = data.get("total", 0)
    if not project_id or not budget_item_id:
        return jsonify({"error": "project_id and budget_item_id are required"}), 400
    new_id = db.insert_budget_value(project_id, budget_item_id, quantity, rate, total)
    return jsonify({"message": "Budget value added successfully", "id": new_id}), 201


@budget_bp.route("/api/budget-values/project/<int:project_id>", methods=["GET"])
@permissions_required("budget.view", "production.view")
def budget_values_for_project(project_id):
    user_id = get_current_user_id()
    version_id = request.args.get("version_id")
    if version_id:
        try:
            version_id = int(version_id)
        except ValueError:
            version_id = None

    if not has_role("admin", "manager", "director"):
        if has_role("client"):
            client_project_ids = auth.get_client_project_ids(user_id)
            if project_id not in client_project_ids:
                return jsonify({"error": "Unauthorized"}), 403
            versions = db.get_budget_versions(project_id)
            allowed_ids = [v["id"] for v in versions if v.get("published_to_client") == 1]
            if version_id:
                if version_id not in allowed_ids:
                    return jsonify({}), 200
            else:
                if not allowed_ids:
                    return jsonify({}), 200
                version_id = allowed_ids[-1]
        elif has_role("crew"):
            crew_project_ids = auth.get_crew_project_ids(user_id)
            if project_id not in crew_project_ids:
                return jsonify({"error": "Unauthorized"}), 403
            versions = db.get_budget_versions(project_id)
            allowed_ids = [v["id"] for v in versions if v.get("published_to_crew") == 1]
            if version_id:
                if version_id not in allowed_ids:
                    return jsonify({}), 200
            else:
                if not allowed_ids:
                    return jsonify({}), 200
                version_id = allowed_ids[-1]

    return jsonify(db.get_budget_values_for_project(project_id, version_id)), 200


@budget_bp.route("/api/budget-values/batch", methods=["POST"])
@permissions_required("budget.edit")
def budget_values_batch():
    data = request.get_json()
    project_id = data.get("project_id")
    version_id = data.get("version_id")
    values = data.get("values", [])
    client_ids = data.get("client_ids", None)

    if not project_id or not version_id:
        return jsonify({"error": "project_id and version_id are required"}), 400
    if not values:
        return jsonify({"error": "No values provided"}), 400

    try:
        affected = db.insert_budget_values_batch(
            project_id, version_id, values, client_ids
        )
        proj_name = db.get_project_name(project_id)
        sender_id = get_current_user_id()
        notify_project_stakeholders(
            project_id,
            f"Budget updated for {proj_name}",
            exclude_user_id=sender_id,
            msg_type="success",
        )

        return jsonify({"message": f"{affected} rows saved", "affected": affected}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@budget_bp.route("/api/budget-values/breakdown", methods=["GET"])
@permissions_required("budget.view")
def budget_item_breakdown_get():
    project_id = request.args.get("project_id")
    version_id = request.args.get("version_id")
    item_id = request.args.get("item_id")

    if not project_id or not version_id or not item_id:
        return (
            jsonify({"error": "project_id, version_id, and item_id are required"}),
            400,
        )

    try:
        p_id = int(project_id)
        v_id = int(version_id)
        i_id = int(item_id)

        user_id = get_current_user_id()
        if not has_role("admin", "manager", "director"):
            if has_role("client"):
                client_project_ids = auth.get_client_project_ids(user_id)
                if p_id not in client_project_ids:
                    return jsonify({"error": "Unauthorized"}), 403
                versions = db.get_budget_versions(p_id)
                published_ids = [v["id"] for v in versions if v.get("published_to_client") == 1]
                if v_id not in published_ids:
                    return jsonify({"error": "Unauthorized"}), 403
            elif has_role("crew"):
                crew_project_ids = auth.get_crew_project_ids(user_id)
                if p_id not in crew_project_ids:
                    return jsonify({"error": "Unauthorized"}), 403
                versions = db.get_budget_versions(p_id)
                published_ids = [v["id"] for v in versions if v.get("published_to_crew") == 1]
                if v_id not in published_ids:
                    return jsonify({"error": "Unauthorized"}), 403

        breakdowns = db.get_budget_item_breakdowns(p_id, v_id, i_id)
        return jsonify(breakdowns), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@budget_bp.route("/api/budget-values/breakdown", methods=["POST"])
@permissions_required("budget.edit")
def budget_item_breakdown_post():
    data = request.get_json()
    project_id = data.get("project_id")
    version_id = data.get("version_id")
    item_id = data.get("item_id")
    breakdown_items = data.get("breakdown_items", [])

    if not project_id or not version_id or not item_id:
        return (
            jsonify({"error": "project_id, version_id, and item_id are required"}),
            400,
        )

    try:
        db.save_budget_item_breakdowns_batch(
            int(project_id), int(version_id), int(item_id), breakdown_items
        )
        return jsonify({"message": "Breakdown saved successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


# Budget Versions
@budget_bp.route("/api/projects/<int:project_id>/budget-versions", methods=["POST"])
@permissions_required("budget.create", "budget.edit")
def budget_versions_post(project_id):
    data = request.get_json()
    source_version_id = data.get("source_version_id")
    try:
        new_id = db.create_budget_version(project_id, source_version_id)
        notify_all_admins(
            f"New budget version created for Project ID: {project_id}.", "success"
        )
        return jsonify({"message": "New budget version created", "id": new_id}), 201
    except Exception as e:
        import traceback

        traceback.print_exc()
        return jsonify({"error": str(e)}), 500


@budget_bp.route("/api/projects/<int:project_id>/budget-versions", methods=["GET"])
@permissions_required("budget.view", "production.view")
def budget_versions_get(project_id):
    try:
        user_id = get_current_user_id()
        if not has_role("admin", "manager", "director"):
            if has_role("client"):
                client_project_ids = auth.get_client_project_ids(user_id)
                if project_id not in client_project_ids:
                    return jsonify({"error": "Unauthorized"}), 403
                versions = db.get_budget_versions(project_id)
                versions = [v for v in versions if v.get("published_to_client") == 1]
                return jsonify(versions), 200
            elif has_role("crew"):
                crew_project_ids = auth.get_crew_project_ids(user_id)
                if project_id not in crew_project_ids:
                    return jsonify({"error": "Unauthorized"}), 403
                versions = db.get_budget_versions(project_id)
                versions = [v for v in versions if v.get("published_to_crew") == 1]
                return jsonify(versions), 200
        versions = db.get_budget_versions(project_id)
        return jsonify(versions), 200
    except Exception as e:
        import traceback

        traceback.print_exc()
        return jsonify({"error": str(e)}), 500


@budget_bp.route("/api/budget-versions/<int:version_id>", methods=["DELETE"])
@permissions_required("budget.edit")
def budget_version_delete(version_id):
    try:
        db.delete_budget_version(version_id)
        return jsonify({"message": "Budget version deleted"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@budget_bp.route("/api/budget-versions/<int:version_id>/publish", methods=["PUT"])
@permissions_required("budget.publish")
def budget_version_publish(version_id):
    try:
        data = request.get_json() or {}
        published_to_crew = data.get("published_to_crew", False)
        published_to_client = data.get("published_to_client", False)
        transmittal_note = data.get("transmittal_note")
        db.publish_budget_version(version_id, published_to_crew, published_to_client)

        try:
            from routes.notifications_management import create_notifications
            from services.database import get_connection
            conn = get_connection()
            cur = conn.cursor(dictionary=True)
            cur.execute("SELECT project_id, version_number FROM budget_versions WHERE id = %s", (version_id,))
            ver_row = cur.fetchone()
            cur.close()
            conn.close()

            if ver_row:
                p_id = ver_row["project_id"]
                v_num = ver_row["version_number"]
                proj = db.get_project_by_id(p_id) or {}
                p_name = proj.get("project_name", "Project")
                note_suffix = f" Note: {transmittal_note}" if transmittal_note else ""

                if published_to_client:
                    create_notifications(
                        auth.get_project_clients(p_id),
                        f"Budget Version {v_num} has been published to your client portal for {p_name}.{note_suffix}",
                        "info"
                    )
                if published_to_crew:
                    create_notifications(
                        auth.get_project_crew(p_id),
                        f"Budget Version {v_num} has been released to production crew for {p_name}.{note_suffix}",
                        "info"
                    )
        except Exception as b_notify_err:
            print(f"Notice: Failed to dispatch budget publication notifications: {b_notify_err}")

        return jsonify({"message": "Budget version publish status updated successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@budget_bp.route("/api/hierarchy", methods=["GET"])
@login_required
def hierarchy_get():
    return jsonify(db.get_hierarchy()), 200


# Client Dashboard
@budget_bp.route("/api/client/dashboard", methods=["GET"])
@budget_bp.route("/api/dashboard/client", methods=["GET"])
@login_required
def client_dashboard_get():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401

    if has_role("crew"):
        projects = auth.get_crew_projects(user_id)
    else:
        projects = auth.get_client_projects(user_id)

    return jsonify(projects), 200


# Payments
@budget_bp.route("/api/admin/payments", methods=["POST"])
@permissions_required("finance.edit")
def payments_post():
    data = request.get_json()
    project_id = data.get("project_id")
    amount = data.get("amount")
    payment_date = data.get("payment_date")
    notes = data.get("notes", "")

    if not project_id or amount is None or not payment_date:
        return (
            jsonify({"error": "project_id, amount, and payment_date are required"}),
            400,
        )

    try:
        amount_val = float(amount)
    except (ValueError, TypeError):
        return jsonify({"error": "Payment amount must be a valid number"}), 400

    if amount_val <= 0:
        return jsonify({"error": "Payment amount must be greater than 0"}), 400

    if amount_val > 1000000000:
        return jsonify({"error": "Payment amount exceeds allowable limit"}), 400

    payment_date_str = str(payment_date).strip()
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", payment_date_str):
        return jsonify({"error": "Payment date must be in YYYY-MM-DD format"}), 400

    try:
        new_id = db.insert_payment(project_id, amount_val, payment_date_str, notes)

        proj_name = db.get_project_name(project_id)
        sender_id = get_current_user_id()
        notify_project_stakeholders(
            project_id,
            f"Payment of {amount} recorded for {proj_name}",
            exclude_user_id=sender_id,
            msg_type="success",
        )

        return jsonify({"message": "Payment recorded successfully", "id": new_id}), 201
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@budget_bp.route("/api/admin/finance/summary", methods=["GET"])
@permissions_required("finance.view")
def finance_summary_get():
    try:
        summary = app_cache.get_or_set(("admin.finance_summary",), db.get_admin_financial_summary)
        return jsonify(summary), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@budget_bp.route("/api/admin/finance/projects", methods=["GET"])
@permissions_required("finance.view")
def finance_projects_get():
    try:
        projects = app_cache.get_or_set(("admin.projects_financials",), db.get_all_projects_financials)
        return jsonify(projects), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@budget_bp.route("/api/projects/<int:project_id>/department-crew", methods=["GET"])
@permissions_required("budget.view", "production.view")
def get_project_department_crew_endpoint(project_id):
    try:
        return jsonify(db.get_project_department_crew(project_id)), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@budget_bp.route("/api/projects/<int:project_id>/departments/<int:dept_id>/assign-crew", methods=["POST"])
@permissions_required("budget.edit", "production.edit")
def assign_project_department_crew_endpoint(project_id, dept_id):
    try:
        data = request.get_json() or {}
        user_ids = data.get("user_ids", [])
        db.update_project_department_crew(project_id, dept_id, user_ids)
        return jsonify({"message": "Crew assigned successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@budget_bp.route("/api/projects/<int:project_id>/category-crew", methods=["GET"])
@permissions_required("budget.view", "production.view")
def get_project_category_crew_endpoint(project_id):
    try:
        return jsonify(db.get_project_category_crew(project_id)), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@budget_bp.route("/api/projects/<int:project_id>/categories/<int:cat_id>/assign-crew", methods=["POST"])
@permissions_required("budget.edit", "production.edit")
def assign_project_category_crew_endpoint(project_id, cat_id):
    try:
        data = request.get_json() or {}
        user_ids = data.get("user_ids", [])
        db.update_project_category_crew(project_id, cat_id, user_ids)
        return jsonify({"message": "Crew assigned to category successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@budget_bp.route("/api/projects/<int:project_id>/budget-item-crew", methods=["GET"])
@permissions_required("budget.view", "production.view")
def get_project_budget_item_crew_endpoint(project_id):
    try:
        return jsonify(db.get_project_budget_item_crew(project_id)), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@budget_bp.route("/api/projects/<int:project_id>/budget-items/<int:item_id>/assign-crew", methods=["POST"])
@permissions_required("budget.edit", "production.edit")
def assign_project_budget_item_crew_endpoint(project_id, item_id):
    try:
        data = request.get_json() or {}
        user_ids = data.get("user_ids", [])
        db.update_project_budget_item_crew(project_id, item_id, user_ids)
        return jsonify({"message": "Crew assigned to budget item successfully"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


import decimal
import datetime

def convert_decimals(obj):
    if isinstance(obj, decimal.Decimal):
        return float(obj)
    if isinstance(obj, (datetime.datetime, datetime.date)):
        return obj.isoformat()
    if isinstance(obj, dict):
        return {k: convert_decimals(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [convert_decimals(v) for v in obj]
    return obj

@budget_bp.route("/api/projects/<int:project_id>/budget-init", methods=["GET"])
@permissions_required("budget.view")
def get_budget_init_endpoint(project_id):
    user_id = get_current_user_id()
    if has_role("client"):
        client_project_ids = auth.get_client_project_ids(user_id)
        if project_id not in client_project_ids:
            return jsonify({"error": "Unauthorized"}), 403
    elif has_role("crew"):
        crew_project_ids = auth.get_crew_project_ids(user_id)
        if project_id not in crew_project_ids:
            return jsonify({"error": "Unauthorized"}), 403

    try:
        data = db.get_budget_crew_init(project_id)
        return jsonify(convert_decimals(data)), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@budget_bp.route("/api/projects/<int:project_id>/budget-full", methods=["GET"])
@permissions_required("budget.view", "production.view")
def get_budget_full(project_id):
    version_id = request.args.get("version_id")
    if version_id in ["null", "undefined", ""]:
        version_id = None
    elif version_id is not None:
        try:
            version_id = int(version_id)
        except ValueError:
            version_id = None
            
    user_id = get_current_user_id()
    role = get_current_user_role()

    if not has_role("admin", "manager", "director"):
        if has_role("client"):
            client_project_ids = auth.get_client_project_ids(user_id)
            if project_id not in client_project_ids:
                return jsonify({"error": "Unauthorized: Not assigned to project"}), 403
            versions = db.get_budget_versions(project_id)
            allowed_ids = [int(v["id"]) for v in versions if bool(v.get("published_to_client"))]
            if not allowed_ids:
                return jsonify({"hierarchy": [], "values": {}, "breakdowns": []}), 200
            if version_id is not None:
                if version_id not in allowed_ids:
                    return jsonify({"error": "Unauthorized: Version not published to client"}), 403
            else:
                version_id = allowed_ids[-1]
        elif has_role("crew"):
            crew_project_ids = auth.get_crew_project_ids(user_id)
            if project_id not in crew_project_ids:
                return jsonify({"error": "Unauthorized: Not assigned to project"}), 403
            versions = db.get_budget_versions(project_id)
            allowed_ids = [int(v["id"]) for v in versions if bool(v.get("published_to_crew"))]
            if not allowed_ids:
                return jsonify({"hierarchy": [], "values": {}, "breakdowns": []}), 200
            if version_id is not None:
                if version_id not in allowed_ids:
                    return jsonify({"error": "Unauthorized: Version not published to crew"}), 403
            else:
                version_id = allowed_ids[-1]
            
    try:
        payload = db.get_budget_full_data(project_id, version_id, user_id=user_id, role=role)
        
        # Ensure values gracefully handles errors just in case
        if "error" in payload.get("values", {}):
            payload["values"] = {}
        
        return jsonify(convert_decimals(payload)), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500

