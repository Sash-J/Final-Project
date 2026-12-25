import json
from .database import get_connection
from .avatar import avatar_url, project_image_url


def run_rbac_migration():
    """Ensures RBAC tables, roles, permissions, and user_roles are populated and synchronized."""
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    try:
        # 1. Ensure core RBAC tables exist
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS roles (
            id INT AUTO_INCREMENT PRIMARY KEY,
            name VARCHAR(50) NOT NULL UNIQUE
        )
        """)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS permissions (
            id INT AUTO_INCREMENT PRIMARY KEY,
            name VARCHAR(150) NOT NULL UNIQUE
        )
        """)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS role_permissions (
            id INT AUTO_INCREMENT PRIMARY KEY,
            role_id INT NOT NULL,
            permission_id INT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
            FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
        )
        """)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS user_roles (
            id INT AUTO_INCREMENT PRIMARY KEY,
            user_id INT NOT NULL,
            role_id INT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uq_user_role (user_id, role_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
        )
        """)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS user_permissions (
            id INT AUTO_INCREMENT PRIMARY KEY,
            user_id INT NOT NULL,
            permission_id INT NOT NULL,
            is_granted TINYINT(1) NOT NULL DEFAULT 1,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            UNIQUE KEY uq_user_permission (user_id, permission_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
        )
        """)
        conn.commit()

        # 1b. Ensure users table has gender, skill, verified_level columns
        cursor.execute("DESCRIBE users")
        user_cols = {c["Field"] for c in cursor.fetchall()}
        if "gender" not in user_cols:
            cursor.execute("ALTER TABLE users ADD COLUMN gender VARCHAR(20) DEFAULT NULL")
        if "skill" not in user_cols:
            cursor.execute("ALTER TABLE users ADD COLUMN skill VARCHAR(100) DEFAULT NULL")
        if "verified_level" not in user_cols:
            cursor.execute("ALTER TABLE users ADD COLUMN verified_level VARCHAR(50) DEFAULT NULL")
        # Bumped on logout; sessions carry the value they were issued with
        # (core/session_handler.py), so older copies of a cookie stop working.
        if "session_version" not in user_cols:
            cursor.execute("ALTER TABLE users ADD COLUMN session_version INT NOT NULL DEFAULT 0")
        conn.commit()

        # 2. Seed standard roles and synchronize
        standard_roles = [
            "Admin",
            "Director",
            "Manager",
            "Accountant",
            "Coordinator",
            "Viewer",
            "Department Head",
            "Crew",
            "Client (Full Access)",
            "Client (Half Access)",
        ]
        cursor.executemany("INSERT IGNORE INTO roles (name) VALUES (%s)", [(r,) for r in standard_roles])
        conn.commit()

        # Reassign legacy roles (Production Crew -> Crew, Client -> Client (Full Access)) and purge obsolete roles
        cursor.execute("SELECT id, name FROM roles")
        role_id_by_name = {r["name"].lower(): r["id"] for r in cursor.fetchall()}

        if "production crew" in role_id_by_name and "crew" in role_id_by_name:
            prod_crew_id = role_id_by_name["production crew"]
            crew_id = role_id_by_name["crew"]
            cursor.execute("UPDATE IGNORE user_roles SET role_id = %s WHERE role_id = %s", (crew_id, prod_crew_id))
            cursor.execute("DELETE FROM user_roles WHERE role_id = %s", (prod_crew_id,))

        if "client" in role_id_by_name and "client (full access)" in role_id_by_name:
            generic_client_id = role_id_by_name["client"]
            client_full_id = role_id_by_name["client (full access)"]
            cursor.execute("UPDATE IGNORE user_roles SET role_id = %s WHERE role_id = %s", (client_full_id, generic_client_id))
            cursor.execute("DELETE FROM user_roles WHERE role_id = %s", (generic_client_id,))

        format_strings = ",".join(["%s"] * len(standard_roles))
        cursor.execute(f"DELETE FROM roles WHERE name NOT IN ({format_strings})", standard_roles)
        conn.commit()

        # 3. Ensure permissions exist
        hierarchy_permissions = [
            "hierarchy.node.add",
            "hierarchy.node.edit",
            "hierarchy.node.delete",
            "hierarchy.node.drag",
            "hierarchy.delete",
        ]

        # Purge plain-text duplicate permissions to maintain the canonical domain.entity.action standard
        legacy_duplicate_permissions = [
            "Add child node",
            "Edit node",
            "Delete Node",
            "Node draggable",
        ]
        format_perm = ",".join(["%s"] * len(legacy_duplicate_permissions))
        cursor.execute(f"DELETE FROM permissions WHERE name IN ({format_perm})", legacy_duplicate_permissions)
        conn.commit()

        map_permissions = [
            "map.view",
            "map.route.create",
            "map.route.edit",
            "map.route.delete",
            "map.crew.assign",
        ]

        standard_permissions = [
            "user.view",
            "user.approve",
            "user.reject",
            "user.edit",
            "user.delete",
            "employee.delete",
            "user.verification",
            "user.permissions",
            "project.view",
            "project.create",
            "project.edit",
            "project.status",
            "project.delete",
            "budget.view",
            "budget.create",
            "budget.edit",
            "budget.publish",
            "production.view",
            "production.edit",
            "equipment.view",
            "equipment.edit",
            "schedule.view",
            "schedule.edit",
            "milestone.view",
            "milestone.create",
            "milestone.edit",
            "milestone.delete",
            "finance.view",
            "finance.edit",
            "finance.approve",
            "finance.export",
            "finance.accounts.manage",
            "finance.personal.view",
            *hierarchy_permissions,
            *map_permissions,
        ]
        cursor.executemany("INSERT IGNORE INTO permissions (name) VALUES (%s)", [(p,) for p in standard_permissions])
        conn.commit()

        # Fetch roles and permissions maps for mappings
        cursor.execute("SELECT id, name FROM roles")
        role_map = {r["name"].lower(): r["id"] for r in cursor.fetchall()}
        cursor.execute("SELECT id, name FROM permissions")
        perm_map = {p["name"]: p["id"] for p in cursor.fetchall()}

        # Role-permission assignments for the 10 official roles
        role_permission_mappings = {
            "admin": standard_permissions,
            "director": [
                "user.view", "user.approve", "user.reject", "user.edit", "user.verification",
                "project.view", "project.edit", "project.status",
                "budget.view", "budget.edit",
                "finance.view", "finance.edit", "finance.approve", "finance.export",
                "finance.accounts.manage", "finance.personal.view",
                "schedule.view", "schedule.edit",
                "milestone.view", "milestone.create", "milestone.edit", "milestone.delete",
                "production.view", "production.edit",
                "equipment.view", "equipment.edit",
                *hierarchy_permissions,
                *map_permissions,
            ],
            "manager": [
                "user.view", "user.verification",
                "project.view", "project.create", "project.edit", "project.status",
                "budget.view", "budget.edit", "budget.publish",
                "finance.view", "finance.edit", "finance.export",
                "schedule.view", "schedule.edit",
                "milestone.view", "milestone.create", "milestone.edit", "milestone.delete",
                "production.view", "production.edit",
                "equipment.view", "equipment.edit",
                *hierarchy_permissions,
                *map_permissions,
            ],
            "accountant": [
                "project.view", "budget.view", "budget.edit",
                "finance.view", "finance.edit", "finance.approve", "finance.export",
                "finance.accounts.manage", "finance.personal.view",
                "schedule.view", "milestone.view", "user.view", "production.view", "equipment.view",
                "map.view",
            ],
            "coordinator": [
                "project.view", "budget.view", "schedule.view", "schedule.edit",
                "milestone.view", "milestone.create", "milestone.edit",
                "production.view", "equipment.view", "finance.view", "user.view",
                "map.view", "map.route.create", "map.route.edit", "map.crew.assign",
            ],
            "viewer": [
                "project.view", "budget.view", "schedule.view", "milestone.view",
                "production.view", "equipment.view", "finance.view", "finance.export", "user.view",
                "map.view",
            ],
            "department head": [
                "project.view", "production.view", "production.edit",
                "equipment.view", "equipment.edit", "schedule.view", "milestone.view",
                "budget.view", *hierarchy_permissions,
                "map.view", "map.route.create", "map.route.edit", "map.crew.assign",
            ],
            "crew": [
                "project.view", "production.view", "equipment.view", "schedule.view", "milestone.view", "budget.view",
                "map.view",
            ],
            "client (full access)": [
                "project.view", "budget.view", "schedule.view", "milestone.view", "production.view",
                "map.view",
            ],
            "client (half access)": [
                "project.view", "budget.view", "schedule.view", "milestone.view", "production.view",
                "map.view",
            ],
        }

        # Explicitly ensure client accounts NEVER have hierarchy edit permissions
        client_role_ids = [role_map[r] for r in ["client (full access)", "client (half access)"] if r in role_map]
        hierarchy_perm_ids = [perm_map[p] for p in hierarchy_permissions if p in perm_map]
        if client_role_ids and hierarchy_perm_ids:
            c_placeholders = ",".join(["%s"] * len(client_role_ids))
            p_placeholders = ",".join(["%s"] * len(hierarchy_perm_ids))
            cursor.execute(
                f"DELETE FROM role_permissions WHERE role_id IN ({c_placeholders}) AND permission_id IN ({p_placeholders})",
                tuple(client_role_ids + hierarchy_perm_ids),
            )
            conn.commit()

        cursor.execute("SELECT role_id, permission_id FROM role_permissions")
        existing_rp = {(row["role_id"], row["permission_id"]) for row in cursor.fetchall()}

        to_insert_rp = []
        for r_name, p_names in role_permission_mappings.items():
            r_id = role_map.get(r_name)
            if not r_id:
                continue
            for p_name in p_names:
                p_id = perm_map.get(p_name)
                if p_id and (r_id, p_id) not in existing_rp:
                    to_insert_rp.append((r_id, p_id))

        if to_insert_rp:
            cursor.executemany(
                "INSERT INTO role_permissions (role_id, permission_id) VALUES (%s, %s)",
                to_insert_rp,
            )
            conn.commit()

        # 4. Migrate existing users from users.role to user_roles
        cursor.execute("SELECT user_id, role_id FROM user_roles")
        existing_ur_rows = cursor.fetchall()
        existing_ur = {(row["user_id"], row["role_id"]) for row in existing_ur_rows}
        users_with_roles = {row["user_id"] for row in existing_ur_rows}

        cursor.execute("SELECT id, role FROM users WHERE role IS NOT NULL AND role != ''")
        users_list = cursor.fetchall()
        to_insert_ur = []
        for u in users_list:
            u_id = u["id"]
            if u_id in users_with_roles:
                continue
            u_role = u["role"].strip().lower()
            if u_role in ("production_crew", "production crew"):
                u_role = "crew"
            elif u_role == "client":
                u_role = "client (full access)"

            target_role_id = role_map.get(u_role)
            if target_role_id and (u_id, target_role_id) not in existing_ur:
                to_insert_ur.append((u_id, target_role_id))

        if to_insert_ur:
            cursor.executemany(
                "INSERT IGNORE INTO user_roles (user_id, role_id) VALUES (%s, %s)",
                to_insert_ur,
            )
            conn.commit()

        print("RBAC Migration: successfully synchronized 10 official roles, permissions, and user_roles.")
    except Exception as e:
        print("Error during RBAC migration:", e)
    finally:
        cursor.close()
        conn.close()


def create_role_permissions():
    run_rbac_migration()


def create_user_roles():
    run_rbac_migration()


def sync_verified_levels_migration():
    """Synchronizes verified_level for all existing users according to their active roles."""
    from .auth_operations import get_highest_tier_for_roles
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    try:
        cursor.execute("""
            SELECT u.id, u.role, GROUP_CONCAT(r.name) as assigned_roles
            FROM users u
            LEFT JOIN user_roles ur ON u.id = ur.user_id
            LEFT JOIN roles r ON ur.role_id = r.id
            GROUP BY u.id, u.role
        """)
        users = cursor.fetchall()
        for u in users:
            roles_list = []
            if u.get("assigned_roles"):
                roles_list = [r.strip() for r in u["assigned_roles"].split(",") if r.strip()]
            elif u.get("role"):
                roles_list = [u["role"]]
            tier = get_highest_tier_for_roles(roles_list)
            cursor.execute("UPDATE users SET verified_level = %s WHERE id = %s", (tier, u["id"]))
        conn.commit()
    except Exception as e:
        print("Error syncing verified levels migration:", e)
    finally:
        cursor.close()
        conn.close()


def get_phases():
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    cursor.execute("SELECT * FROM budget_phases ORDER BY sort_order ASC")
    result = cursor.fetchall()
    cursor.close()
    conn.close()
    return result


def get_tables():
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("SHOW TABLES;")
    result = cursor.fetchall()
    cursor.close()
    conn.close()
    return [table[0] for table in result]


def get_projects():
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    query = """
        SELECT p.*, 
               GROUP_CONCAT(DISTINCT u_client.username ORDER BY u_client.id SEPARATOR ', ') as client_usernames,
               GROUP_CONCAT(DISTINCT u_client.id ORDER BY u_client.id SEPARATOR ',') as client_ids,
               GROUP_CONCAT(DISTINCT COALESCE(u_client.verified_level, u_client.role) ORDER BY u_client.id SEPARATOR ', ') as client_verified_levels,
               GROUP_CONCAT(DISTINCT u_client.role ORDER BY u_client.id SEPARATOR ', ') as client_roles,
               GROUP_CONCAT(DISTINCT u_crew.username SEPARATOR ', ') as crew_usernames,
               GROUP_CONCAT(DISTINCT u_crew.id SEPARATOR ',') as crew_ids,
               (SELECT COUNT(*) FROM budget_versions bv WHERE bv.project_id = p.id) as version_count,
               (SELECT CONCAT('[', GROUP_CONCAT(JSON_OBJECT(
                       'id', u.id,
                       'username', u.username,
                       'role', u.role,
                       'verified_level', COALESCE(u.verified_level, u.role)
                   ) ORDER BY u.id), ']')
                FROM client_projects cp2
                JOIN users u ON cp2.user_id = u.id
                WHERE cp2.project_id = p.id
               ) as client_details
        FROM projects p
        LEFT JOIN client_projects cp ON p.id = cp.project_id
        LEFT JOIN users u_client ON cp.user_id = u_client.id
        LEFT JOIN crew_projects crp ON p.id = crp.project_id
        LEFT JOIN users u_crew ON crp.user_id = u_crew.id
        GROUP BY p.id
        ORDER BY p.id DESC
    """
    cursor.execute(query)
    result = cursor.fetchall()
    cursor.close()
    conn.close()
    for row in result:
        raw_cd = row.get("client_details")
        if isinstance(raw_cd, (bytes, bytearray)):
            raw_cd = raw_cd.decode("utf-8")
        if isinstance(raw_cd, str):
            try:
                row["client_details"] = json.loads(raw_cd)
            except Exception:
                row["client_details"] = []
        elif not raw_cd:
            row["client_details"] = []
        row["project_image"] = project_image_url(row.get("id"), row.get("project_image"))
    return result


def get_project_image_raw(project_id):
    """Stored project_image value only (image endpoint / update preservation)."""
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT project_image FROM projects WHERE id = %s", (project_id,))
        row = cursor.fetchone()
        return row[0] if row else None
    finally:
        cursor.close()
        conn.close()


def insert_project(
    project_name,
    code_name=None,
    start_date=None,
    end_date=None,
    color="#00c6e6",
    project_image=None,
    route_locations=None,
):
    import json
    conn = get_connection()
    cursor = conn.cursor()
    
    cursor.execute(
        """INSERT INTO projects (project_name, code_name, start_date, end_date, color, project_image) 
           VALUES (%s, %s, %s, %s, %s, %s)""",
        (project_name, code_name, start_date, end_date, color, project_image),
    )
    new_id = cursor.lastrowid

    if color:
        cursor.execute(
            """UPDATE schedule_tasks SET task_color = %s WHERE project_id = %s""",
            (color, new_id),
        )

    conn.commit()
    cursor.close()
    conn.close()
    # Callers assign clients/crew to this id; returning True made them use id 1.
    return new_id


def update_project(
    project_id,
    project_name,
    code_name=None,
    start_date=None,
    end_date=None,
    color="#00c6e6",
    project_image=None,
    route_locations=None,
):
    conn = get_connection()
    cursor = conn.cursor()

    cursor.execute(
        """UPDATE projects 
           SET project_name = %s, code_name = %s, start_date = %s, end_date = %s, color = %s, project_image = %s 
           WHERE id = %s""",
        (project_name, code_name, start_date, end_date, color, project_image, project_id),
    )

    if color:
        cursor.execute(
            """UPDATE schedule_tasks SET task_color = %s WHERE project_id = %s""",
            (color, project_id),
        )

    conn.commit()
    cursor.close()
    conn.close()
    return True


def update_project_equipment(project_id, equipment_json_str):
    import json
    conn = get_connection()
    cursor = conn.cursor()
    try:

        # Clear existing hero data
        cursor.execute("DELETE FROM project_equipment_heroes WHERE project_id = %s", (project_id,))
        
        if equipment_json_str:
            data = json.loads(equipment_json_str) if isinstance(equipment_json_str, str) else equipment_json_str
            hero = data.get('hero') or {}
            hero_secondary = data.get('heroSecondary') or {}
            
            cursor.execute(
                """INSERT INTO project_equipment_heroes 
                   (project_id, hero_label, hero_name, hero_details, hero_status, 
                    secondary_label, secondary_name, secondary_details, secondary_status)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                (
                    project_id,
                    hero.get('label', ''), hero.get('name', ''), hero.get('details', ''), hero.get('status', ''),
                    hero_secondary.get('label', ''), hero_secondary.get('name', ''), hero_secondary.get('details', ''), hero_secondary.get('status', '')
                )
            )

        conn.commit()
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cursor.close()
        conn.close()


def update_project_crew_hierarchy(project_id, hierarchy_json_str):
    import json
    conn = get_connection()
    cursor = conn.cursor()
    try:

        # Clear existing relational hierarchy
        cursor.execute("DELETE FROM project_crew_hierarchy_members WHERE node_id IN (SELECT id FROM project_crew_hierarchy_nodes WHERE project_id = %s)", (project_id,))
        cursor.execute("DELETE FROM project_crew_hierarchy_nodes WHERE project_id = %s", (project_id,))

        if hierarchy_json_str:
            hierarchy = json.loads(hierarchy_json_str) if isinstance(hierarchy_json_str, str) else hierarchy_json_str
            
            def insert_node(node, parent_id=None):
                if not node:
                    return
                node_id = str(node.get('id', ''))
                dept = node.get('department', '')
                if node_id:
                    cursor.execute(
                        "INSERT INTO project_crew_hierarchy_nodes (id, project_id, parent_id, department) VALUES (%s, %s, %s, %s)",
                        (node_id, project_id, parent_id, dept)
                    )
                    members = node.get('members', [])
                    seen_members = set()
                    for mem in members:
                        m_name = mem.get('name', '').strip()
                        m_role = mem.get('role', '').strip()
                        key = (m_name.lower(), m_role.lower())
                        if key not in seen_members and m_name:
                            cursor.execute(
                                "INSERT INTO project_crew_hierarchy_members (node_id, name, role) VALUES (%s, %s, %s)",
                                (node_id, m_name, m_role)
                            )
                            seen_members.add(key)
                    children = node.get('children', [])
                    for child in children:
                        insert_node(child, node_id)
            
            insert_node(hierarchy)

        conn.commit()
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cursor.close()
        conn.close()
    return True


def delete_project(project_id):
    from .finance_migrations import purge_project_payment_sync

    conn = get_connection()
    cursor = conn.cursor()
    try:
        purge_project_payment_sync(cursor, project_id)
        cursor.execute(
            "DELETE FROM client_projects WHERE project_id = %s", (project_id,)
        )
        cursor.execute("DELETE FROM crew_projects WHERE project_id = %s", (project_id,))
        cursor.execute(
            "DELETE FROM project_budget_values WHERE project_id = %s", (project_id,)
        )
        cursor.execute("DELETE FROM payments WHERE project_id = %s", (project_id,))
        cursor.execute(
            "DELETE FROM budget_versions WHERE project_id = %s", (project_id,)
        )

        cursor.execute("DELETE FROM projects WHERE id = %s", (project_id,))

        conn.commit()
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cursor.close()
        conn.close()
    return True


def get_project_name(project_id):
    conn = get_connection()
    cursor = conn.cursor(buffered=True)
    cursor.execute("SELECT project_name FROM projects WHERE id = %s", (project_id,))
    result = cursor.fetchone()
    cursor.close()
    conn.close()
    return result[0] if result else "Unknown Project"


def check_color_exists(color, exclude_project_id=None):
    conn = get_connection()
    cursor = conn.cursor(buffered=True)
    if exclude_project_id:
        cursor.execute(
            "SELECT project_name FROM projects WHERE color = %s AND id != %s",
            (color, exclude_project_id),
        )
    else:
        cursor.execute("SELECT project_name FROM projects WHERE color = %s", (color,))
    result = cursor.fetchone()
    cursor.close()
    conn.close()
    return result[0] if result else None


def get_project_by_id(project_id):
    conn = get_connection()
    cursor = conn.cursor(dictionary=True, buffered=True)
    query = """
        SELECT p.*, 
               GROUP_CONCAT(DISTINCT u_client.username ORDER BY u_client.id SEPARATOR ', ') as client_usernames,
               GROUP_CONCAT(DISTINCT u_client.id ORDER BY u_client.id SEPARATOR ',') as client_ids,
               GROUP_CONCAT(DISTINCT COALESCE(u_client.verified_level, u_client.role) ORDER BY u_client.id SEPARATOR ', ') as client_verified_levels,
               GROUP_CONCAT(DISTINCT u_client.role ORDER BY u_client.id SEPARATOR ', ') as client_roles,
               GROUP_CONCAT(DISTINCT u_crew.username SEPARATOR ', ') as crew_usernames,
               GROUP_CONCAT(DISTINCT u_crew.id SEPARATOR ',') as crew_ids,
               (SELECT COUNT(*) FROM budget_versions bv WHERE bv.project_id = p.id) as version_count,
               (SELECT CONCAT('[', GROUP_CONCAT(JSON_OBJECT(
                       'id', u.id,
                       'username', u.username,
                       'role', u.role,
                       'verified_level', COALESCE(u.verified_level, u.role)
                   ) ORDER BY u.id), ']')
                FROM client_projects cp2
                JOIN users u ON cp2.user_id = u.id
                WHERE cp2.project_id = p.id
               ) as client_details,
               (SELECT COALESCE(SUM(total), 0) FROM project_budget_values pbv 
                WHERE pbv.version_id = (SELECT id FROM budget_versions WHERE project_id = p.id ORDER BY version_number DESC LIMIT 1)
               ) as latest_budget_total,
               (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE project_id = p.id) as total_paid
        FROM projects p
        LEFT JOIN client_projects cp ON p.id = cp.project_id
        LEFT JOIN users u_client ON cp.user_id = u_client.id
        LEFT JOIN crew_projects crp ON p.id = crp.project_id
        LEFT JOIN users u_crew ON crp.user_id = u_crew.id
        WHERE p.id = %s
        GROUP BY p.id
    """
    cursor.execute(query, (project_id,))
    result = cursor.fetchone()

    if result:
        raw_cd = result.get("client_details")
        if isinstance(raw_cd, (bytes, bytearray)):
            raw_cd = raw_cd.decode("utf-8")
        if isinstance(raw_cd, str):
            try:
                result["client_details"] = json.loads(raw_cd)
            except Exception:
                result["client_details"] = []
        elif not raw_cd:
            result["client_details"] = []
        result["project_image"] = project_image_url(result.get("id"), result.get("project_image"))

        result["latest_budget_total"] = float(result["latest_budget_total"] or 0)
        result["total_paid"] = float(result["total_paid"] or 0)
        result["balance"] = result["latest_budget_total"] - result["total_paid"]

        # Fetch Map Routes
        cursor.execute("SELECT * FROM project_map_routes WHERE project_id = %s", (project_id,))
        routes = cursor.fetchall()
        route_locations = []
        if routes:
            route_ids = tuple([r['id'] for r in routes])
            if len(route_ids) == 1:
                cursor.execute("SELECT * FROM project_map_route_locations WHERE route_id = %s ORDER BY sequence", (route_ids[0],))
            else:
                format_strings = ','.join(['%s'] * len(route_ids))
                cursor.execute(f"SELECT * FROM project_map_route_locations WHERE route_id IN ({format_strings}) ORDER BY sequence", route_ids)
            locs = cursor.fetchall()
            
            for r in routes:
                r_locs = [l for l in locs if l['route_id'] == r['id']]
                route_locations.append({
                    "id": r['id'],
                    "title": r['title'],
                    "color": r['color'],
                    "startTime": r.get('start_time', '08:00'),
                    "startDate": r.get('start_date', ''),
                    "vehicleType": r.get('vehicle_type', 'sedan'),
                    "locations": [{"id": l['id'], "name": l['name'], "address": l['address']} for l in r_locs]
                })
        result['route_locations'] = route_locations

        # Fetch Crew Hierarchy
        cursor.execute("SELECT * FROM project_crew_hierarchy_nodes WHERE project_id = %s", (project_id,))
        nodes = cursor.fetchall()
        if nodes:
            node_ids = tuple([n['id'] for n in nodes])
            if len(node_ids) == 1:
                cursor.execute("SELECT * FROM project_crew_hierarchy_members WHERE node_id = %s", (node_ids[0],))
            else:
                format_strings = ','.join(['%s'] * len(node_ids))
                cursor.execute(f"SELECT * FROM project_crew_hierarchy_members WHERE node_id IN ({format_strings})", node_ids)
            members = cursor.fetchall()

            node_dict = {}
            for n in nodes:
                node_dict[n['id']] = {
                    "id": n['id'],
                    "department": n['department'],
                    "members": [{"name": m['name'], "role": m['role']} for m in members if m['node_id'] == n['id']],
                    "children": []
                }
            
            root_node = None
            for n in nodes:
                if n['parent_id']:
                    parent = node_dict.get(n['parent_id'])
                    if parent:
                        parent['children'].append(node_dict[n['id']])
                else:
                    root_node = node_dict[n['id']]
            result['crew_hierarchy_data'] = root_node
        else:
            result['crew_hierarchy_data'] = None
            
        # Fetch Equipment Hero Data
        cursor.execute("SELECT * FROM project_equipment_heroes WHERE project_id = %s", (project_id,))
        hero_data = cursor.fetchone()
        
        # In get_project_by_id, equipment_data historically contained hero and heroSecondary.
        # The frontend parses it if it exists.
        if hero_data:
            hero_payload = {
                "hero": {
                    "label": hero_data['hero_label'],
                    "name": hero_data['hero_name'],
                    "details": hero_data['hero_details'],
                    "status": hero_data['hero_status']
                },
                "heroSecondary": {
                    "label": hero_data['secondary_label'],
                    "name": hero_data['secondary_name'],
                    "details": hero_data['secondary_details'],
                    "status": hero_data['secondary_status']
                } if hero_data['secondary_name'] else None
            }
            result['equipment_data'] = json.dumps(hero_payload)

    cursor.close()
    conn.close()
    return result


def insert_department(department_name, phase_id=2):
    conn = get_connection()
    cursor = conn.cursor(buffered=True)
    cursor.execute(
        "SELECT COALESCE(MAX(sort_order), 0) FROM departments WHERE phase_id = %s",
        (phase_id,),
    )
    max_order = cursor.fetchone()[0]

    cursor.execute(
        "INSERT INTO departments (department_name, phase_id, sort_order) VALUES (%s, %s, %s)",
        (department_name, phase_id, max_order + 1),
    )
    conn.commit()
    new_id = cursor.lastrowid
    cursor.close()
    conn.close()
    return new_id


def get_departments():
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    cursor.execute(
        "SELECT d.*, p.phase_name FROM departments d LEFT JOIN budget_phases p ON d.phase_id = p.id ORDER BY d.sort_order ASC, d.id DESC"
    )
    result = cursor.fetchall()
    cursor.close()
    conn.close()
    return result


def update_departments_order(ordered_ids):
    """
    Updates the sort_order for a list of department IDs.
    """
    conn = get_connection()
    cursor = conn.cursor()
    try:
        for index, dept_id in enumerate(ordered_ids):
            cursor.execute(
                "UPDATE departments SET sort_order = %s WHERE id = %s",
                (index, dept_id),
            )
        conn.commit()
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cursor.close()
        conn.close()
    return True


def get_categories():
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    cursor.execute(
        """
        SELECT c.*, d.department_name
        FROM categories c
        JOIN departments d ON c.department_id = d.id
        ORDER BY c.id DESC
    """
    )
    result = cursor.fetchall()
    cursor.close()
    conn.close()
    return result


def insert_category(category_name, department_id):
    conn = get_connection()
    cursor = conn.cursor(buffered=True)
    cursor.execute(
        "SELECT COALESCE(MAX(sort_order), 0) FROM categories WHERE department_id = %s",
        (department_id,),
    )
    max_order = cursor.fetchone()[0]

    cursor.execute(
        "INSERT INTO categories (category_name, department_id, sort_order) VALUES (%s, %s, %s)",
        (category_name, department_id, max_order + 1),
    )
    conn.commit()
    new_id = cursor.lastrowid
    cursor.close()
    conn.close()
    return new_id


def get_budget_items():
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    cursor.execute(
        """
        SELECT b.*, c.category_name
        FROM budget_items b
        JOIN categories c ON b.category_id = c.id
        ORDER BY b.id DESC
    """
    )
    result = cursor.fetchall()
    cursor.close()
    conn.close()
    return result


def insert_budget_item(item_name, category_id):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute(
        "INSERT INTO budget_items (item_name, category_id) VALUES (%s, %s)",
        (item_name, category_id),
    )
    conn.commit()
    new_id = cursor.lastrowid
    cursor.close()
    conn.close()
    return new_id


def update_budget_items_order(ordered_ids):
    """
    Updates the sort_order for a list of budget item IDs.
    Expects a list of IDs in the new order.
    """
    conn = get_connection()
    cursor = conn.cursor()
    try:
        for index, item_id in enumerate(ordered_ids):
            cursor.execute(
                "UPDATE budget_items SET sort_order = %s WHERE id = %s",
                (index, item_id),
            )
        conn.commit()
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cursor.close()
        conn.close()
    return True


def update_categories_order(ordered_ids):
    """
    Updates the sort_order for a list of category IDs.
    """
    conn = get_connection()
    cursor = conn.cursor()
    try:
        for index, cat_id in enumerate(ordered_ids):
            cursor.execute(
                "UPDATE categories SET sort_order = %s WHERE id = %s",
                (index, cat_id),
            )
        conn.commit()
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cursor.close()
        conn.close()
    return True


def get_budget_values():
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    cursor.execute(
        """
        SELECT pbv.*, p.project_name, b.item_name
        FROM project_budget_values pbv
        JOIN projects p ON pbv.project_id = p.id
        JOIN budget_items b ON pbv.budget_item_id = b.id
        ORDER BY pbv.id DESC
    """
    )
    result = cursor.fetchall()
    cursor.close()
    conn.close()
    return result


def insert_budget_value(
    project_id,
    budget_item_id,
    quantity,
    rate,
    total,
    rate_type="day",
    rate_multiplier=1.0,
):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute(
        """INSERT INTO project_budget_values
           (project_id, budget_item_id, quantity, rate, rate_type, rate_multiplier, total)
           VALUES (%s, %s, %s, %s, %s, %s, %s)
           ON DUPLICATE KEY UPDATE
           quantity = VALUES(quantity),
           rate = VALUES(rate),
           rate_type = VALUES(rate_type),
           rate_multiplier = VALUES(rate_multiplier),
           total = VALUES(total)""",
        (project_id, budget_item_id, quantity, rate, rate_type, rate_multiplier, total),
    )
    conn.commit()
    new_id = cursor.lastrowid
    cursor.close()
    conn.close()
    return new_id


def get_hierarchy():
    """
    Returns the hierarchy grouped by phase using a single optimized JOIN query.
    """
    conn = get_connection()
    cursor = conn.cursor(dictionary=True, buffered=True)

    query = """
        SELECT 
            p.id as phase_id, p.phase_name,
            d.id as dept_id, d.department_name,
            c.id as cat_id, c.category_name,
            i.id as item_id, i.item_name
        FROM budget_phases p
        LEFT JOIN departments d ON p.id = d.phase_id
        LEFT JOIN categories c ON d.id = c.department_id
        LEFT JOIN budget_items i ON c.id = i.category_id
        ORDER BY p.sort_order, d.sort_order, d.id, c.sort_order, i.sort_order
    """
    cursor.execute(query)
    rows = cursor.fetchall()
    cursor.close()
    conn.close()

    phases = []
    phase_map = {}

    for row in rows:
        p_id = row["phase_id"]
        if p_id not in phase_map:
            phase = {
                "phase_id": p_id,
                "phase_name": row["phase_name"],
                "departments": [],
                "_dept_map": {},
            }
            phases.append(phase)
            phase_map[p_id] = phase

        phase = phase_map[p_id]
        d_id = row["dept_id"]

        if d_id and d_id not in phase["_dept_map"]:
            dept = {
                "id": d_id,
                "department_name": row["department_name"],
                "categories": [],
                "_cat_map": {},
            }
            phase["departments"].append(dept)
            phase["_dept_map"][d_id] = dept

        if d_id:
            dept = phase["_dept_map"][d_id]
            c_id = row["cat_id"]
            if c_id and c_id not in dept["_cat_map"]:
                cat = {"id": c_id, "category_name": row["category_name"], "items": []}
                dept["categories"].append(cat)
                dept["_cat_map"][c_id] = cat

            if c_id:
                cat = dept["_cat_map"][c_id]
                i_id = row["item_id"]
                if i_id:
                    cat["items"].append(
                        {"id": i_id, "item_name": row["item_name"], "category_id": c_id}
                    )

    for p in phases:
        p.pop("_dept_map")
        for d in p["departments"]:
            d.pop("_cat_map")

    return phases


def get_budget_values_for_project(project_id, version_id=None):
    conn = get_connection()
    cursor = conn.cursor(dictionary=True, buffered=True)

    if version_id:
        query = """
            SELECT 
                pv.budget_item_id, pv.quantity, pv.rate, pv.rate_type, 
                pv.rate_multiplier, pv.gross_revenue, pv.additional1, pv.comment1,
                pv.total, pv.is_itemized
            FROM project_budget_values pv
            WHERE pv.version_id = %s
        """
        params = (version_id,)
    else:
        query = """
            SELECT 
                pv.budget_item_id, pv.quantity, pv.rate, pv.rate_type, 
                pv.rate_multiplier, pv.gross_revenue, pv.additional1, pv.comment1,
                pv.total, pv.is_itemized
            FROM project_budget_values pv
            WHERE pv.version_id = (
                SELECT id FROM budget_versions 
                WHERE project_id = %s 
                ORDER BY version_number DESC LIMIT 1
            )
        """
        params = (project_id,)

    cursor.execute(query, params)
    rows = cursor.fetchall()

    result = {
        str(row["budget_item_id"]): {
            **row,
            "is_itemized": bool(row.get("is_itemized", 0)),
        }
        for row in rows
    }

    v_id = version_id
    if not v_id and rows:
        v_id = rows[0].get("version_id")

    if not v_id:
        cursor.execute(
            "SELECT id FROM budget_versions WHERE project_id = %s ORDER BY version_number DESC LIMIT 1",
            (project_id,),
        )
        rv = cursor.fetchone()
        v_id = rv["id"] if rv else None

    if v_id:
        cursor.execute(
            """
            SELECT budget_item_id, SUM(total) as agg_total 
            FROM budget_item_breakdowns 
            WHERE version_id = %s 
            GROUP BY budget_item_id
        """,
            (v_id,),
        )
        for b_row in cursor.fetchall():
            bid_str = str(b_row["budget_item_id"])
            if bid_str not in result:
                result[bid_str] = {
                    "budget_item_id": b_row["budget_item_id"],
                    "quantity": 0,
                    "rate": 0,
                    "rate_type": "day",
                    "rate_multiplier": 1,
                    "gross_revenue": 0,
                    "additional1": 0,
                    "comment1": "",
                    "total": b_row["agg_total"] or 0,
                    "is_itemized": True,
                }
            else:
                result[bid_str]["is_itemized"] = True
                result[bid_str]["total"] = (
                    b_row["agg_total"] or result[bid_str]["total"]
                )

    cursor.close()
    conn.close()
    return result


def get_budget_versions(project_id):
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    cursor.execute(
        "SELECT id, version_number, published_to_crew, published_to_client, created_at, published_at FROM budget_versions WHERE project_id = %s ORDER BY version_number ASC",
        (project_id,),
    )
    rows = cursor.fetchall()
    cursor.close()
    conn.close()
    return rows


def publish_budget_version(version_id, published_to_crew, published_to_client):
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute(
            """UPDATE budget_versions 
               SET published_to_crew = %s, published_to_client = %s,
                   published_at = CASE WHEN %s = 1 OR %s = 1 THEN CURRENT_TIMESTAMP ELSE NULL END
               WHERE id = %s""",
            (1 if published_to_crew else 0, 1 if published_to_client else 0,
             1 if published_to_crew else 0, 1 if published_to_client else 0, version_id),
        )
        conn.commit()
        return True
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cursor.close()
        conn.close()


def create_budget_version(project_id, source_version_id=None):
    conn = get_connection()
    cursor = conn.cursor(buffered=True)
    try:
        cursor.execute(
            "SELECT COALESCE(MAX(version_number), 0) + 1 FROM budget_versions WHERE project_id = %s",
            (project_id,),
        )
        next_version = cursor.fetchone()[0]

        cursor.execute(
            "INSERT INTO budget_versions (project_id, version_number) VALUES (%s, %s)",
            (project_id, next_version),
        )
        new_version_id = cursor.lastrowid

        if source_version_id:
            cursor.execute(
                """
                INSERT INTO project_budget_values (
                    project_id, budget_item_id, version_id, quantity, rate, rate_type, 
                    rate_multiplier, additional1, comment1, total, gross_revenue, is_itemized
                )
                SELECT 
                    project_id, budget_item_id, %s, quantity, rate, rate_type, 
                    rate_multiplier, additional1, comment1, total, gross_revenue, is_itemized
                FROM project_budget_values
                WHERE version_id = %s
                """,
                (new_version_id, source_version_id),
            )

            cursor.execute(
                """
                INSERT INTO budget_item_breakdowns (
                    project_id, version_id, budget_item_id, description, quantity, 
                    rate_type, rate_multiplier, rate, gross_revenue, additional1, total
                )
                SELECT 
                    project_id, %s, budget_item_id, description, quantity, 
                    rate_type, rate_multiplier, rate, gross_revenue, additional1, total
                FROM budget_item_breakdowns
                WHERE version_id = %s
                """,
                (new_version_id, source_version_id),
            )

        conn.commit()
        return new_version_id
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cursor.close()
        conn.close()


def delete_budget_version(version_id):
    conn = get_connection()
    cursor = conn.cursor(buffered=True)
    try:
        cursor.execute(
            "SELECT project_id FROM budget_versions WHERE id = %s", (version_id,)
        )
        row = cursor.fetchone()
        if not row:
            return False
        project_id = row[0]

        cursor.execute(
            "DELETE FROM project_budget_values WHERE version_id = %s", (version_id,)
        )

        cursor.execute("DELETE FROM budget_versions WHERE id = %s", (version_id,))

        cursor.execute(
            "SELECT id FROM budget_versions WHERE project_id = %s ORDER BY version_number ASC, created_at ASC",
            (project_id,),
        )
        remaining = cursor.fetchall()
        for idx, (v_id,) in enumerate(remaining):
            cursor.execute(
                "UPDATE budget_versions SET version_number = %s WHERE id = %s",
                (idx + 1, v_id),
            )

        conn.commit()
        return True
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cursor.close()
        conn.close()


def insert_budget_values_batch(project_id, version_id, values, client_ids=None):
    """
    values: list of { budget_item_id, quantity, rate, total }
    client_ids: optional list of user_ids (role='client') to associate with the project
    Uses INSERT ... ON DUPLICATE KEY UPDATE so re-submitting a project
    updates existing rows rather than duplicating them.
    """
    if not values:
        return 0

    conn = get_connection()
    cursor = conn.cursor()

    try:
        sql = """
            INSERT INTO project_budget_values
                (project_id, version_id, budget_item_id, quantity, rate, rate_type, rate_multiplier, gross_revenue, additional1, comment1, total, is_itemized)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE
                quantity    = VALUES(quantity),
                rate        = VALUES(rate),
                rate_type   = VALUES(rate_type),
                rate_multiplier = VALUES(rate_multiplier),
                gross_revenue = VALUES(gross_revenue),
                additional1 = VALUES(additional1),
                comment1    = VALUES(comment1),
                total       = VALUES(total),
                is_itemized  = VALUES(is_itemized)
        """
        rows = [
            (
                project_id,
                version_id,
                v["budget_item_id"],
                v["quantity"],
                v["rate"],
                v.get("rate_type", "day"),
                v.get("rate_multiplier", 1.0),
                v.get("gross_revenue", 0),
                v.get("additional1", 0),
                v.get("comment1", ""),
                v["total"],
                v.get("is_itemized", 0),
            )
            for v in values
        ]
        cursor.executemany(sql, rows)
        affected = cursor.rowcount

        if client_ids is not None:
            cursor.execute(
                "DELETE FROM client_projects WHERE project_id = %s", (project_id,)
            )
            if client_ids:
                client_sql = (
                    "INSERT INTO client_projects (user_id, project_id) VALUES (%s, %s)"
                )
                client_rows = [(c_id, project_id) for c_id in client_ids]
                cursor.executemany(client_sql, client_rows)

        conn.commit()
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cursor.close()
        conn.close()

    return affected


def get_budget_item_breakdowns(project_id, version_id, budget_item_id):
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    query = """
        SELECT * FROM budget_item_breakdowns 
        WHERE project_id = %s AND version_id = %s AND budget_item_id = %s
        ORDER BY id ASC
    """
    cursor.execute(query, (project_id, version_id, budget_item_id))
    result = cursor.fetchall()
    cursor.close()
    conn.close()
    return result


def get_all_budget_breakdowns(project_id, version_id=None):
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    if version_id:
        query = """
            SELECT * FROM budget_item_breakdowns 
            WHERE project_id = %s AND version_id = %s
            ORDER BY budget_item_id ASC, id ASC
        """
        params = (project_id, version_id)
    else:
        query = """
            SELECT * FROM budget_item_breakdowns 
            WHERE project_id = %s AND version_id = (
                SELECT id FROM budget_versions 
                WHERE project_id = %s 
                ORDER BY version_number DESC LIMIT 1
            )
            ORDER BY budget_item_id ASC, id ASC
        """
        params = (project_id, project_id)
        
    cursor.execute(query, params)
    rows = cursor.fetchall()
    cursor.close()
    conn.close()
    
    breakdowns = {}
    for row in rows:
        item_id = str(row['budget_item_id'])
        if item_id not in breakdowns:
            breakdowns[item_id] = []
        breakdowns[item_id].append(row)
    return breakdowns


def save_budget_item_breakdowns_batch(
    project_id, version_id, budget_item_id, breakdown_items
):
    def to_float(val, default=0.0):
        try:
            if val is None or val == "":
                return default
            return float(val)
        except (ValueError, TypeError):
            return default

    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "DELETE FROM budget_item_breakdowns WHERE project_id = %s AND version_id = %s AND budget_item_id = %s",
            (project_id, version_id, budget_item_id),
        )

        if breakdown_items:
            query = """
                INSERT INTO budget_item_breakdowns 
                (project_id, version_id, budget_item_id, description, quantity, rate_type, rate_multiplier, rate, gross_revenue, additional1, total)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            """
            rows = [
                (
                    project_id,
                    version_id,
                    budget_item_id,
                    b.get("description", ""),
                    to_float(b.get("quantity"), 0.0),
                    b.get("rate_type", "day"),
                    to_float(b.get("rate_multiplier"), 1.0),
                    to_float(b.get("rate"), 0.0),
                    to_float(b.get("gross_revenue"), 0.0),
                    to_float(b.get("additional1"), 0.0),
                    to_float(b.get("total"), 0.0),
                )
                for b in breakdown_items
            ]
            cursor.executemany(query, rows)

        conn.commit()
        return True
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cursor.close()
        conn.close()


def insert_payment(project_id, amount, payment_date, notes="", bank_ref=None, payment_method="Bank Transfer", description=None, signatory_id=None, signatory_name=None, signatory_role=None, actor_user_id=None):
    from .finance_migrations import sync_payment_to_ledger

    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "INSERT INTO payments (project_id, amount, payment_date, notes, bank_ref, payment_method, description, signatory_id, signatory_name, signatory_role) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (project_id, amount, payment_date, notes, bank_ref, payment_method, description, signatory_id, signatory_name, signatory_role),
        )
        new_id = cursor.lastrowid
        sync_payment_to_ledger(cursor, new_id, actor_user_id=actor_user_id or signatory_id)
        conn.commit()
        return new_id
    except Exception:
        conn.rollback()
        raise
    finally:
        cursor.close()
        conn.close()


def update_payment(payment_id, project_id, amount=None, payment_date=None, notes=None, bank_ref=None, payment_method=None, description=None, signatory_id=None, signatory_name=None, signatory_role=None, published_to_client=None, actor_user_id=None):
    from .finance_migrations import sync_payment_to_ledger

    conn = get_connection()
    cursor = conn.cursor()
    try:
        fields = []
        params = []
        if amount is not None:
            fields.append("amount = %s")
            params.append(amount)
        if payment_date is not None:
            fields.append("payment_date = %s")
            params.append(payment_date)
        if notes is not None:
            fields.append("notes = %s")
            params.append(notes)
        if bank_ref is not None:
            fields.append("bank_ref = %s")
            params.append(bank_ref)
        if payment_method is not None:
            fields.append("payment_method = %s")
            params.append(payment_method)
        if description is not None:
            fields.append("description = %s")
            params.append(description)
        if signatory_id is not None:
            fields.append("signatory_id = %s")
            params.append(signatory_id)
        if signatory_name is not None:
            fields.append("signatory_name = %s")
            params.append(signatory_name)
        if signatory_role is not None:
            fields.append("signatory_role = %s")
            params.append(signatory_role)
        if published_to_client is not None:
            pub_val = 1 if published_to_client else 0
            fields.append("published_to_client = %s")
            params.append(pub_val)
            fields.append("published_at = CASE WHEN %s = 1 THEN CURRENT_TIMESTAMP ELSE NULL END")
            params.append(pub_val)

        if not fields:
            return True

        params.extend([payment_id, project_id])
        query = f"UPDATE payments SET {', '.join(fields)} WHERE id = %s AND project_id = %s"
        cursor.execute(query, tuple(params))
        if cursor.rowcount > 0:
            sync_payment_to_ledger(cursor, payment_id, actor_user_id=actor_user_id or signatory_id)
        conn.commit()
        return True
    except Exception:
        conn.rollback()
        raise
    finally:
        cursor.close()
        conn.close()


def get_payments_for_project(project_id):
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    cursor.execute(
        "SELECT id, amount, payment_date, status, notes, bank_ref, payment_method, description, signatory_id, signatory_name, signatory_role, published_to_client, published_at FROM payments WHERE project_id = %s ORDER BY payment_date DESC, id DESC",
        (project_id,),
    )
    result = cursor.fetchall()
    cursor.close()
    conn.close()
    return result


def get_eligible_signatories():
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    cursor.execute("""
        SELECT DISTINCT u.id, u.username, u.full_name, r.name as role_name
        FROM users u
        JOIN user_roles ur ON u.id = ur.user_id
        JOIN roles r ON ur.role_id = r.id
        WHERE LOWER(r.name) IN ('director', 'manager', 'accountant') AND u.is_approved = 1
        ORDER BY 
            CASE 
                WHEN LOWER(r.name) = 'director' THEN 1
                WHEN LOWER(r.name) = 'manager' THEN 2
                WHEN LOWER(r.name) = 'accountant' THEN 3
                ELSE 4 
            END,
            COALESCE(u.full_name, u.username) ASC
    """)
    signatories = cursor.fetchall()
    cursor.close()
    conn.close()
    return signatories


def get_admin_financial_summary():
    """Return firm-wide financial KPIs with canonical accounting field names and legacy aliases."""
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    # Optimized derived join: aggregates latest versions across all projects in 1 single pass
    query = """
        SELECT 
            COALESCE(SUM(latest_bv.total), 0) as quoted_client_total,
            COALESCE(SUM(latest_bv.gross_revenue), 0) as budgeted_direct_cost,
            COALESCE((SELECT SUM(amount) FROM payments), 0) as total_received
        FROM projects p
        LEFT JOIN (
            SELECT 
                bv.project_id,
                SUM(pbv.gross_revenue) as gross_revenue,
                SUM(pbv.total) as total
            FROM budget_versions bv
            JOIN (
                SELECT project_id, MAX(version_number) as max_version
                FROM budget_versions
                GROUP BY project_id
            ) latest ON bv.project_id = latest.project_id AND bv.version_number = latest.max_version
            JOIN project_budget_values pbv ON pbv.version_id = bv.id
            GROUP BY bv.project_id
        ) latest_bv ON latest_bv.project_id = p.id
    """
    cursor.execute(query)
    result = cursor.fetchone()
    cursor.close()
    conn.close()

    if result:
        quoted_client_total = float(result["quoted_client_total"] or 0)
        budgeted_direct_cost = float(result["budgeted_direct_cost"] or 0)
        projected_gross_margin = quoted_client_total - budgeted_direct_cost
        total_received = float(result["total_received"] or 0)

        result["quoted_client_total"] = quoted_client_total
        result["budgeted_direct_cost"] = budgeted_direct_cost
        result["projected_gross_margin"] = projected_gross_margin
        result["total_received"] = total_received
        result["pending_balance"] = quoted_client_total - total_received
        # Preserve legacy keys while correcting gross_profit to reflect margin, not direct cost
        result["gross_revenue"] = quoted_client_total
        result["gross_profit"] = projected_gross_margin

    return result


def get_all_projects_financials():
    """Return per-project financial rollups with canonical budget/margin fields and legacy aliases."""
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    # Optimized derived join: eliminates N filesorts and dependent subqueries
    query = """
        SELECT 
            p.id, 
            p.project_name, 
            p.code_name,
            p.status,
            COALESCE(latest_bv.gross_revenue, 0) as budgeted_direct_cost,
            COALESCE(latest_bv.total, 0) as quoted_client_total,
            COALESCE(pay.total_paid, 0) as total_paid
        FROM projects p
        LEFT JOIN (
            SELECT 
                bv.project_id,
                SUM(pbv.gross_revenue) as gross_revenue,
                SUM(pbv.total) as total
            FROM budget_versions bv
            JOIN (
                SELECT project_id, MAX(version_number) as max_version
                FROM budget_versions
                GROUP BY project_id
            ) latest ON bv.project_id = latest.project_id AND bv.version_number = latest.max_version
            JOIN project_budget_values pbv ON pbv.version_id = bv.id
            GROUP BY bv.project_id
        ) latest_bv ON latest_bv.project_id = p.id
        LEFT JOIN (
            SELECT project_id, SUM(amount) as total_paid
            FROM payments
            GROUP BY project_id
        ) pay ON pay.project_id = p.id
        ORDER BY p.id DESC
    """
    cursor.execute(query)
    result = cursor.fetchall()

    for res in result:
        direct_cost = float(res["budgeted_direct_cost"] or 0)
        client_total = float(res["quoted_client_total"] or 0)
        total_paid = float(res["total_paid"] or 0)
        projected_margin = client_total - direct_cost

        res["budgeted_direct_cost"] = direct_cost
        res["quoted_client_total"] = client_total
        res["projected_gross_margin"] = projected_margin
        res["total_paid"] = total_paid
        res["balance"] = client_total - total_paid
        # Preserve legacy keys for existing dashboard and vault consumers
        res["latest_gross_total"] = direct_cost
        res["latest_budget_total"] = client_total

    cursor.close()
    conn.close()
    return result


# milestones
def update_project_status(project_id, status):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute(
        "UPDATE projects SET status = %s WHERE id = %s", (status, project_id)
    )
    conn.commit()
    cursor.close()
    conn.close()
    return True


def run_project_locations_migration():
    pass


def run_budget_migration():
    print("Migration: Starting...")
    conn = get_connection()
    print("Migration: Connected.")
    cursor = conn.cursor()
    try:
        print("Migration: Creating budget_versions table...")
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS budget_versions (
                id INT AUTO_INCREMENT PRIMARY KEY,
                project_id INT NOT NULL,
                version_number INT NOT NULL,
                published_to_crew TINYINT(1) DEFAULT 0,
                published_to_client TINYINT(1) DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
            )
        """
        )

        print("Migration: Checking for published_to_crew column...")
        cursor.execute("SHOW COLUMNS FROM budget_versions LIKE 'published_to_crew'")
        if not cursor.fetchone():
            print("Migration: Adding published_to_crew column...")
            cursor.execute(
                "ALTER TABLE budget_versions ADD COLUMN published_to_crew TINYINT(1) DEFAULT 0"
            )

        print("Migration: Checking for published_to_client column...")
        cursor.execute("SHOW COLUMNS FROM budget_versions LIKE 'published_to_client'")
        if not cursor.fetchone():
            print("Migration: Adding published_to_client column...")
            cursor.execute(
                "ALTER TABLE budget_versions ADD COLUMN published_to_client TINYINT(1) DEFAULT 0"
            )

        print("Migration: Checking for published_at column...")
        cursor.execute("SHOW COLUMNS FROM budget_versions LIKE 'published_at'")
        if not cursor.fetchone():
            print("Migration: Adding published_at column...")
            cursor.execute(
                "ALTER TABLE budget_versions ADD COLUMN published_at TIMESTAMP NULL DEFAULT NULL"
            )

        print("Migration: Checking for version_id column...")
        cursor.execute("SHOW COLUMNS FROM project_budget_values LIKE 'version_id'")
        if not cursor.fetchone():
            print("Migration: Adding version_id column...")
            cursor.execute(
                "ALTER TABLE project_budget_values ADD COLUMN version_id INT"
            )

        print("Migration: Creating Version 1 for existing projects...")
        cursor.execute(
            """
            INSERT INTO budget_versions (project_id, version_number)
            SELECT DISTINCT project_id, 1 
            FROM project_budget_values 
            WHERE project_id NOT IN (SELECT DISTINCT project_id FROM budget_versions)
        """
        )

        print("Migration: Linking budget values to Version 1...")
        cursor.execute(
            """
            UPDATE project_budget_values pbv
            JOIN budget_versions bv ON pbv.project_id = bv.project_id AND bv.version_number = 1
            SET pbv.version_id = bv.id
            WHERE pbv.version_id IS NULL
        """
        )

        print("Migration: Updating index...")
        try:
            cursor.execute("ALTER TABLE project_budget_values DROP INDEX project_id")
            print("Migration: Dropped old index.")
        except:
            pass
        try:
            cursor.execute(
                "CREATE UNIQUE INDEX idx_version_item ON project_budget_values (version_id, budget_item_id)"
            )
            print("Migration: Created new unique index.")
        except:
            pass

        print("Migration: Checking for is_itemized column...")
        cursor.execute("SHOW COLUMNS FROM project_budget_values LIKE 'is_itemized'")
        if not cursor.fetchone():
            print("Migration: Adding is_itemized column...")
            cursor.execute(
                "ALTER TABLE project_budget_values ADD COLUMN is_itemized TINYINT(1) DEFAULT 0"
            )

        print("Migration: Creating budget_item_breakdowns table...")
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS budget_item_breakdowns (
                id INT AUTO_INCREMENT PRIMARY KEY,
                project_id INT NOT NULL,
                version_id INT NOT NULL,
                budget_item_id INT NOT NULL,
                description TEXT,
                quantity DECIMAL(15, 2) DEFAULT 0,
                rate_type VARCHAR(50) DEFAULT 'day',
                rate_multiplier DECIMAL(15, 2) DEFAULT 1.0,
                rate DECIMAL(15, 2) DEFAULT 0,
                gross_revenue DECIMAL(15, 2) DEFAULT 0,
                additional1 DECIMAL(15, 2) DEFAULT 0,
                total DECIMAL(15, 2) DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
                FOREIGN KEY (version_id) REFERENCES budget_versions(id) ON DELETE CASCADE,
                FOREIGN KEY (budget_item_id) REFERENCES budget_items(id) ON DELETE CASCADE
            )
        """
        )

        print("Migration: Checking for email column in users...")
        cursor.execute("SHOW COLUMNS FROM users LIKE 'email'")
        if not cursor.fetchone():
            print("Migration: Adding email column to users...")
            cursor.execute("ALTER TABLE users ADD COLUMN email VARCHAR(255) NULL")

        print("Migration: Checking for profile_image column in users...")
        cursor.execute("SHOW COLUMNS FROM users LIKE 'profile_image'")
        if not cursor.fetchone():
            print("Migration: Adding profile_image column to users...")
            cursor.execute("ALTER TABLE users ADD COLUMN profile_image LONGTEXT NULL")

        print("Migration: Checking for theme_mode column in users...")
        cursor.execute("SHOW COLUMNS FROM users LIKE 'theme_mode'")
        if not cursor.fetchone():
            print("Migration: Adding theme_mode column to users...")
            cursor.execute("ALTER TABLE users ADD COLUMN theme_mode VARCHAR(50) DEFAULT 'dark'")

        print("Migration: Checking for email_notifications column in users...")
        cursor.execute("SHOW COLUMNS FROM users LIKE 'email_notifications'")
        if not cursor.fetchone():
            print("Migration: Adding email_notifications column to users...")
            cursor.execute("ALTER TABLE users ADD COLUMN email_notifications TINYINT(1) DEFAULT 1")

        print("Migration: Checking for pause_notifications column in users...")
        cursor.execute("SHOW COLUMNS FROM users LIKE 'pause_notifications'")
        if not cursor.fetchone():
            print("Migration: Adding pause_notifications column to users...")
            cursor.execute("ALTER TABLE users ADD COLUMN pause_notifications TINYINT(1) DEFAULT 0")

        try:
            cursor.execute("ALTER TABLE project_map_routes ADD COLUMN start_time VARCHAR(10) DEFAULT '08:00'")
            print("Migration: Added start_time to project_map_routes.")
        except Exception as e:
            if "Duplicate column name" not in str(e):
                print(f"Migration error for project_map_routes: {e}")

        print("Migration: Creating department_crew_assignments table...")
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS department_crew_assignments (
                project_id INT NOT NULL,
                department_id INT NOT NULL,
                user_id INT NOT NULL,
                PRIMARY KEY (project_id, department_id, user_id),
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
                FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE CASCADE,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        """
        )

        print("Migration: Creating category_crew_assignments table...")
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS category_crew_assignments (
                project_id INT NOT NULL,
                category_id INT NOT NULL,
                user_id INT NOT NULL,
                PRIMARY KEY (project_id, category_id, user_id),
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
                FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        """
        )

        print("Migration: Checking for published_to_client column in payments...")
        cursor.execute("SHOW COLUMNS FROM payments LIKE 'published_to_client'")
        if not cursor.fetchone():
            print("Migration: Adding published_to_client column to payments...")
            cursor.execute("ALTER TABLE payments ADD COLUMN published_to_client TINYINT(1) DEFAULT 0")

        print("Migration: Checking for published_at column in payments...")
        cursor.execute("SHOW COLUMNS FROM payments LIKE 'published_at'")
        if not cursor.fetchone():
            print("Migration: Adding published_at column to payments...")
            cursor.execute("ALTER TABLE payments ADD COLUMN published_at TIMESTAMP NULL DEFAULT NULL")

        print("Migration: Creating budget_item_crew_assignments table...")
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS budget_item_crew_assignments (
                project_id INT NOT NULL,
                budget_item_id INT NOT NULL,
                user_id INT NOT NULL,
                PRIMARY KEY (project_id, budget_item_id, user_id),
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
                FOREIGN KEY (budget_item_id) REFERENCES budget_items(id) ON DELETE CASCADE,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        """
        )

        print("Migration: Committing...")
        conn.commit()
        print("Migration: Success!")
        return "Migration Success"
    except Exception as e:
        print(f"Migration: Error - {str(e)}")
        conn.rollback()
        return f"Migration failed: {str(e)}"
    finally:
        cursor.close()
        conn.close()


def get_project_department_crew(project_id):
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    query = """
        SELECT dca.department_id, u.id as user_id, u.username, u.full_name, u.profile_image
        FROM department_crew_assignments dca
        JOIN users u ON dca.user_id = u.id
        WHERE dca.project_id = %s
    """
    cursor.execute(query, (project_id,))
    rows = cursor.fetchall()
    cursor.close()
    conn.close()
    
    # Group by department_id
    result = {}
    for r in rows:
        dept_id = str(r["department_id"])
        if dept_id not in result:
            result[dept_id] = []
        result[dept_id].append({
            "id": r["user_id"],
            "username": r["username"],
            "full_name": r["full_name"],
            "profile_image": avatar_url(r["user_id"], r["profile_image"])
        })
    return result


def update_project_department_crew(project_id, department_id, user_ids):
    conn = get_connection()
    cursor = conn.cursor()
    try:
        # Clear existing assignments for this project and department
        cursor.execute(
            "DELETE FROM department_crew_assignments WHERE project_id = %s AND department_id = %s",
            (project_id, department_id)
        )
        # Add new assignments
        if user_ids:
            insert_query = """
                INSERT INTO department_crew_assignments (project_id, department_id, user_id)
                VALUES (%s, %s, %s)
            """
            rows = [(project_id, department_id, u_id) for u_id in user_ids]
            cursor.executemany(insert_query, rows)
        conn.commit()
        return True
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cursor.close()
        conn.close()

def get_project_category_crew(project_id):
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    query = """
        SELECT cca.category_id, u.id as user_id, u.username, u.full_name, u.profile_image
        FROM category_crew_assignments cca
        JOIN users u ON cca.user_id = u.id
        WHERE cca.project_id = %s
    """
    cursor.execute(query, (project_id,))
    rows = cursor.fetchall()
    cursor.close()
    conn.close()
    
    result = {}
    for r in rows:
        cat_id = str(r["category_id"])
        if cat_id not in result:
            result[cat_id] = []
        result[cat_id].append({
            "id": r["user_id"],
            "username": r["username"],
            "full_name": r["full_name"],
            "profile_image": avatar_url(r["user_id"], r["profile_image"])
        })
    return result

def update_project_category_crew(project_id, category_id, user_ids):
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "DELETE FROM category_crew_assignments WHERE project_id = %s AND category_id = %s",
            (project_id, category_id)
        )
        if user_ids:
            insert_query = """
                INSERT INTO category_crew_assignments (project_id, category_id, user_id)
                VALUES (%s, %s, %s)
            """
            rows = [(project_id, category_id, u_id) for u_id in user_ids]
            cursor.executemany(insert_query, rows)
        conn.commit()
        return True
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cursor.close()
        conn.close()

def get_project_budget_item_crew(project_id):
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    query = """
        SELECT bca.budget_item_id, u.id as user_id, u.username, u.full_name, u.profile_image
        FROM budget_item_crew_assignments bca
        JOIN users u ON bca.user_id = u.id
        WHERE bca.project_id = %s
    """
    cursor.execute(query, (project_id,))
    rows = cursor.fetchall()
    cursor.close()
    conn.close()
    
    result = {}
    for r in rows:
        item_id = str(r["budget_item_id"])
        if item_id not in result:
            result[item_id] = []
        result[item_id].append({
            "id": r["user_id"],
            "username": r["username"],
            "full_name": r["full_name"],
            "profile_image": avatar_url(r["user_id"], r["profile_image"])
        })
    return result

def update_project_budget_item_crew(project_id, budget_item_id, user_ids):
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "DELETE FROM budget_item_crew_assignments WHERE project_id = %s AND budget_item_id = %s",
            (project_id, budget_item_id)
        )
        if user_ids:
            insert_query = """
                INSERT INTO budget_item_crew_assignments (project_id, budget_item_id, user_id)
                VALUES (%s, %s, %s)
            """
            rows = [(project_id, budget_item_id, u_id) for u_id in user_ids]
            cursor.executemany(insert_query, rows)
        conn.commit()
        return True
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cursor.close()
        conn.close()




# --- EQUIPMENT RELATIONAL DB OPERATIONS ---

def get_project_equipment_full(project_id):
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    
    # Get hero data from new tables
    cursor.execute('SELECT * FROM project_equipment_heroes WHERE project_id = %s', (project_id,))
    hero_row = cursor.fetchone()
    
    hero_data = None
    hero_secondary_data = None
    
    if hero_row:
        hero_data = {
            "label": hero_row['hero_label'],
            "name": hero_row['hero_name'],
            "details": hero_row['hero_details'],
            "status": hero_row['hero_status']
        }
        if hero_row['secondary_name']:
            hero_secondary_data = {
                "label": hero_row['secondary_label'],
                "name": hero_row['secondary_name'],
                "details": hero_row['secondary_details'],
                "status": hero_row['secondary_status']
            }

    # Get departments
    cursor.execute('SELECT * FROM project_equipment_departments WHERE project_id = %s ORDER BY created_at', (project_id,))
    departments = cursor.fetchall()
    
    # Get items for these departments
    if departments:
        dept_ids = tuple([d['id'] for d in departments])
        if len(dept_ids) == 1:
            cursor.execute('SELECT * FROM project_equipment_items WHERE department_id = %s ORDER BY created_at', (dept_ids[0],))
        else:
            format_strings = ','.join(['%s'] * len(dept_ids))
            cursor.execute(f'SELECT * FROM project_equipment_items WHERE department_id IN ({format_strings}) ORDER BY created_at', dept_ids)
        items = cursor.fetchall()
        
        # Group items by department
        for d in departments:
            d['items'] = [i for i in items if i['department_id'] == d['id']]
            # Format IDs as strings for frontend
            d['id'] = str(d['id'])
            for item in d['items']:
                item['id'] = str(item['id'])
    
    cursor.close()
    conn.close()
    
    return {
        'hero': hero_data,
        'heroSecondary': hero_secondary_data,
        'departments': departments
    }

def create_equipment_department(project_id, name):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute('INSERT INTO project_equipment_departments (project_id, name) VALUES (%s, %s)', (project_id, name))
    conn.commit()
    new_id = cursor.lastrowid
    cursor.close()
    conn.close()
    return {'id': str(new_id), 'name': name, 'items': []}

def _project_id_of(query, key):
    """project_id from a one-column lookup, or None if no row matches (access checks)."""
    conn = get_connection()
    cursor = conn.cursor(buffered=True)
    cursor.execute(query, (key,))
    row = cursor.fetchone()
    cursor.close()
    conn.close()
    return row[0] if row else None

def get_equipment_department_project_id(department_id):
    return _project_id_of('SELECT project_id FROM project_equipment_departments WHERE id = %s', department_id)

def get_equipment_item_project_id(item_id):
    return _project_id_of(
        'SELECT d.project_id FROM project_equipment_items i '
        'JOIN project_equipment_departments d ON d.id = i.department_id WHERE i.id = %s',
        item_id,
    )

def get_map_route_project_id(route_id):
    return _project_id_of('SELECT project_id FROM project_map_routes WHERE id = %s', route_id)

def update_equipment_department(department_id, name):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute('UPDATE project_equipment_departments SET name = %s WHERE id = %s', (name, department_id))
    conn.commit()
    cursor.close()
    conn.close()
    return True

def delete_equipment_department(department_id):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute('DELETE FROM project_equipment_departments WHERE id = %s', (department_id,))
    conn.commit()
    cursor.close()
    conn.close()
    return True

def create_equipment_item(department_id, name, qty=1):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute('INSERT INTO project_equipment_items (department_id, name, qty) VALUES (%s, %s, %s)', (department_id, name, qty))
    conn.commit()
    new_id = cursor.lastrowid
    cursor.close()
    conn.close()
    return {'id': str(new_id), 'name': name, 'qty': qty}

def update_equipment_item(item_id, name=None, qty=None):
    conn = get_connection()
    cursor = conn.cursor()
    if name is not None and qty is not None:
        cursor.execute('UPDATE project_equipment_items SET name = %s, qty = %s WHERE id = %s', (name, qty, item_id))
    elif name is not None:
        cursor.execute('UPDATE project_equipment_items SET name = %s WHERE id = %s', (name, item_id))
    elif qty is not None:
        cursor.execute('UPDATE project_equipment_items SET qty = %s WHERE id = %s', (qty, item_id))
    conn.commit()
    cursor.close()
    conn.close()
    return True

def delete_equipment_item(item_id):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute('DELETE FROM project_equipment_items WHERE id = %s', (item_id,))
    conn.commit()
    cursor.close()
    conn.close()
    return True


def update_project_route(project_id, route_id, route_data):
    conn = get_connection()
    cursor = conn.cursor()
    
    title = route_data.get('title', '')
    route_color = route_data.get('color', '#ffffff')
    start_time = route_data.get('startTime', '08:00')
    start_date = route_data.get('startDate', '')
    vehicle_type = route_data.get('vehicleType', 'sedan')

    # Delete existing locations for this specific route
    cursor.execute("DELETE FROM project_map_route_locations WHERE route_id = %s", (route_id,))
    
    # Check if route exists to UPSERT
    cursor.execute("SELECT id FROM project_map_routes WHERE id = %s", (route_id,))
    if cursor.fetchone():
        cursor.execute(
            "UPDATE project_map_routes SET title=%s, color=%s, start_time=%s, start_date=%s, vehicle_type=%s WHERE id=%s",
            (title, route_color, start_time, start_date, vehicle_type, route_id)
        )
    else:
        cursor.execute(
            "INSERT INTO project_map_routes (id, project_id, title, color, start_time, start_date, vehicle_type) VALUES (%s, %s, %s, %s, %s, %s, %s)",
            (route_id, project_id, title, route_color, start_time, start_date, vehicle_type)
        )
        
    locations = route_data.get('locations', [])
    for i, loc in enumerate(locations):
        loc_id = str(loc.get('id', ''))
        loc_name = loc.get('name', '')
        loc_address = loc.get('address', '')
        if loc_id:
            cursor.execute(
                "INSERT INTO project_map_route_locations (id, route_id, name, address, sequence) VALUES (%s, %s, %s, %s, %s)",
                (loc_id, route_id, loc_name, loc_address, i)
            )

    conn.commit()
    cursor.close()
    conn.close()


def delete_project_route(project_id, route_id):
    conn = get_connection()
    cursor = conn.cursor()
    
    # Delete locations first
    cursor.execute("DELETE FROM project_map_route_locations WHERE route_id = %s", (route_id,))
    # Delete route
    cursor.execute("DELETE FROM project_map_routes WHERE id = %s", (route_id,))

    conn.commit()
    cursor.close()
    conn.close()


def get_budget_full_data(project_id, version_id=None, user_id=None, role=None):
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)

    if not version_id:
        cursor.execute("SELECT id FROM budget_versions WHERE project_id = %s ORDER BY version_number DESC LIMIT 1", (project_id,))
        rv = cursor.fetchone()
        version_id = rv["id"] if rv else None

    if not version_id:
        cursor.close()
        conn.close()
        return {"hierarchy": [], "values": {}, "breakdowns": []}

    query = """
    SELECT p.id as phase_id, p.phase_name, d.id as dept_id, d.department_name, c.id as cat_id, c.category_name, i.id as item_id, i.item_name FROM budget_phases p LEFT JOIN departments d ON p.id = d.phase_id LEFT JOIN categories c ON d.id = c.department_id LEFT JOIN budget_items i ON c.id = i.category_id ORDER BY p.sort_order, d.sort_order, d.id, c.sort_order, i.sort_order;
    SELECT pv.budget_item_id, pv.quantity, pv.rate, pv.rate_type, pv.rate_multiplier, pv.gross_revenue, pv.additional1, pv.comment1, pv.total, pv.is_itemized FROM project_budget_values pv WHERE pv.version_id = %s;
    SELECT budget_item_id, SUM(total) as agg_total FROM budget_item_breakdowns WHERE version_id = %s GROUP BY budget_item_id;
    SELECT * FROM budget_item_breakdowns WHERE project_id = %s AND version_id = %s ORDER BY budget_item_id ASC, id ASC;
    """
    
    results = cursor.execute(query, (version_id, version_id, project_id, version_id), multi=True)
    
    # 1: Hierarchy
    hierarchy_rows = next(results).fetchall()
    # 2: Values
    values_rows = next(results).fetchall()
    # 3: Aggs
    agg_rows = next(results).fetchall()
    # 4: Breakdowns
    breakdowns = next(results).fetchall()
    
    # Filter for crew / department head
    r_norm = str(role or "").strip().lower().replace("_", " ")
    if r_norm in ("crew", "department head") and user_id:
        cursor.execute("SELECT department_id FROM department_crew_assignments WHERE project_id = %s AND user_id = %s", (project_id, user_id))
        assigned_depts = {row["department_id"] for row in cursor.fetchall()}

        cursor.execute("SELECT category_id FROM category_crew_assignments WHERE project_id = %s AND user_id = %s", (project_id, user_id))
        assigned_cats = {row["category_id"] for row in cursor.fetchall()}

        cursor.execute("SELECT budget_item_id FROM budget_item_crew_assignments WHERE project_id = %s AND user_id = %s", (project_id, user_id))
        assigned_items = {row["budget_item_id"] for row in cursor.fetchall()}
        
        filtered_hierarchy = []
        for row in hierarchy_rows:
            d_id = row['dept_id']
            c_id = row['cat_id']
            i_id = row['item_id']
            
            # Crew can see this row if they are assigned to the dept, OR the category, OR the item itself
            if (d_id in assigned_depts) or (c_id in assigned_cats) or (i_id in assigned_items):
                filtered_hierarchy.append(row)
        
        hierarchy_rows = filtered_hierarchy

    cursor.close()
    conn.close()
    
    phases = []
    phase_map = {}
    for row in hierarchy_rows:
        p_id = row['phase_id']
        if p_id not in phase_map:
            phase = {'phase_id': p_id, 'phase_name': row['phase_name'], 'departments': [], '_dept_map': {}}
            phases.append(phase)
            phase_map[p_id] = phase
        phase = phase_map[p_id]
        d_id = row['dept_id']
        if d_id and d_id not in phase['_dept_map']:
            dept = {'id': d_id, 'department_name': row['department_name'], 'categories': [], '_cat_map': {}}
            phase['departments'].append(dept)
            phase['_dept_map'][d_id] = dept
        if d_id:
            dept = phase['_dept_map'][d_id]
            c_id = row['cat_id']
            if c_id and c_id not in dept['_cat_map']:
                cat = {'id': c_id, 'category_name': row['category_name'], 'items': []}
                dept['categories'].append(cat)
                dept['_cat_map'][c_id] = cat
            if c_id:
                cat = dept['_cat_map'][c_id]
                i_id = row['item_id']
                if i_id:
                    cat['items'].append({'id': i_id, 'item_name': row['item_name'], 'category_id': c_id})
    for p in phases:
        p.pop('_dept_map', None)
        for d in p['departments']:
            d.pop('_cat_map', None)
            
    values_map = {
        str(row['budget_item_id']): {**row, 'is_itemized': bool(row.get('is_itemized', 0))}
        for row in values_rows
    }
    
    for b_row in agg_rows:
        bid_str = str(b_row['budget_item_id'])
        if bid_str not in values_map:
            values_map[bid_str] = {
                'budget_item_id': b_row['budget_item_id'], 'quantity': 0, 'rate': 0, 'rate_type': 'day', 'rate_multiplier': 1, 'gross_revenue': 0, 'additional1': 0, 'comment1': '', 'total': b_row['agg_total'] or 0, 'is_itemized': True
            }
        else:
            values_map[bid_str]['is_itemized'] = True
            values_map[bid_str]['total'] = b_row['agg_total'] or values_map[bid_str]['total']
            
    return {'hierarchy': phases, 'values': values_map, 'breakdowns': breakdowns}


def get_budget_crew_init(project_id):
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    
    query = '''
        SELECT dca.department_id, u.id as user_id, u.username, u.full_name, u.profile_image
        FROM department_crew_assignments dca
        JOIN users u ON dca.user_id = u.id
        WHERE dca.project_id = %s;
        
        SELECT cca.category_id, u.id as user_id, u.username, u.full_name, u.profile_image
        FROM category_crew_assignments cca
        JOIN users u ON cca.user_id = u.id
        WHERE cca.project_id = %s;
        
        SELECT bca.budget_item_id, u.id as user_id, u.username, u.full_name, u.profile_image
        FROM budget_item_crew_assignments bca
        JOIN users u ON bca.user_id = u.id
        WHERE bca.project_id = %s;
        
        SELECT cp.user_id, u.username, u.full_name, u.profile_image
        FROM crew_projects cp
        JOIN users u ON cp.user_id = u.id
        WHERE cp.project_id = %s;
        
        SELECT id, version_number, published_to_crew, published_to_client, created_at, published_at 
        FROM budget_versions WHERE project_id = %s ORDER BY version_number ASC;
    '''
    
    results = cursor.execute(query, (project_id, project_id, project_id, project_id, project_id), multi=True)
    
    dept_rows = next(results).fetchall()
    dept_assign = {}
    for r in dept_rows:
        dept_id = str(r["department_id"])
        if dept_id not in dept_assign: dept_assign[dept_id] = []
        dept_assign[dept_id].append({"id": r["user_id"], "username": r["username"], "full_name": r["full_name"], "profile_image": avatar_url(r["user_id"], r["profile_image"])})
        
    cat_rows = next(results).fetchall()
    cat_assign = {}
    for r in cat_rows:
        cat_id = str(r["category_id"])
        if cat_id not in cat_assign: cat_assign[cat_id] = []
        cat_assign[cat_id].append({"id": r["user_id"], "username": r["username"], "full_name": r["full_name"], "profile_image": avatar_url(r["user_id"], r["profile_image"])})
        
    item_rows = next(results).fetchall()
    item_assign = {}
    for r in item_rows:
        item_id = str(r["budget_item_id"])
        if item_id not in item_assign: item_assign[item_id] = []
        item_assign[item_id].append({"id": r["user_id"], "username": r["username"], "full_name": r["full_name"], "profile_image": avatar_url(r["user_id"], r["profile_image"])})
        
    crew_rows = next(results).fetchall()
    project_crew = [{"id": r["user_id"], "username": r["username"], "full_name": r["full_name"], "profile_image": avatar_url(r["user_id"], r["profile_image"])} for r in crew_rows]
    
    version_rows = next(results).fetchall()
    
    cursor.close()
    conn.close()
    
    return {
        "department_crew": dept_assign,
        "category_crew": cat_assign,
        "budget_item_crew": item_assign,
        "project_crew": project_crew,
        "budget_versions": version_rows
    }


def run_indexing_migration():
    """
    Idempotently verifies and creates performance indexes across all critical tables.
    Eliminates full table scans, filesorts, and un-indexed foreign key queries.
    """
    conn = get_connection()
    cursor = conn.cursor(dictionary=True)
    try:
        cursor.execute("""
            SELECT TABLE_NAME, INDEX_NAME 
            FROM INFORMATION_SCHEMA.STATISTICS 
            WHERE TABLE_SCHEMA = COALESCE(DATABASE(), 'visiondi_production')
        """)
        existing = {(r['TABLE_NAME'], r['INDEX_NAME']) for r in cursor.fetchall()}

        indexes_to_ensure = [
            ('budget_versions', 'idx_bv_project_version', 'CREATE INDEX idx_bv_project_version ON budget_versions (project_id, version_number DESC)'),
            ('payments', 'idx_payments_project_date', 'CREATE INDEX idx_payments_project_date ON payments (project_id, payment_date DESC, id DESC)'),
            ('notifications', 'idx_notifications_user_unread', 'CREATE INDEX idx_notifications_user_unread ON notifications (user_id, is_read, created_at DESC)'),
            ('projects', 'idx_projects_status', 'CREATE INDEX idx_projects_status ON projects (status)'),
            ('projects', 'idx_projects_color', 'CREATE INDEX idx_projects_color ON projects (color)'),
            ('projects', 'idx_projects_code_name', 'CREATE INDEX idx_projects_code_name ON projects (code_name)'),
            ('users', 'idx_users_email', 'CREATE INDEX idx_users_email ON users (email)'),
            ('users', 'idx_users_role', 'CREATE INDEX idx_users_role ON users (role)'),
            ('users', 'idx_users_is_approved', 'CREATE INDEX idx_users_is_approved ON users (is_approved)'),
            ('schedule_tasks', 'idx_tasks_project_date', 'CREATE INDEX idx_tasks_project_date ON schedule_tasks (project_id, task_date)'),
            ('project_milestones', 'idx_milestones_project_target', 'CREATE INDEX idx_milestones_project_target ON project_milestones (project_id, target_date)'),
            ('project_map_route_locations', 'idx_route_locations_seq', 'CREATE INDEX idx_route_locations_seq ON project_map_route_locations (route_id, sequence)'),
            ('user_moderation_logs', 'idx_mod_logs_target', 'CREATE INDEX idx_mod_logs_target ON user_moderation_logs (target_user_id)'),
            ('user_moderation_logs', 'idx_mod_logs_created', 'CREATE INDEX idx_mod_logs_created ON user_moderation_logs (created_at)'),
            ('project_equipment_items', 'idx_eq_items_dept_created', 'CREATE INDEX idx_eq_items_dept_created ON project_equipment_items (department_id, created_at)'),
            # Phase 1 Finance composite indexes
            ('finance_transactions', 'idx_ft_entity_scope_date', 'CREATE INDEX idx_ft_entity_scope_date ON finance_transactions (entity_id, scope, doc_type, tx_date DESC)'),
            ('finance_transactions', 'idx_ft_project_status', 'CREATE INDEX idx_ft_project_status ON finance_transactions (primary_project_id, status, tx_date DESC)'),
            ('finance_transactions', 'idx_ft_person_date', 'CREATE INDEX idx_ft_person_date ON finance_transactions (primary_user_id, tx_date DESC)'),
            ('finance_transactions', 'idx_ft_due_status', 'CREATE INDEX idx_ft_due_status ON finance_transactions (due_date, status)'),
            ('finance_transaction_lines', 'idx_ftl_tx_project_budget', 'CREATE INDEX idx_ftl_tx_project_budget ON finance_transaction_lines (transaction_id, project_id, budget_item_id)'),
            ('finance_ledger_entries', 'idx_fle_account_date', 'CREATE INDEX idx_fle_account_date ON finance_ledger_entries (account_id, entry_date DESC)'),
            ('finance_ledger_entries', 'idx_fle_project_date', 'CREATE INDEX idx_fle_project_date ON finance_ledger_entries (project_id, entry_date DESC)'),
            ('finance_ledger_entries', 'idx_fle_person_date', 'CREATE INDEX idx_fle_person_date ON finance_ledger_entries (person_user_id, entry_date DESC)'),
        ]

        created_count = 0
        for tbl, idx_name, ddl in indexes_to_ensure:
            if (tbl, idx_name) not in existing:
                try:
                    cursor.execute(ddl)
                    conn.commit()
                    created_count += 1
                except Exception as err:
                    print(f"[INDEX MIGRATION ERROR] {idx_name}: {err}")
        if created_count > 0:
            print(f"DEBUG: Database indexing migration created {created_count} missing performance indexes.")
    except Exception as e:
        print("[INDEX MIGRATION EXCEPTION]", e)
    finally:
        cursor.close()
        conn.close()
