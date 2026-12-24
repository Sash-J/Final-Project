# pyrefly: ignore [missing-import]
import mysql.connector
# pyrefly: ignore [missing-import]
from mysql.connector import pooling
import os
# pyrefly: ignore [missing-import]
from dotenv import load_dotenv

load_dotenv()

# Credentials must come from the environment (backend/.env locally, cPanel
# "Setup Python App" variables in production). Never hardcode them here.
_missing = [k for k in ("DB_USER", "DB_PASSWORD", "DB_NAME") if not os.getenv(k)]
if _missing:
    raise RuntimeError(
        f"Missing database environment variable(s): {', '.join(_missing)}. "
        "Set them in backend/.env (see backend/.env.example) or in the hosting environment."
    )

db_config = {
    "host": os.getenv("DB_HOST", "localhost"),
    "user": os.getenv("DB_USER"),
    "password": os.getenv("DB_PASSWORD"),
    "database": os.getenv("DB_NAME"),
    "port": int(os.getenv("DB_PORT", 3306)),
    "connection_timeout": 20,
    # group_concat_max_len: the 1024-byte default silently truncates GROUP_CONCAT
    # lists (crew_ids, client_details JSON) on larger projects.
    "init_command": (
        "SET SESSION sql_mode = REPLACE(@@sql_mode, 'ONLY_FULL_GROUP_BY', ''), "
        "group_concat_max_len = 1048576"
    ),
}

def _pool_size():
    """Pool size per worker process. Keep (workers x size) <= the host's
    MySQL max_user_connections. mysql-connector caps pools at 32."""
    try:
        size = int(os.getenv("DB_POOL_SIZE", "2"))
    except ValueError:
        size = 2
    return max(1, min(size, 32))


POOL_SIZE = _pool_size()

# Connection Pool
try:
    connection_pool = pooling.MySQLConnectionPool(
        pool_name="vision_division_pool", pool_size=POOL_SIZE, pool_reset_session=False, **db_config
    )
    print(f"DEBUG: MySQL Connection Pool initialized successfully (size={POOL_SIZE}).")
except mysql.connector.Error as err:
    print(f"ERROR: Failed to initialize Connection Pool: {err}")
    connection_pool = None


import time
# pyrefly: ignore [missing-import]
from mysql.connector.errors import PoolError
try:
    from .query_auditor import AuditedConnection
except ImportError:
    from services.query_auditor import AuditedConnection

def get_connection():
    """
    Fetches a connection from the pool if available.
    If the pool is exhausted (because max_user_connections = 1),
    it will wait up to a few seconds for the connection to be returned
    before failing, preventing the concurrent request crash.
    """
    raw_conn = None
    if connection_pool:
        # Wait up to ~5 seconds for a free connection. The wait starts short and backs off, so a request
        # that only had to wait for another to finish picks the connection up within a few ms (a fixed
        # 100 ms sleep added up to 100 ms of dead time to every contended request).
        deadline = time.monotonic() + 5.0
        delay = 0.005
        while True:
            try:
                # (the pool itself pings the server and reconnects a dropped connection before handing it
                # out; a second is_connected() check here cost one more network round trip per checkout)
                raw_conn = connection_pool.get_connection()
                break
            except PoolError:
                if time.monotonic() >= deadline:
                    break
                time.sleep(delay)
                delay = min(delay * 2, 0.1)

        if not raw_conn:
            raw_conn = mysql.connector.connect(**db_config)
    else:
        raw_conn = mysql.connector.connect(**db_config)

    conn = AuditedConnection(raw_conn)
    _track_for_request(conn)
    return conn


def _track_for_request(conn):
    """Remember connections opened during a Flask request so any that a code
    path forgets to close (typically on an exception) are returned to the pool
    by release_request_connections() instead of leaking for the worker's life."""
    try:
        from flask import g, has_app_context

        if has_app_context():
            conns = g.setdefault("_db_connections", [])
            conns.append(conn)
    except Exception:
        pass


def release_request_connections(_exc=None):
    """Flask teardown hook: release connections left open by the request."""
    try:
        from flask import g

        conns = g.pop("_db_connections", None) or []
    except Exception:
        return
    leaked = 0
    for conn in conns:
        if not conn.closed:
            leaked += 1
            conn.release_leaked()
    if leaked:
        print(f"[DB POOL] Released {leaked} unclosed connection(s) at request teardown.")
