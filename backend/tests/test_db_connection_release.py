"""Regression tests: DB connections leaked by a request must return to the pool."""

import os
import sys
import unittest
from unittest.mock import MagicMock

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from flask import Flask  # noqa: E402

from services import database  # noqa: E402
from services.query_auditor import AuditedConnection  # noqa: E402


class TestAuditedConnectionClose(unittest.TestCase):
    def test_close_is_idempotent(self):
        raw = MagicMock()
        conn = AuditedConnection(raw)
        conn.close()
        conn.close()
        raw.close.assert_called_once()
        self.assertTrue(conn.closed)

    def test_release_leaked_discards_results_rolls_back_and_closes(self):
        raw = MagicMock()
        conn = AuditedConnection(raw)
        conn.release_leaked()
        raw.consume_results.assert_called_once()
        raw.rollback.assert_called_once()
        raw.close.assert_called_once()

    def test_release_leaked_still_closes_when_rollback_fails(self):
        raw = MagicMock()
        raw.rollback.side_effect = RuntimeError("connection lost")
        conn = AuditedConnection(raw)
        conn.release_leaked()
        raw.close.assert_called_once()


class TestRequestTeardownRelease(unittest.TestCase):
    def setUp(self):
        self.app = Flask(__name__)
        self.app.teardown_appcontext(database.release_request_connections)

    def test_unclosed_connection_is_released_on_teardown(self):
        raw_leaked, raw_closed = MagicMock(), MagicMock()
        with self.app.test_request_context("/"):
            leaked = AuditedConnection(raw_leaked)
            closed = AuditedConnection(raw_closed)
            database._track_for_request(leaked)
            database._track_for_request(closed)
            closed.close()  # well-behaved code path
        # Leaving the context runs teardown.
        raw_leaked.close.assert_called_once()
        raw_closed.close.assert_called_once()  # not closed a second time
        self.assertTrue(leaked.closed)

    def test_tracking_outside_app_context_is_a_noop(self):
        conn = AuditedConnection(MagicMock())
        database._track_for_request(conn)  # must not raise
        self.assertFalse(conn.closed)


if __name__ == "__main__":
    unittest.main()
