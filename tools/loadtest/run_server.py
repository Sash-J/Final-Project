"""Start the Flask API for local load testing.

Usage (from repo root):
    backend/.venv/Scripts/python.exe tools/loadtest/run_server.py [port]

Runs the real app with a multi-threaded WSGI server. The caller pins this
process to a single CPU core (see README.md) to approximate the 1-core host.
LOADTEST_SECRET_KEY lets the load generator sign a session cookie locally;
never use this script in production.
"""

import os
import sys

BACKEND = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "backend"))
sys.path.insert(0, BACKEND)
os.chdir(BACKEND)

os.environ["SECRET_KEY"] = os.environ.get("LOADTEST_SECRET_KEY", "local-loadtest-only")
os.environ.setdefault("FLASK_ENV", "development")
# The load generator deliberately exceeds per-client API limits.
os.environ.setdefault("RATE_LIMIT_ENABLED", "0")

from werkzeug.serving import run_simple  # noqa: E402
from app import app  # noqa: E402

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 5055
    print(f"Load-test server on http://127.0.0.1:{port} (pid {os.getpid()})", flush=True)
    run_simple("127.0.0.1", port, app, threaded=True, use_reloader=False, use_debugger=False)
