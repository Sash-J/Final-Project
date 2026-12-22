"""SESSION_COOKIE_NAME lets a second deployment (api-dev) avoid clobbering the live
session cookie, which is shared across *.visiondivision.lk."""

import os
import subprocess
import sys
import unittest

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

_PROBE = "from app import app; print(app.config['SESSION_COOKIE_NAME'])"


def _cookie_name(extra_env):
    # app.py reads its config at import time, so each case needs a fresh interpreter.
    env = {**os.environ, "SECRET_KEY": "test-only", **extra_env}
    out = subprocess.run(
        [sys.executable, "-c", _PROBE], cwd=BACKEND_DIR, env=env,
        capture_output=True, text=True, check=True,
    )
    return out.stdout.strip().splitlines()[-1]


class TestSessionCookieName(unittest.TestCase):
    def test_default_name_unchanged(self):
        self.assertEqual(_cookie_name({"SESSION_COOKIE_NAME": ""}), "session")

    def test_custom_name_from_env(self):
        self.assertEqual(_cookie_name({"SESSION_COOKIE_NAME": "vd_dev_session"}), "vd_dev_session")


if __name__ == "__main__":
    unittest.main()
