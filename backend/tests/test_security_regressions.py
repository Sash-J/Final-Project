"""Regression tests for the QA security findings C1 and H1-H5.

Database access is patched. A test states who the caller is *according to the
database* (``self.accounts``, which replaces ``auth.get_account_state``) and
which projects they are assigned to, then checks what the API allows. The
session cookie is set to match at login; tests that change ``self.accounts``
afterwards model a change made in the database (demotion, deletion, logout).
"""

import base64
import os
import random
import re
import sys
import time
import unittest
from contextlib import contextmanager
from unittest.mock import MagicMock, call, patch

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)
os.environ.setdefault("SECRET_KEY", "test-only")

from core import rate_limit  # noqa: E402
from services import auth_operations as auth  # noqa: E402
from services.query_auditor import AuditedConnection  # noqa: E402
from services.sanitizer import sanitize_string  # noqa: E402

ROLES = [
    {"id": 1, "name": "Admin"}, {"id": 2, "name": "Director"}, {"id": 3, "name": "Manager"},
    {"id": 4, "name": "Accountant"}, {"id": 5, "name": "Coordinator"}, {"id": 6, "name": "Viewer"},
    {"id": 7, "name": "Department Head"}, {"id": 8, "name": "Crew"},
    {"id": 9, "name": "Client (Full Access)"}, {"id": 10, "name": "Client (Half Access)"},
]
# Default role permissions (services/db_operations.py run_rbac_migration), trimmed to what the routes check.
DIRECTOR = ["user.view", "user.approve", "user.reject", "user.edit", "user.verification", "project.view"]
CLIENT = ["project.view", "budget.view", "schedule.view", "milestone.view", "production.view", "map.view"]
CREW = ["project.view", "production.view", "equipment.view", "schedule.view", "milestone.view", "budget.view", "map.view"]
DEPT_HEAD = CREW + ["production.edit", "equipment.edit", "map.route.edit"]


def account(roles, permissions=(), approved=True, version=0):
    return {"is_approved": approved, "session_version": version,
            "roles": list(roles), "permissions": list(permissions)}


class ApiTestCase(unittest.TestCase):
    """Flask test client plus a fake account table in place of the DB lookup."""

    @classmethod
    def setUpClass(cls):
        from app import app

        cls.client = app.test_client()

    def setUp(self):
        rate_limit.reset()
        self.accounts = {}
        self.patch("services.auth_operations.get_account_state", create=True,
                   side_effect=lambda user_id, **_: self.accounts.get(int(user_id)))
        with self.client.session_transaction() as s:
            s.clear()

    def patch(self, target, **kwargs):
        patcher = patch(target, **kwargs)
        mock = patcher.start()
        self.addCleanup(patcher.stop)
        return mock

    def login(self, user_id, roles, permissions=(), version=0):
        """Sign in as user_id. Cookie and database agree at this point."""
        self.accounts[user_id] = account(roles, permissions, version=version)
        with self.client.session_transaction() as s:
            s.clear()
            s.update({"user_id": user_id, "username": f"user{user_id}", "user_role": roles[0],
                      "user_roles": list(roles), "user_permissions": list(permissions), "sv": version})


# --------------------------------------------------------------------------- C1
class TestC1AccountChangesRespectRank(ApiTestCase):
    """C1: a Director could make themselves Admin, grant themselves permissions,
    approve accounts straight to Admin and delete Admin accounts."""

    CALLER, ADMIN, VIEWER, PENDING = 5, 2, 7, 8

    def setUp(self):
        super().setUp()
        self.accounts[self.ADMIN] = account(["Admin"])
        self.accounts[self.VIEWER] = account(["Viewer"], ["project.view"])
        self.accounts[self.PENDING] = account(["Viewer"], approved=False)
        self.patch("services.auth_operations.get_all_roles", return_value=ROLES)
        self.writes = {name: self.patch(f"services.auth_operations.{name}") for name in (
            "update_user_role", "approve_user", "delete_user", "update_user_permissions", "reset_user_permissions")}

    def assert_no_writes(self):
        for name, mock in self.writes.items():
            self.assertFalse(mock.called, f"{name} was called: {mock.call_args}")

    def test_director_cannot_grant_the_admin_role_by_name_or_id(self):
        self.login(self.CALLER, ["Director"], DIRECTOR)
        for role in ("Admin", "admin", "ADMIN", 1, "1"):
            with self.subTest(role=role):
                r = self.client.post("/api/admin/update-user-role", json={"user_id": self.VIEWER, "role": role})
                self.assertEqual(r.status_code, 403, r.get_json())
                r = self.client.post("/api/admin/approve-user", json={"user_id": self.PENDING, "role": role})
                self.assertEqual(r.status_code, 403, r.get_json())
        self.assert_no_writes()

    def test_director_can_still_assign_ordinary_roles(self):
        self.login(self.CALLER, ["Director"], DIRECTOR)
        r = self.client.post("/api/admin/update-user-role", json={"user_id": self.VIEWER, "role": "Manager"})
        self.assertEqual(r.status_code, 200, r.get_json())
        self.writes["update_user_role"].assert_called_once_with(self.VIEWER, "Manager")
        r = self.client.post("/api/admin/approve-user", json={"user_id": self.PENDING, "role": "Viewer"})
        self.assertEqual(r.status_code, 200, r.get_json())
        self.writes["approve_user"].assert_called_once_with(self.PENDING)

    def test_unusable_role_values_get_a_400_not_a_server_error(self):
        # Superscript digits pass str.isdigit() but int() rejects them; the rank check must not crash.
        self.login(self.CALLER, ["Director"], DIRECTOR)
        self.writes["update_user_role"].side_effect = ValueError("Role not found in database.")  # as the real one
        for role in ("¹", "²", True, 1.5, ["Admin"]):
            with self.subTest(role=role):
                r = self.client.post("/api/admin/update-user-role", json={"user_id": self.VIEWER, "role": role})
                self.assertEqual(r.status_code, 400, r.get_data(as_text=True)[:200])
                r = self.client.post("/api/admin/approve-user", json={"user_id": self.PENDING, "role": role})
                self.assertEqual(r.status_code, 400, r.get_data(as_text=True)[:200])
        self.writes["approve_user"].assert_not_called()

    def test_only_an_admin_changes_an_admin_account(self):
        self.login(self.CALLER, ["Director"], DIRECTOR + ["user.delete", "user.permissions"])
        attempts = [
            ("post", "/api/admin/update-user-role", {"user_id": self.ADMIN, "role": "Viewer"}, 403),
            ("put", f"/api/admin/users/{self.ADMIN}/permissions", {"revokes": ["project.view"]}, 403),
            ("post", f"/api/admin/users/{self.ADMIN}/permissions/reset", None, 403),
            ("post", "/api/admin/delete-user", {"user_id": self.ADMIN}, 403),
            ("post", "/api/admin/reject-user", {"user_id": self.ADMIN}, 400),  # not a pending registration
        ]
        for method, url, body, status in attempts:
            with self.subTest(url=url):
                r = getattr(self.client, method)(url, json=body)
                self.assertEqual(r.status_code, status, r.get_json())
        self.assert_no_writes()

        self.login(3, ["Admin"])
        r = self.client.post("/api/admin/update-user-role", json={"user_id": self.ADMIN, "role": "Viewer"})
        self.assertEqual(r.status_code, 200, r.get_json())
        r = self.client.post("/api/admin/update-user-role", json={"user_id": self.VIEWER, "role": "Admin"})
        self.assertEqual(r.status_code, 200, r.get_json())
        r = self.client.post("/api/admin/delete-user", json={"user_id": self.ADMIN})
        self.assertEqual(r.status_code, 200, r.get_json())

    def test_nobody_changes_their_own_role_or_permissions(self):
        for roles, perms in ((["Director"], DIRECTOR), (["Admin"], [])):
            self.login(self.CALLER, roles, perms)
            for method, url, body in (
                ("post", "/api/admin/update-user-role", {"user_id": self.CALLER, "role": "Manager"}),
                ("put", f"/api/admin/users/{self.CALLER}/permissions", {"grants": ["project.view"]}),
                ("post", f"/api/admin/users/{self.CALLER}/permissions/reset", None),
            ):
                with self.subTest(caller=roles[0], url=url):
                    r = getattr(self.client, method)(url, json=body)
                    self.assertEqual(r.status_code, 403, r.get_json())
        self.assert_no_writes()

    def test_non_admin_cannot_grant_permissions_they_lack(self):
        self.login(self.CALLER, ["Director"], DIRECTOR)
        url = f"/api/admin/users/{self.VIEWER}/permissions"
        r = self.client.put(url, json={"grants": ["user.delete", "user.permissions"]})
        self.assertEqual(r.status_code, 403, r.get_json())
        self.writes["update_user_permissions"].assert_not_called()
        # Granting a permission they hold, and revoking anything, is allowed.
        r = self.client.put(url, json={"grants": ["user.view"], "revokes": ["finance.view"]})
        self.assertEqual(r.status_code, 200, r.get_json())
        self.writes["update_user_permissions"].assert_called_once_with(
            self.VIEWER, grants=["user.view"], revokes=["finance.view"])

    def test_reject_only_removes_pending_registrations(self):
        self.login(self.CALLER, ["Director"], DIRECTOR)
        r = self.client.post("/api/admin/reject-user", json={"user_id": self.VIEWER})
        self.assertEqual(r.status_code, 400, r.get_json())
        r = self.client.post("/api/admin/reject-user", json={"user_id": 99})
        self.assertEqual(r.status_code, 404, r.get_json())
        self.writes["delete_user"].assert_not_called()
        r = self.client.post("/api/admin/reject-user", json={"user_id": self.PENDING})
        self.assertEqual(r.status_code, 200, r.get_json())
        self.writes["delete_user"].assert_called_once_with(self.PENDING)


# --------------------------------------------------------------------------- H1
class TestH1ProjectAssignment(ApiTestCase):
    """H1: clients and crew could read and write projects they are not assigned to."""

    OWN, OTHER = 1, 2
    READS = {  # route -> (DB function behind it, patched result)
        "/api/projects/{p}/image": ("services.db_operations.get_project_image_raw", None),
        "/api/projects/{p}/equipment_full": ("services.db_operations.get_project_equipment_full", []),
        "/api/projects/{p}/milestones": ("routes.milestone_management.get_project_milestones", []),
        "/api/projects/{p}/clients": ("services.auth_operations.get_project_clients", []),
        "/api/projects/{p}/crew": ("services.auth_operations.get_project_crew_profiles", []),
        "/api/projects/{p}/department-crew": ("services.db_operations.get_project_department_crew", []),
        "/api/projects/{p}/category-crew": ("services.db_operations.get_project_category_crew", []),
        "/api/projects/{p}/budget-item-crew": ("services.db_operations.get_project_budget_item_crew", []),
    }
    ASSIGNED = [  # (label, user id, roles, permissions); each is assigned to project OWN only
        ("client", 41, ["Client (Full Access)"], CLIENT),
        ("crew", 40, ["Crew"], CREW),
        ("department head", 39, ["Department Head"], DEPT_HEAD),
    ]

    def setUp(self):
        super().setUp()
        for target, value in self.READS.values():
            self.patch(target, return_value=value)
        self.client_projects = self.patch("services.auth_operations.get_client_project_ids", return_value=[self.OWN])
        self.crew_projects = self.patch("services.auth_operations.get_crew_project_ids", return_value=[self.OWN])

    def test_assigned_roles_read_only_their_own_projects(self):
        for label, uid, roles, perms in self.ASSIGNED:
            self.login(uid, roles, perms)
            for route in self.READS:
                with self.subTest(role=label, route=route):
                    self.assertEqual(self.client.get(route.format(p=self.OTHER)).status_code, 403)
                    self.assertNotEqual(self.client.get(route.format(p=self.OWN)).status_code, 403)

    def test_department_head_cannot_edit_other_projects(self):
        self.login(39, ["Department Head"], DEPT_HEAD)
        writes = [
            ("put", "/api/projects/{p}/equipment", {"equipmentData": {"cams": 1}},
             "services.db_operations.update_project_equipment"),
            ("post", "/api/projects/{p}/departments", {"name": "Grip"},
             "services.db_operations.create_equipment_department"),
        ]
        for method, route, body, target in writes:
            write = self.patch(target, return_value={"id": 1})
            with self.subTest(route=route):
                r = getattr(self.client, method)(route.format(p=self.OTHER), json=body)
                self.assertEqual(r.status_code, 403, r.get_json())
                write.assert_not_called()
                r = getattr(self.client, method)(route.format(p=self.OWN), json=body)
                self.assertLess(r.status_code, 300, r.get_json())

    def test_equipment_addressed_by_its_own_id_follows_its_project(self):
        # /api/departments/<id> and /api/equipment/<id> carry no project id in the URL.
        depts = {100: self.OWN, 200: self.OTHER}
        items = {110: self.OWN, 210: self.OTHER}
        dept_project = self.patch("services.db_operations.get_equipment_department_project_id", create=True,
                                  side_effect=depts.get)
        self.patch("services.db_operations.get_equipment_item_project_id", create=True, side_effect=items.get)
        writes = [  # (method, url, body, write function, own id, other project's id)
            ("put", "/api/departments/{}", {"name": "Grip"}, "update_equipment_department", 100, 200),
            ("delete", "/api/departments/{}", None, "delete_equipment_department", 100, 200),
            ("post", "/api/departments/{}/items", {"name": "Dolly"}, "create_equipment_item", 100, 200),
            ("put", "/api/equipment/{}", {"name": "Dolly", "qty": 2}, "update_equipment_item", 110, 210),
            ("delete", "/api/equipment/{}", None, "delete_equipment_item", 110, 210),
        ]
        self.login(39, ["Department Head"], DEPT_HEAD)
        for method, url, body, target, own, other in writes:
            write = self.patch(f"services.db_operations.{target}", return_value={"id": 1})
            send = getattr(self.client, method)
            with self.subTest(route=f"{method.upper()} {url}"):
                r = send(url.format(other), json=body)
                self.assertEqual(r.status_code, 403, r.get_json())
                self.assertEqual(send(url.format(999), json=body).status_code, 404)  # no such department/item
                write.assert_not_called()
                r = send(url.format(own), json=body)
                self.assertLess(r.status_code, 300, r.get_json())
        dept_project.reset_mock()
        self.login(35, ["Manager"], ["equipment.edit"])  # staff: not limited, no extra lookup
        self.assertEqual(self.client.put("/api/departments/200", json={"name": "Grip"}).status_code, 200)
        dept_project.assert_not_called()

    def test_map_route_ids_must_belong_to_an_assigned_project(self):
        routes = {"r-own": self.OWN, "r-other": self.OTHER}
        self.patch("services.db_operations.get_map_route_project_id", create=True, side_effect=routes.get)
        update = self.patch("services.db_operations.update_project_route")
        delete = self.patch("services.db_operations.delete_project_route")
        self.login(39, ["Department Head"], DEPT_HEAD + ["map.route.delete"])
        r = self.client.put(f"/api/projects/{self.OWN}/routes/r-other", json={"title": "x"})
        self.assertEqual(r.status_code, 403, r.get_json())
        self.assertEqual(self.client.delete(f"/api/projects/{self.OWN}/routes/r-other").status_code, 403)
        update.assert_not_called()
        delete.assert_not_called()
        for route_id in ("r-own", "r-new"):  # PUT is an upsert: a new id creates a route on this project
            with self.subTest(route=route_id):
                r = self.client.put(f"/api/projects/{self.OWN}/routes/{route_id}", json={"title": "x"})
                self.assertEqual(r.status_code, 200, r.get_json())
        self.assertEqual(self.client.delete(f"/api/projects/{self.OWN}/routes/r-own").status_code, 200)

    def test_staff_roles_are_not_limited_to_assignments(self):
        perms = ["project.view", "production.view", "budget.view", "milestone.view"]
        for uid, roles in ((35, ["Manager"]), (36, ["Accountant"])):
            self.login(uid, roles, perms)
            for route in self.READS:
                with self.subTest(role=roles[0], route=route):
                    self.assertNotEqual(self.client.get(route.format(p=self.OTHER)).status_code, 403)
        self.client_projects.assert_not_called()
        self.crew_projects.assert_not_called()

    def test_schedule_month_hides_other_projects_tasks(self):
        tasks = [{"id": 1, "project_id": self.OWN}, {"id": 2, "project_id": self.OTHER},
                 {"id": 3, "project_id": None}]  # no project: studio-wide, stays visible
        self.patch("routes.schedule_management.get_schedule_tasks", return_value=tasks)
        url = "/api/schedule/tasks?year=2026&month=12"
        for label, uid, roles, perms in self.ASSIGNED:
            self.login(uid, roles, perms)
            self.assertEqual([t["id"] for t in self.client.get(url).get_json()], [1, 3], label)
        self.login(35, ["Manager"], ["schedule.view"])
        self.assertEqual([t["id"] for t in self.client.get(url).get_json()], [1, 2, 3])

    def test_task_notes_follow_the_tasks_project(self):
        tasks = {10: {"id": 10, "project_id": self.OWN, "title": "Own"},
                 20: {"id": 20, "project_id": self.OTHER, "title": "Other"},
                 30: {"id": 30, "project_id": None, "title": "Studio"}}
        self.patch("routes.schedule_management.get_schedule_task", create=True, side_effect=tasks.get)
        self.patch("routes.schedule_management.get_task_notes", return_value=[])
        insert = self.patch("routes.schedule_management.insert_task_note", return_value=5)
        notify = self.patch("routes.schedule_management.notify_project_stakeholders")
        self.patch("services.db_operations.get_project_name", return_value="Project")
        self.login(41, ["Client (Full Access)"], CLIENT)
        note = {"note_text": "hello"}

        self.assertEqual(self.client.get("/api/schedule/tasks/20/notes").status_code, 403)
        self.assertEqual(self.client.post("/api/schedule/tasks/20/notes", json=note).status_code, 403)
        insert.assert_not_called()
        notify.assert_not_called()
        for task_id in (10, 30):
            with self.subTest(task=task_id):
                self.assertEqual(self.client.get(f"/api/schedule/tasks/{task_id}/notes").status_code, 200)
                self.assertEqual(self.client.post(f"/api/schedule/tasks/{task_id}/notes", json=note).status_code, 201)
        self.assertEqual(self.client.get("/api/schedule/tasks/99/notes").status_code, 404)

    def test_every_projects_budget_values_are_staff_only(self):
        self.patch("services.db_operations.get_budget_values", return_value=[{"project_id": self.OTHER}])
        for label, uid, roles, perms in self.ASSIGNED:
            self.login(uid, roles, perms)
            self.assertEqual(self.client.get("/api/budget-values").status_code, 403, label)
        self.login(36, ["Accountant"], ["budget.view"])
        self.assertEqual(self.client.get("/api/budget-values").status_code, 200)
        self.login(37, ["Coordinator"], ["schedule.view"])  # no budget permission
        self.assertEqual(self.client.get("/api/budget-values").status_code, 403)


# --------------------------------------------------------------------------- H2
class TestH2SessionsFollowTheDatabase(ApiTestCase):
    """H2: roles and permissions came from the cookie, so demotions, deletions
    and logouts did not reach existing sessions."""

    def setUp(self):
        super().setUp()
        self.patch("services.db_operations.get_projects", return_value=[])

    def test_demotion_applies_on_the_next_request(self):
        self.login(35, ["Manager"], ["project.view"])
        self.assertEqual(self.client.get("/api/projects").status_code, 200)
        self.accounts[35] = account(["Viewer"], [])
        self.assertEqual(self.client.get("/api/projects").status_code, 403)

    def test_deleted_or_unapproved_account_is_signed_out(self):
        for change in ("deleted", "unapproved"):
            with self.subTest(change=change):
                self.login(35, ["Manager"], ["project.view"])
                if change == "deleted":
                    del self.accounts[35]
                else:
                    self.accounts[35]["is_approved"] = False
                self.assertEqual(self.client.get("/api/projects").status_code, 401)
                with self.client.session_transaction() as s:
                    self.assertNotIn("user_id", s)

    def test_logout_revokes_every_copy_of_the_cookie(self):
        self.login(35, ["Manager"], ["project.view"])
        with self.client.session_transaction() as s:
            copied = dict(s)

        def bump(user_id):
            self.accounts[user_id]["session_version"] += 1

        bump_mock = self.patch("services.auth_operations.bump_session_version", create=True, side_effect=bump)
        self.assertEqual(self.client.post("/api/logout").status_code, 200)
        bump_mock.assert_called_once_with(35)
        with self.client.session_transaction() as s:
            s.update(copied)  # replay the copied cookie
        self.assertEqual(self.client.get("/api/projects").status_code, 401)

    def test_login_binds_the_session_to_the_current_version(self):
        user = {"id": 35, "username": "mgr", "password_hash": "x", "is_approved": 1,
                "role": "manager", "session_version": 4}
        self.patch("services.auth_operations.get_user_by_username", return_value=user)
        self.patch("routes.auth_management._check_password", return_value=True)
        self.patch("services.auth_operations.get_user_roles_and_permissions",
                   return_value=(["Manager"], ["project.view"]))
        self.patch("services.auth_operations.get_user_profile", return_value=None)
        self.accounts[35] = account(["Manager"], ["project.view"], version=4)
        r = self.client.post("/api/login", json={"username": "mgr", "password": "Secret1!"})
        self.assertEqual(r.status_code, 200, r.get_json())
        with self.client.session_transaction() as s:
            self.assertEqual(s.get("sv"), 4)
        self.assertEqual(self.client.get("/api/projects").status_code, 200)

    def test_me_reports_a_revoked_session_as_logged_out(self):
        self.patch("services.auth_operations.get_user_profile", return_value=None)
        self.patch("services.auth_operations.get_user_roles_and_permissions", return_value=(["Manager"], []))
        self.login(35, ["Manager"], ["project.view"])
        del self.accounts[35]
        self.assertEqual(self.client.get("/api/me").get_json(), {"logged_in": False})


class TestAccountStateCache(unittest.TestCase):
    """H2 support: the short per-process cache must not hide changes made through this process."""

    def setUp(self):
        auth.invalidate_account_state()
        self.addCleanup(auth.invalidate_account_state)
        patcher = patch.object(auth, "_load_account_state", return_value=account(["Viewer"]))
        self.load = patcher.start()
        self.addCleanup(patcher.stop)

    def test_repeat_lookups_are_served_from_cache(self):
        auth.get_account_state(7)
        auth.get_account_state(7)
        self.assertEqual(self.load.call_count, 1)
        auth.get_account_state(7, use_cache=False)
        self.assertEqual(self.load.call_count, 2)

    def test_entries_expire(self):
        with patch.object(auth, "ACCOUNT_STATE_TTL", 0):
            auth.get_account_state(7)
            auth.get_account_state(7)
        self.assertEqual(self.load.call_count, 2)

    def test_roleless_results_are_not_cached(self):
        # An empty role list may come from a failed role query; don't pin it.
        self.load.return_value = account([])
        auth.get_account_state(7)
        auth.get_account_state(7)
        self.assertEqual(self.load.call_count, 2)

    def test_account_writes_invalidate_that_user(self):
        @contextmanager
        def fake_db_cursor(*_args, **_kwargs):
            cursor = MagicMock()
            cursor.fetchone.return_value = {"id": 3, "name": "Manager", "role": None}
            cursor.fetchall.return_value = [{"id": 1, "name": "user.view"}]
            yield cursor

        writes = {
            "update_user_role": lambda: auth.update_user_role(7, "Manager"),
            "approve_user": lambda: auth.approve_user(7),
            "delete_user": lambda: auth.delete_user(7),
            "update_user_permissions": lambda: auth.update_user_permissions(7, grants=["user.view"]),
            "reset_user_permissions": lambda: auth.reset_user_permissions(7),
            "bump_session_version": lambda: auth.bump_session_version(7),
        }
        with patch.object(auth, "db_cursor", fake_db_cursor):
            for name, write in writes.items():
                with self.subTest(write=name):
                    auth.get_account_state(7)
                    before = self.load.call_count
                    write()
                    auth.get_account_state(7)
                    self.assertEqual(self.load.call_count, before + 1)


# --------------------------------------------------------------------------- H3
class TestH3NoUsernamePromotion(ApiTestCase):
    """H3: logging in as 'admin' or 'manager' with no legacy role promoted the account."""

    def test_admin_or_manager_username_gets_no_extra_role(self):
        promote = self.patch("services.auth_operations.update_user_role")
        self.patch("routes.auth_management._check_password", return_value=True)
        self.patch("services.auth_operations.get_user_roles_and_permissions",
                   return_value=(["Viewer"], ["project.view"]))
        self.patch("services.auth_operations.get_user_profile", return_value=None)
        for name in ("admin", "manager", "Manager"):
            with self.subTest(username=name):
                self.patch("services.auth_operations.get_user_by_username", return_value={
                    "id": 50, "username": name, "role": None, "is_approved": 1, "password_hash": "x"})
                r = self.client.post("/api/login", json={"username": name, "password": "Secret1!"})
                self.assertEqual(r.status_code, 200, r.get_json())
                self.assertEqual(r.get_json()["user"]["roles"], ["Viewer"])
        promote.assert_not_called()


# --------------------------------------------------------------------------- H4
class TestH4ConnectionsReturnWithoutOpenTransaction(unittest.TestCase):
    """H4: pooled connections went back with their read transaction open, so
    the next request saw an old REPEATABLE READ snapshot."""

    def test_close_discards_results_and_rolls_back_before_release(self):
        parent = MagicMock()
        AuditedConnection(parent.raw).close()
        self.assertEqual(parent.mock_calls, [call.raw.consume_results(), call.raw.rollback(), call.raw.close()])

    def test_close_still_releases_when_rollback_fails(self):
        raw = MagicMock()
        raw.rollback.side_effect = RuntimeError("connection lost")
        AuditedConnection(raw).close()
        raw.close.assert_called_once()


# --------------------------------------------------------------------------- H5
# The sanitiser as it was before the fix: the reference for what output must stay the same.
_REF_PROTOCOLS = re.compile(
    r'(?i)\b(?:javascript|vbscript|data:(?!image\/(?:png|jpe?g|webp|gif|svg\+xml);base64,)):?')
_REF_SCRIPT = re.compile(r'(?i)<\s*script[^>]*>[\s\S]*?<\s*/\s*script\s*>')
_REF_DANGEROUS = re.compile(
    r'(?i)<\s*(?:iframe|object|embed|applet|meta|link|style)[^>]*>[\s\S]*?'
    r'<\s*/\s*(?:iframe|object|embed|applet|meta|link|style)\s*>')
_REF_EVENTS = re.compile(r'(?i)\bon\w+\s*=\s*(?:\'[^\']*\'|"[^"]*"|[^\s>]+)')
_REF_TAGS = re.compile(r'<[^>]*>')
_REF_SAFE_IMAGE = re.compile(r'^data:image\/(?:png|jpe?g|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=\s]+$')


def reference_sanitize(val):
    if _REF_SAFE_IMAGE.match(val.strip()):
        return val.strip()
    clean = val.replace('\x00', '')
    for pattern in (_REF_PROTOCOLS, _REF_SCRIPT, _REF_DANGEROUS, _REF_EVENTS, _REF_TAGS):
        clean = pattern.sub('', clean)
    return clean.strip()


class TestH5SanitizerCostsLinearTime(unittest.TestCase):
    """H5: the tag-stripping regexes took quadratic time, before authentication."""

    ADVERSARIAL = {  # name -> (input, expected output)
        "'<' with no '>'": ("<" * 98304, "<" * 98304),
        "unclosed <script> tags": ("<script>" * 12288, ""),
        "<script openers with no '>'": ("<script" * 14000, "<script" * 14000),
        "openers before one closer": ("<script" * 14000 + "</script>", ""),
        "unclosed <iframe> tags": ("<iframe>" * 12288, ""),
        "many small script elements": ("<script>x</script>" * 5000, ""),
    }

    def test_adversarial_input_is_cheap(self):
        for name, (payload, expected) in self.ADVERSARIAL.items():
            with self.subTest(name):
                started = time.perf_counter()
                out = sanitize_string(payload)
                self.assertLess(time.perf_counter() - started, 0.25)
                self.assertEqual(out, expected)

    def test_output_matches_the_previous_regexes(self):
        rng = random.Random(20261224)
        pieces = ["<", ">", "/", " ", "\n", "script", "SCRIPT", "iframe", "style", "meta", "b", "x", "on",
                  "click", "=", "'", '"', "javascript", "data:", "<script>", "</script>", "< / script >",
                  "<iframe src=x>", "</iframe>", "</style>", "<b>", "</b>", "<link", "\x00"]
        for _ in range(6000):
            s = "".join(rng.choice(pieces) for _ in range(rng.randint(0, 24)))
            self.assertEqual(sanitize_string(s), reference_sanitize(s), repr(s))


class TestH5RequestLimits(ApiTestCase):
    """H5: no request size limit, and JSON nested past the recursion limit skipped the sanitiser."""

    def test_bodies_over_the_limit_are_refused(self):
        body = b'{"note": "' + b"a" * (11 * 1024 * 1024) + b'"}'
        r = self.client.post("/api/logout", data=body, content_type="application/json")
        self.assertEqual(r.status_code, 413)
        self.assertIn("error", r.get_json())

    def test_the_largest_legitimate_upload_still_fits(self):
        png = b"\x89PNG\r\n\x1a\n" + b"0" * 3_100_000  # a ~4.1 MB data URL; the media limit is 4 MiB
        self.login(1, ["Admin"])
        self.patch("services.showcase_operations.insert_media", return_value=3)
        r = self.client.post("/api/showcase/media",
                             json={"image": "data:image/png;base64," + base64.b64encode(png).decode()})
        self.assertEqual(r.status_code, 201, r.get_data(as_text=True)[:200])

    def test_deeply_nested_json_is_refused(self):
        body = '{"note": "<script>x</script>", "deep": ' + "[" * 2000 + "]" * 2000 + "}"
        r = self.client.post("/api/logout", data=body, content_type="application/json")
        self.assertEqual(r.status_code, 400)


if __name__ == "__main__":
    unittest.main()
