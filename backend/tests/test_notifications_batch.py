"""create_notifications (routes/notifications_management.py): one INSERT and one commit for many
recipients; one-by-one fallback only when the statement itself was refused; no second attempt when
only the commit failed (it may have gone through, and retrying would notify everyone twice)."""

import os
import sys
import unittest
from unittest.mock import MagicMock, patch

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)
os.environ.setdefault("SECRET_KEY", "test-only")

from routes import notifications_management as nm  # noqa: E402


def _connection():
    conn = MagicMock()
    cursor = MagicMock()
    conn.cursor.return_value = cursor
    return conn, cursor


class TestCreateNotifications(unittest.TestCase):
    def test_one_statement_and_one_commit_for_all_recipients(self):
        conn, cursor = _connection()
        with patch.object(nm, "get_connection", return_value=conn), \
             patch.object(nm, "create_notification") as one_by_one:
            self.assertTrue(nm.create_notifications([3, 1, 3, None], "Budget published", "info"))
        cursor.executemany.assert_called_once()
        sql, rows = cursor.executemany.call_args[0]
        self.assertIn("INSERT INTO notifications (user_id, message, type)", sql)
        # duplicates and None dropped, order kept
        self.assertEqual(rows, [(3, "Budget published", "info"), (1, "Budget published", "info")])
        conn.commit.assert_called_once()
        conn.close.assert_called_once()
        one_by_one.assert_not_called()

    def test_refused_statement_falls_back_to_one_insert_per_recipient(self):
        conn, cursor = _connection()
        cursor.executemany.side_effect = Exception("Cannot add or update a child row")
        with patch.object(nm, "get_connection", return_value=conn), \
             patch.object(nm, "create_notification", return_value=True) as one_by_one:
            self.assertTrue(nm.create_notifications({5, 6}, "Payment published", "success"))
        conn.rollback.assert_called_once()
        conn.commit.assert_not_called()
        # the batch connection goes back to the pool before the fallback takes its own
        conn.close.assert_called_once()
        self.assertEqual(sorted(c.args[0] for c in one_by_one.call_args_list), [5, 6])
        for c in one_by_one.call_args_list:
            self.assertEqual(c.args[1:], ("Payment published", "success"))

    def test_fallback_reports_failure_when_a_row_still_fails(self):
        conn, cursor = _connection()
        cursor.executemany.side_effect = Exception("refused")
        with patch.object(nm, "get_connection", return_value=conn), \
             patch.object(nm, "create_notification", side_effect=[True, False]) as one_by_one:
            self.assertFalse(nm.create_notifications([1, 2], "x"))
        self.assertEqual(one_by_one.call_count, 2)

    def test_failed_commit_is_not_retried(self):
        conn, cursor = _connection()
        conn.commit.side_effect = Exception("Lost connection to MySQL server during query")
        with patch.object(nm, "get_connection", return_value=conn), \
             patch.object(nm, "create_notification") as one_by_one:
            self.assertFalse(nm.create_notifications([7, 8], "x"))
        one_by_one.assert_not_called()
        conn.close.assert_called_once()

    def test_no_recipients_takes_no_connection(self):
        with patch.object(nm, "get_connection") as get_connection:
            self.assertTrue(nm.create_notifications([], "x"))
            self.assertTrue(nm.create_notifications([None], "x"))
        get_connection.assert_not_called()


if __name__ == "__main__":
    unittest.main()
