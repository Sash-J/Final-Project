"""Login throttling replaces the blocking time.sleep(1) on failed logins."""

import os
import sys
import time
import unittest
from unittest.mock import patch

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)
os.environ.setdefault("SECRET_KEY", "test-only")

from core import login_throttle as lt  # noqa: E402


class TestThrottleUnit(unittest.TestCase):
    def setUp(self):
        lt.reset()

    def test_username_locked_after_limit_then_window_expires(self):
        t0 = 1000.0
        for i in range(lt.MAX_FAILS_PER_USERNAME):
            self.assertEqual(lt.retry_after("1.1.1.1", "Bob", now=t0 + i), 0)
            lt.record_failure("1.1.1.1", "Bob", now=t0 + i)
        self.assertGreater(lt.retry_after("2.2.2.2", "bob", now=t0 + 10), 0)  # case-insensitive, any IP
        self.assertEqual(lt.retry_after("2.2.2.2", "bob", now=t0 + lt.WINDOW_SECONDS + 10), 0)

    def test_ip_limit_independent_of_username(self):
        for i in range(lt.MAX_FAILS_PER_IP):
            lt.record_failure("9.9.9.9", f"user{i}", now=50.0)
        self.assertGreater(lt.retry_after("9.9.9.9", "someone_new", now=51.0), 0)
        self.assertEqual(lt.retry_after("8.8.8.8", "someone_new", now=51.0), 0)

    def test_success_clears_username_counter(self):
        for _ in range(lt.MAX_FAILS_PER_USERNAME - 1):
            lt.record_failure("1.1.1.1", "alice")
        lt.record_success("alice")
        lt.record_failure("1.1.1.1", "alice")
        self.assertEqual(lt.retry_after("1.1.1.1", "alice"), 0)


class TestLoginRoute(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from app import app

        cls.client = app.test_client()

    def setUp(self):
        lt.reset()

    def test_failed_login_does_not_sleep_and_eventually_429(self):
        with patch("services.auth_operations.get_user_by_username", return_value=None):
            t0 = time.perf_counter()
            r = self.client.post("/api/login", json={"username": "ghost", "password": "Wrong!pass1"})
            self.assertEqual(r.status_code, 401)
            self.assertLess(time.perf_counter() - t0, 0.9, "failed login must not block for 1s")
            for _ in range(lt.MAX_FAILS_PER_USERNAME):
                r = self.client.post("/api/login", json={"username": "ghost", "password": "x"})
        self.assertEqual(r.status_code, 429)
        self.assertIn("Retry-After", r.headers)
        self.assertIn("error", r.get_json())

    def test_missing_user_still_runs_bcrypt(self):
        import routes.auth_management as am

        with patch("services.auth_operations.get_user_by_username", return_value=None), \
             patch.object(am._bcrypt, "check_password_hash", wraps=am._bcrypt.check_password_hash) as chk:
            self.client.post("/api/login", json={"username": "ghost", "password": "Wrong!pass1"})
        chk.assert_called_once()

    def test_malformed_body_is_401_not_500(self):
        self.assertEqual(self.client.post("/api/login", data="nope", content_type="text/plain").status_code, 401)
        self.assertEqual(self.client.post("/api/login", json={"username": "a"}).status_code, 401)


if __name__ == "__main__":
    unittest.main()
