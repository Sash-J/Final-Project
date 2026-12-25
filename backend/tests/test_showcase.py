"""Film showcase: validation and endpoint permissions (DB calls are patched)."""

import base64
import os
import sys
import unittest
from unittest.mock import patch

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)
os.environ.setdefault("SECRET_KEY", "test-only")

from services import showcase_operations as sc  # noqa: E402

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64
PNG_DATA_URL = "data:image/png;base64," + base64.b64encode(PNG).decode()


class TestValidation(unittest.TestCase):
    def test_minimal_payload_gets_slug_and_defaults(self):
        clean = sc.validate_showcase({"title": "Event Horizon!"})
        self.assertEqual(clean["slug"], "event-horizon")
        self.assertEqual(clean["template"], "cinematic")
        self.assertEqual(clean["blocks"], [])
        self.assertFalse(clean["published"])

    def test_rejects_bad_slug_template_and_reserved(self):
        for payload in ({"title": "x", "slug": "Bad Slug"}, {"title": "x", "template": "nope"},
                        {"title": "x", "slug": "media"}, {"title": ""}):
            with self.assertRaises(sc.ValidationError):
                sc.validate_showcase(payload)

    def test_urls_must_be_http_or_site_paths(self):
        self.assertEqual(sc.validate_showcase({"title": "x", "video_url": "/building/videos/a.mp4"})["video_url"],
                         "/building/videos/a.mp4")
        for bad in ("javascript:alert(1)", "//evil.example/x.mp4", "data:text/html,hi", "ftp://x/y"):
            with self.assertRaises(sc.ValidationError):
                sc.validate_showcase({"title": "x", "video_url": bad})

    def test_blocks_are_whitelisted_and_cleaned(self):
        clean = sc.validate_showcase({"title": "x", "blocks": [
            {"type": "paragraph", "text": " Hello ", "evil": "drop me"},
            {"type": "gallery", "title": "BTS", "images": [{"src": "https://cdn.example/a.jpg", "caption": "c"}]},
            {"type": "credits", "items": [{"role": "Director", "name": "A"}, {"role": "", "name": ""}]},
        ]})
        self.assertEqual(clean["blocks"][0], {"type": "paragraph", "text": "Hello"})
        self.assertEqual(len(clean["blocks"][1]["images"]), 1)
        self.assertEqual(clean["blocks"][2]["items"], [{"role": "Director", "name": "A"}])
        with self.assertRaises(sc.ValidationError):
            sc.validate_showcase({"title": "x", "blocks": [{"type": "script"}]})
        with self.assertRaises(sc.ValidationError):
            sc.validate_showcase({"title": "x", "blocks": [{"type": "image", "src": "javascript:x"}]})

    def test_media_rejects_svg_and_non_images(self):
        self.assertEqual(sc.validate_media(PNG_DATA_URL), PNG_DATA_URL)
        svg = "data:image/svg+xml;base64," + base64.b64encode(b"<svg/>").decode()
        for bad in (svg, "hello", None):
            with self.assertRaises(sc.ValidationError):
                sc.validate_media(bad)


class TestEndpoints(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from app import app

        cls.client = app.test_client()

    def setUp(self):
        with self.client.session_transaction() as s:
            s.clear()

    def login(self, role="admin", perms=()):
        # Authorisation reads the account from the database, not the cookie; make it match.
        account = {"is_approved": True, "session_version": 0, "roles": [role], "permissions": list(perms)}
        patcher = patch("services.auth_operations.get_account_state", return_value=account)
        patcher.start()
        self.addCleanup(patcher.stop)
        with self.client.session_transaction() as s:
            s.update({"user_id": 1, "username": "t", "user_role": role,
                      "user_roles": [role], "user_permissions": list(perms)})

    def test_public_list_hides_drafts_even_when_asked(self):
        with patch("services.showcase_operations.list_showcase", return_value=[]) as ls:
            r = self.client.get("/api/showcase?all=1")
        self.assertEqual(r.status_code, 200)
        ls.assert_called_once_with(include_drafts=False)

    def test_admin_list_can_include_drafts(self):
        self.login()
        with patch("services.showcase_operations.list_showcase", return_value=[]) as ls:
            self.client.get("/api/showcase?all=1")
        ls.assert_called_once_with(include_drafts=True)

    def test_detail_is_never_served_stale(self):
        live = {"id": 1, "slug": "a", "published": True, "blocks": []}
        with patch("services.showcase_operations.get_showcase", return_value=live):
            r = self.client.get("/api/showcase/a")
        self.assertEqual(r.status_code, 200)
        self.assertIn(r.headers["Cache-Control"], ("no-cache", "no-store"))

    def test_draft_detail_is_404_for_public(self):
        draft = {"id": 1, "slug": "a", "published": False, "blocks": []}
        with patch("services.showcase_operations.get_showcase", return_value=draft):
            self.assertEqual(self.client.get("/api/showcase/a").status_code, 404)
            self.login()
            self.assertEqual(self.client.get("/api/showcase/a").status_code, 200)

    def test_writes_require_permission(self):
        self.assertEqual(self.client.post("/api/showcase", json={"title": "x"}).status_code, 401)
        self.login(role="crew")
        self.assertEqual(self.client.post("/api/showcase", json={"title": "x"}).status_code, 403)
        self.login(role="crew", perms=["showcase.manage"])
        with patch("services.showcase_operations.slug_taken", return_value=False), \
             patch("services.showcase_operations.insert_showcase", return_value=7):
            r = self.client.post("/api/showcase", json={"title": "Low Tide"})
        self.assertEqual(r.status_code, 201, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["slug"], "low-tide")

    def test_duplicate_slug_is_409_and_bad_payload_400(self):
        self.login()
        with patch("services.showcase_operations.slug_taken", return_value=True):
            self.assertEqual(self.client.post("/api/showcase", json={"title": "x"}).status_code, 409)
        self.assertEqual(self.client.post("/api/showcase", json={"title": "x", "template": "z"}).status_code, 400)

    def test_media_upload_and_serve(self):
        self.login()
        with patch("services.showcase_operations.insert_media", return_value=3):
            r = self.client.post("/api/showcase/media", json={"image": PNG_DATA_URL})
        self.assertEqual(r.status_code, 201, r.get_data(as_text=True))
        self.assertTrue(r.get_json()["url"].startswith("/api/showcase/media/3?v="))
        with self.client.session_transaction() as s:
            s.clear()
        with patch("services.showcase_operations.get_media_raw", return_value=PNG_DATA_URL):
            g = self.client.get("/api/showcase/media/3")
        self.assertEqual(g.status_code, 200)
        self.assertEqual(g.get_data(), PNG)
        self.assertEqual(g.headers["X-Content-Type-Options"], "nosniff")


if __name__ == "__main__":
    unittest.main()
