"""Per-client API rate limiting (sliding window, in process memory).

Complements core/login_throttle.py (failed logins only). This guards the rest
of the API so one client or runaway script cannot monopolise the host's single
CPU core or the 2-connection DB pool per worker.

Clients are keyed by logged-in user id, or by IP when anonymous, so an office
behind one NAT address is not limited as a single client once signed in.
Counters are per Passenger process: with N workers the effective ceiling is up
to N x the configured limit. Set RATE_LIMIT_ENABLED=0 to disable (load tests).
"""

import os
import threading
import time
from collections import deque


def _env_int(name, default):
    try:
        return max(1, int(os.getenv(name, str(default))))
    except ValueError:
        return default


WINDOW_SECONDS = 60
_MAX_TRACKED_KEYS = 20000
_WRITE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})

# Paths that skip this limiter entirely. /api/login has its own throttle.
EXEMPT_PATHS = frozenset({"/api/health", "/api/login"})


def _match_telemetry(method, path):
    return method == "POST" and path.startswith("/api/telemetry/")


def _match_reports(method, path):
    return method == "GET" and path.startswith("/api/finance/reports")


def _match_writes(method, path):
    return method in _WRITE_METHODS


def _match_all(method, path):
    return True


def _build_rules():
    # (name, matcher, limit per WINDOW_SECONDS). Every matching rule must pass.
    return (
        ("telemetry", _match_telemetry, _env_int("RATE_LIMIT_TELEMETRY_PER_MIN", 60)),
        ("reports", _match_reports, _env_int("RATE_LIMIT_REPORTS_PER_MIN", 30)),
        ("writes", _match_writes, _env_int("RATE_LIMIT_WRITES_PER_MIN", 120)),
        ("api", _match_all, _env_int("RATE_LIMIT_API_PER_MIN", 600)),
    )


RULES = _build_rules()

_lock = threading.Lock()
_hits = {}  # (rule_name, client_key) -> deque[timestamps]


def is_enabled():
    return os.getenv("RATE_LIMIT_ENABLED", "1").strip().lower() not in ("0", "false", "no", "off")


def client_key(user_id, ip):
    if user_id:
        return f"user:{user_id}"
    return f"ip:{ip or 'unknown'}"


def _evict_idle(now):
    for k in [k for k, dq in _hits.items() if not dq or now - dq[-1] > WINDOW_SECONDS]:
        del _hits[k]
    if len(_hits) > _MAX_TRACKED_KEYS:
        _hits.clear()  # memory bound under a flood of distinct clients


def check(method, path, key, now=None):
    """Record a request and return (allowed, retry_after_seconds, rule_name).

    Rejected requests are not counted, so a client that keeps retrying
    regains access as soon as its oldest counted request leaves the window.
    """
    method = (method or "").upper()
    if method == "OPTIONS" or not path.startswith("/api/") or path in EXEMPT_PATHS:
        return True, 0, None

    now = time.monotonic() if now is None else now
    matched = [(name, limit) for name, matcher, limit in RULES if matcher(method, path)]

    with _lock:
        if len(_hits) > _MAX_TRACKED_KEYS:
            _evict_idle(now)

        windows = []
        for name, limit in matched:
            dq = _hits.get((name, key))
            if dq is None:
                dq = _hits[(name, key)] = deque()
            while dq and now - dq[0] >= WINDOW_SECONDS:
                dq.popleft()
            if len(dq) >= limit:
                wait = int(WINDOW_SECONDS - (now - dq[0])) + 1
                return False, max(1, wait), name
            windows.append(dq)

        for dq in windows:
            dq.append(now)
    return True, 0, None


def reset():
    """Test helper."""
    with _lock:
        _hits.clear()
