from flask import Blueprint, jsonify, session
# pyre-ignore [missing-import]:
from services.database import get_connection
from core.session_handler import login_required

# coding help from OpenAI
notifications_bp = Blueprint("notifications_management", __name__)


def create_notification(user_id, message, msg_type="info"):
    """Utility function to insert a notification into the DB."""
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "INSERT INTO notifications (user_id, message, type) VALUES (%s, %s, %s)",
            (user_id, message, msg_type),
        )
        conn.commit()
        return True
    except Exception as e:
        print(f"Error creating notification: {e}")
        return False
    finally:
        cursor.close()
        conn.close()


def create_notifications(user_ids, message, msg_type="info"):
    """Insert the same notification for several users with one statement and one commit.

    Fanning out with create_notification() took a pooled connection and a commit per recipient,
    so a broadcast to N users cost N round trips while the request waited. If the statement is
    refused (e.g. one recipient was deleted meanwhile) nothing was written, and it falls back to
    one insert per user, so one bad row does not drop everyone's notification.
    """
    ids = [uid for uid in dict.fromkeys(user_ids) if uid is not None]
    if not ids:
        return True
    conn = get_connection()
    cursor = conn.cursor()
    try:
        try:
            cursor.executemany(
                "INSERT INTO notifications (user_id, message, type) VALUES (%s, %s, %s)",
                [(uid, message, msg_type) for uid in ids],
            )
        except Exception as e:
            print(f"Error creating notifications in one batch, retrying one by one: {e}")
            try:
                conn.rollback()
            except Exception:
                pass
        else:
            try:
                conn.commit()
                return True
            except Exception as e:
                # the server may have committed before the error reached us: inserting the rows
                # again one by one could notify everyone twice
                print(f"Error committing notifications: {e}")
                return False
    finally:
        # (released before the fallback takes connections of its own: the pool is small)
        cursor.close()
        conn.close()
    results = [create_notification(uid, message, msg_type) for uid in ids]
    return all(results)


def notify_all_admins(message, msg_type="info"):
    """Broadcasts a notification to all users with the 'admin' role."""
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    try:
        cursor.execute("""
            SELECT DISTINCT u.id 
            FROM users u
            LEFT JOIN user_roles ur ON u.id = ur.user_id
            LEFT JOIN roles r ON ur.role_id = r.id
            WHERE LOWER(r.name) = 'admin' OR LOWER(u.role) = 'admin'
        """)
        admins = cursor.fetchall()
    except Exception as e:
        print(f"Error notifying admins: {e}")
        return False
    finally:
        # (released before the inserts take a connection: the pool is small)
        cursor.close()
        conn.close()
    create_notifications([admin["id"] for admin in admins], message, msg_type)
    return True


def notify_project_stakeholders(
    project_id, message, exclude_user_id=None, msg_type="info"
):
    """
    Finds all relevant users for a project and notifies them:
    - All assigned clients
    - All assigned crew
    - All Admins & Managers
    - Excludes the user who triggered the change
    """
    import services.auth_operations as auth

    clients = auth.get_project_clients(project_id)
    crew = auth.get_project_crew(project_id)
    admins_managers = auth.get_all_admins_and_managers()

    all_targets = set(clients + crew + admins_managers)

    if exclude_user_id:
        all_targets.discard(exclude_user_id)

    create_notifications(all_targets, message, msg_type)

    return True


@notifications_bp.route("/api/notifications", methods=["GET"])
@login_required
def get_notifications():
    user_id = session.get("user_id")
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    try:
        cursor.execute(
            "SELECT * FROM notifications WHERE user_id = %s ORDER BY created_at DESC LIMIT 20",
            (user_id,),
        )
        notifications = cursor.fetchall()
        return jsonify(notifications), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cursor.close()
        conn.close()


@notifications_bp.route("/api/notifications/unread-count", methods=["GET"])
@login_required
def get_unread_count():
    user_id = session.get("user_id")
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "SELECT COUNT(*) FROM notifications WHERE user_id = %s AND is_read = FALSE",
            (user_id,),
        )
        count = cursor.fetchone()[0]
        return jsonify({"unread_count": count}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cursor.close()
        conn.close()


@notifications_bp.route("/api/notifications/<int:note_id>/read", methods=["PUT"])
@login_required
def mark_as_read(note_id):
    user_id = session.get("user_id")
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "UPDATE notifications SET is_read = TRUE WHERE id = %s AND user_id = %s",
            (note_id, user_id),
        )
        conn.commit()
        return jsonify({"message": "Notification marked as read"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cursor.close()
        conn.close()


@notifications_bp.route("/api/notifications/read-all", methods=["PUT"])
@login_required
def mark_all_read():
    user_id = session.get("user_id")
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "UPDATE notifications SET is_read = TRUE WHERE user_id = %s", (user_id,)
        )
        conn.commit()
        return jsonify({"message": "All notifications marked as read"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cursor.close()
        conn.close()


@notifications_bp.route("/api/notifications/<int:note_id>", methods=["DELETE"])
@login_required
def delete_notification(note_id):
    user_id = session.get("user_id")
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "DELETE FROM notifications WHERE id = %s AND user_id = %s",
            (note_id, user_id),
        )
        conn.commit()
        return jsonify({"message": "Notification deleted"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cursor.close()
        conn.close()
