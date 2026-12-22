"""CORS must only allow credentialed requests from our own origins."""

import os
import sys
import unittest

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)
os.environ.setdefault("SECRET_KEY", "test-only")

from core.cors_config import is_allowed_origin  # noqa: E402


class TestOriginAllowlist(unittest.TestCase):
    def test_own_domains_allowed(self):
        for o in ("https://visiondivision.lk", "https://www.visiondivision.lk", "https://api.visiondivision.lk"):
            self.assertTrue(is_allowed_origin(o), o)

    def test_lookalikes_and_foreign_origins_rejected(self):
        for o in ("https://evil.example", "https://visiondivision.lk.evil.example",
                  "https://evilvisiondivision.lk", "http://visiondivision.lk", "", None,
                  "https://localhost.evil.example"):
            self.assertFalse(is_allowed_origin(o), o)

    def test_local_dev_allowed_outside_production(self):
        self.assertTrue(is_allowed_origin("http://localhost:3000"))
        self.assertTrue(is_allowed_origin("http://127.0.0.1:5000"))


class TestCorsHeaders(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from app import app

        cls.client = app.test_client()

    def test_foreign_origin_gets_no_cors_headers(self):
        r = self.client.get("/api/health", headers={"Origin": "https://evil.example"})
        self.assertIsNone(r.headers.get("Access-Control-Allow-Origin"))

    def test_allowed_origin_gets_credentialed_cors(self):
        r = self.client.get("/api/health", headers={"Origin": "https://visiondivision.lk"})
        self.assertEqual(r.headers.get("Access-Control-Allow-Origin"), "https://visiondivision.lk")
        self.assertEqual(r.headers.get("Access-Control-Allow-Credentials"), "true")

    def test_preflight_for_decorated_route(self):
        r = self.client.options("/api/projects/1", headers={
            "Origin": "https://visiondivision.lk",
            "Access-Control-Request-Method": "PUT",
        })
        self.assertEqual(r.headers.get("Access-Control-Allow-Origin"), "https://visiondivision.lk")
        r = self.client.options("/api/projects/1", headers={
            "Origin": "https://evil.example",
            "Access-Control-Request-Method": "PUT",
        })
        self.assertIsNone(r.headers.get("Access-Control-Allow-Origin"))


if __name__ == "__main__":
    unittest.main()
