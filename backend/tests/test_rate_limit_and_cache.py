"""API rate limiting (core/rate_limit.py) and the in-process TTL cache (services/app_cache.py)."""

import os
import sys
import unittest
from unittest.mock import patch

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)
os.environ.setdefault("SECRET_KEY", "test-only")

from core import rate_limit as rl  # noqa: E402
from services import app_cache  # noqa: E402

SMALL_RULES = (
    ("telemetry", rl._match_telemetry, 2),
    ("reports", rl._match_reports, 2),
    ("writes", rl._match_writes, 3),
    ("api", rl._match_all, 5),
)


class TestRateLimitUnit(unittest.TestCase):
    def setUp(self):
        rl.reset()
        p = patch.object(rl, "RULES", SMALL_RULES)
        p.start()
        self.addCleanup(p.stop)

    def test_general_api_limit_then_window_expires(self):
        for i in range(5):
            self.assertTrue(rl.check("GET", "/api/me", "user:1", now=100.0 + i)[0])
        allowed, wait, rule = rl.check("GET", "/api/me", "user:1", now=105.0)
        self.assertFalse(allowed)
        self.assertEqual(rule, "api")
        self.assertGreater(wait, 0)
        self.assertTrue(rl.check("GET", "/api/me", "user:1", now=100.0 + rl.WINDOW_SECONDS)[0])

    def test_clients_are_independent(self):
        for _ in range(5):
            rl.check("GET", "/api/me", "user:1", now=10.0)
        self.assertFalse(rl.check("GET", "/api/me", "user:1", now=10.0)[0])
        self.assertTrue(rl.check("GET", "/api/me", "user:2", now=10.0)[0])
        self.assertTrue(rl.check("GET", "/api/me", "ip:1.2.3.4", now=10.0)[0])

    def test_write_tier_is_stricter_than_reads(self):
        for _ in range(3):
            self.assertTrue(rl.check("POST", "/api/projects", "user:1", now=1.0)[0])
        allowed, _wait, rule = rl.check("DELETE", "/api/projects/1", "user:1", now=1.0)
        self.assertFalse(allowed)
        self.assertEqual(rule, "writes")
        self.assertTrue(rl.check("GET", "/api/projects", "user:1", now=1.0)[0])

    def test_reports_and_telemetry_tiers(self):
        for _ in range(2):
            rl.check("GET", "/api/finance/reports", "user:1", now=1.0)
        self.assertEqual(rl.check("GET", "/api/finance/reports/print-view", "user:1", now=1.0)[2], "reports")
        for _ in range(2):
            rl.check("POST", "/api/telemetry/web-vitals", "ip:9.9.9.9", now=1.0)
        self.assertEqual(rl.check("POST", "/api/telemetry/web-vitals", "ip:9.9.9.9", now=1.0)[2], "telemetry")

    def test_rejected_requests_are_not_counted(self):
        for _ in range(5):
            rl.check("GET", "/api/me", "user:1", now=0.0)
        for _ in range(50):
            self.assertFalse(rl.check("GET", "/api/me", "user:1", now=30.0)[0])
        self.assertTrue(rl.check("GET", "/api/me", "user:1", now=float(rl.WINDOW_SECONDS))[0])

    def test_exemptions(self):
        for _ in range(20):
            self.assertTrue(rl.check("GET", "/api/health", "ip:1", now=0.0)[0])
            self.assertTrue(rl.check("POST", "/api/login", "ip:1", now=0.0)[0])
            self.assertTrue(rl.check("OPTIONS", "/api/projects", "ip:1", now=0.0)[0])
            self.assertTrue(rl.check("GET", "/", "ip:1", now=0.0)[0])

    def test_client_key(self):
        self.assertEqual(rl.client_key(7, "1.1.1.1"), "user:7")
        self.assertEqual(rl.client_key(None, "1.1.1.1"), "ip:1.1.1.1")


class TestRateLimitRoute(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from app import app

        cls.client = app.test_client()

    def setUp(self):
        rl.reset()
        p = patch.object(rl, "RULES", SMALL_RULES)
        p.start()
        self.addCleanup(p.stop)
        self.addCleanup(rl.reset)

    def test_429_with_retry_after_and_cors(self):
        origin = "http://localhost:3000"
        statuses = [self.client.get("/api/me", headers={"Origin": origin}).status_code for _ in range(6)]
        self.assertNotIn(429, statuses[:5])
        r = self.client.get("/api/me", headers={"Origin": origin})
        self.assertEqual(r.status_code, 429)
        self.assertIn("Retry-After", r.headers)
        body = r.get_json()
        self.assertEqual(body["retry_after"], int(r.headers["Retry-After"]))
        self.assertIn(f"wait {body['retry_after']} second", body["error"])
        from core.cors_config import is_allowed_origin

        if is_allowed_origin(origin):
            self.assertEqual(r.headers.get("Access-Control-Allow-Origin"), origin)

    def test_health_never_limited(self):
        for _ in range(20):
            self.assertEqual(self.client.get("/api/health").status_code, 200)

    def test_disabled_by_env(self):
        with patch.dict(os.environ, {"RATE_LIMIT_ENABLED": "0"}):
            for _ in range(10):
                self.assertNotEqual(self.client.get("/api/me").status_code, 429)


class TestAppCacheUnit(unittest.TestCase):
    def setUp(self):
        app_cache.clear()
        self.addCleanup(app_cache.clear)

    def test_hit_then_expiry(self):
        calls = []

        def produce():
            calls.append(1)
            return {"n": len(calls)}

        self.assertEqual(app_cache.get_or_set("k", produce, ttl=30, now=0.0), {"n": 1})
        self.assertEqual(app_cache.get_or_set("k", produce, ttl=30, now=29.0), {"n": 1})
        self.assertEqual(app_cache.get_or_set("k", produce, ttl=30, now=30.0), {"n": 2})

    def test_returned_values_are_isolated_copies(self):
        first = app_cache.get_or_set("k", lambda: {"rows": [1]}, now=0.0)
        first["rows"].append(2)
        self.assertEqual(app_cache.get_or_set("k", lambda: None, now=1.0), {"rows": [1]})

    def test_exceptions_are_not_cached(self):
        def boom():
            raise ValueError("db down")

        with self.assertRaises(ValueError):
            app_cache.get_or_set("k", boom, now=0.0)
        self.assertEqual(app_cache.get_or_set("k", lambda: 5, now=0.0), 5)

    def test_disabled_by_env(self):
        calls = []
        with patch.dict(os.environ, {"APP_CACHE_ENABLED": "0"}):
            app_cache.get_or_set("k", lambda: calls.append(1))
            app_cache.get_or_set("k", lambda: calls.append(1))
        self.assertEqual(len(calls), 2)
        self.assertEqual(app_cache.size(), 0)


class TestAppCacheRoutes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from app import app

        cls.client = app.test_client()

    def setUp(self):
        app_cache.clear()
        rl.reset()
        self.addCleanup(app_cache.clear)
        # Authorisation reads the account from the database, not the cookie; make it match.
        account = {"is_approved": True, "session_version": 0, "roles": ["admin"], "permissions": []}
        patcher = patch("services.auth_operations.get_account_state", return_value=account)
        patcher.start()
        self.addCleanup(patcher.stop)
        with self.client.session_transaction() as s:
            s["user_id"] = 1
            s["user_role"] = "admin"
            s["user_roles"] = ["admin"]
            s["user_permissions"] = []

    def test_summary_cached_and_invalidated_by_successful_write(self):
        with patch("services.db_operations.get_admin_financial_summary", return_value={"total": 1}) as summary, \
             patch("services.db_operations.insert_payment", return_value=99), \
             patch("services.db_operations.get_project_name", return_value="P"), \
             patch("routes.budget_management.notify_project_stakeholders"):
            self.assertEqual(self.client.get("/api/admin/finance/summary").get_json(), {"total": 1})
            self.client.get("/api/admin/finance/summary")
            self.assertEqual(summary.call_count, 1)

            # A rejected write must not invalidate the cache.
            bad = self.client.post("/api/admin/payments", json={"project_id": 1})
            self.assertEqual(bad.status_code, 400)
            self.client.get("/api/admin/finance/summary")
            self.assertEqual(summary.call_count, 1)

            ok = self.client.post(
                "/api/admin/payments",
                json={"project_id": 1, "amount": 10, "payment_date": "2026-01-01"},
            )
            self.assertEqual(ok.status_code, 201)
            self.client.get("/api/admin/finance/summary")
            self.assertEqual(summary.call_count, 2)

    def test_report_cache_key_includes_params_and_permission(self):
        with patch("routes.finance_management.generate_financial_report", return_value={"ok": True}) as gen:
            self.client.get("/api/finance/reports?report_type=pnl")
            self.client.get("/api/finance/reports?report_type=pnl")
            self.assertEqual(gen.call_count, 1)
            self.client.get("/api/finance/reports?report_type=trial_balance")
            self.assertEqual(gen.call_count, 2)
            with patch("routes.finance_management.has_permission", return_value=False):
                self.client.get("/api/finance/reports?report_type=pnl")
            self.assertEqual(gen.call_count, 3)


if __name__ == "__main__":
    unittest.main()
