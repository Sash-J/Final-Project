"""Tests for served image URLs, image endpoints and project create/update fixes."""

import base64
import os
import sys
import unittest
from unittest.mock import patch

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)
os.environ.setdefault("SECRET_KEY", "test-only")

from services import avatar  # noqa: E402

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64
PNG_DATA_URL = "data:image/png;base64," + base64.b64encode(PNG).decode()


class TestImageHelpers(unittest.TestCase):
    def test_data_url_becomes_short_versioned_url(self):
        url = avatar.avatar_url(7, PNG_DATA_URL)
        self.assertTrue(url.startswith("/api/users/7/avatar?v="))
        self.assertLess(len(url), 60)

    def test_version_changes_with_content(self):
        other = "data:image/png;base64," + base64.b64encode(PNG + b"x").decode()
        self.assertNotEqual(avatar.avatar_url(7, PNG_DATA_URL), avatar.avatar_url(7, other))

    def test_empty_and_external_values_pass_through(self):
        self.assertEqual(avatar.avatar_url(7, None), "")
        self.assertEqual(avatar.avatar_url(7, ""), "")
        self.assertEqual(avatar.avatar_url(7, "https://cdn.example/a.png"), "https://cdn.example/a.png")

    def test_legacy_prefixless_project_image(self):
        legacy = PNG_DATA_URL[len("data:"):]
        self.assertTrue(avatar.project_image_url(3, legacy).startswith("/api/projects/3/image?v="))
        self.assertEqual(avatar.decode_avatar(legacy), ("image/png", PNG))

    def test_production_urls_are_absolute(self):
        from flask import Flask

        with patch.dict(os.environ, {"FLASK_ENV": "production"}):
            with Flask(__name__).test_request_context("/", base_url="http://api.example.lk"):
                self.assertTrue(avatar.avatar_url(1, PNG_DATA_URL).startswith("https://api.example.lk/api/users/1/avatar?v="))

    def test_svg_is_never_decoded(self):
        svg = "data:image/svg+xml;base64," + base64.b64encode(b"<svg onload=alert(1)>").decode()
        self.assertIsNone(avatar.decode_avatar(svg))

    def test_served_url_detection(self):
        self.assertTrue(avatar.is_served_image_url("/api/users/1/avatar?v=abc"))
        self.assertTrue(avatar.is_served_image_url("https://api.x/api/projects/2/image?v=abc"))
        self.assertFalse(avatar.is_served_image_url(PNG_DATA_URL))
        self.assertFalse(avatar.is_served_image_url(None))

    def test_apply_avatar_urls_rows(self):
        rows = [{"id": 1, "profile_image": PNG_DATA_URL}, {"id": 2, "profile_image": None}]
        avatar.apply_avatar_urls(rows)
        self.assertTrue(rows[0]["profile_image"].startswith("/api/users/1/avatar"))
        self.assertEqual(rows[1]["profile_image"], "")


class _AppTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from app import app

        cls.app = app
        cls.client = app.test_client()

    def login_admin(self):
        # Authorisation reads the account from the database, not the cookie; make it match.
        account = {"is_approved": True, "session_version": 0, "roles": ["admin"], "permissions": []}
        patcher = patch("services.auth_operations.get_account_state", return_value=account)
        patcher.start()
        self.addCleanup(patcher.stop)
        with self.client.session_transaction() as s:
            s.update({"user_id": 1, "username": "t", "user_role": "admin",
                      "user_roles": ["admin"], "user_permissions": []})


class TestImageEndpoints(_AppTestCase):
    def test_avatar_endpoint_serves_bytes_and_304(self):
        self.login_admin()
        with patch("services.auth_operations.get_user_avatar_raw", return_value=PNG_DATA_URL):
            r = self.client.get("/api/users/1/avatar")
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.mimetype, "image/png")
            self.assertEqual(r.get_data(), PNG)
            self.assertIn("immutable", r.headers["Cache-Control"])
            self.assertEqual(r.headers["X-Content-Type-Options"], "nosniff")
            r2 = self.client.get("/api/users/1/avatar", headers={"If-None-Match": r.headers["ETag"]})
            self.assertEqual(r2.status_code, 304)

    def test_avatar_requires_login(self):
        with self.client.session_transaction() as s:
            s.clear()
        self.assertEqual(self.client.get("/api/users/1/avatar").status_code, 401)

    def test_project_image_endpoint_and_missing_image(self):
        self.login_admin()
        with patch("services.db_operations.get_project_image_raw", return_value=PNG_DATA_URL):
            self.assertEqual(self.client.get("/api/projects/5/image").get_data(), PNG)
        with patch("services.db_operations.get_project_image_raw", return_value=None):
            self.assertEqual(self.client.get("/api/projects/5/image").status_code, 404)


class TestProjectCreateUpdate(_AppTestCase):
    def test_create_project_uses_new_id_for_assignments(self):
        self.login_admin()
        with patch("services.db_operations.check_color_exists", return_value=None), \
             patch("services.db_operations.insert_project", return_value=42) as ins, \
             patch("services.auth_operations.assign_client_to_project") as assign_client, \
             patch("services.auth_operations.assign_crew_to_project") as assign_crew, \
             patch("routes.project_management.notify_all_admins"):
            r = self.client.post("/api/projects", json={
                "project_name": "Test Film", "color": "#123456", "location": "Colombo",
                "client_ids": [5], "crew_ids": [6],
            })
        self.assertEqual(r.status_code, 201, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["id"], 42)
        ins.assert_called_once()
        assign_client.assert_called_once_with(5, 42)
        assign_crew.assert_called_once_with(6, 42)

    def test_insert_project_signature_accepts_route_call(self):
        import inspect
        from services import db_operations

        inspect.signature(db_operations.insert_project).bind(
            "n", code_name=None, start_date=None, end_date=None, color="#fff",
            project_image=None, route_locations=[])

    def test_update_keeps_stored_image_when_served_url_is_echoed(self):
        self.login_admin()
        with patch("services.db_operations.check_color_exists", return_value=None), \
             patch("services.db_operations.get_project_image_raw", return_value=PNG_DATA_URL), \
             patch("services.db_operations.update_project") as upd, \
             patch("services.auth_operations.clear_project_clients"), \
             patch("services.auth_operations.clear_project_crew"), \
             patch("routes.project_management.notify_all_admins", create=True):
            r = self.client.put("/api/projects/9", json={
                "project_name": "Test Film", "color": "#123456",
                "project_image": "/api/projects/9/image?v=deadbeef",
            })
        self.assertLess(r.status_code, 500, r.get_data(as_text=True))
        self.assertEqual(upd.call_args.args[6], PNG_DATA_URL)


if __name__ == "__main__":
    unittest.main()
