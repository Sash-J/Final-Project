"""Failed-login throttling without blocking worker processes.

Replaces a time.sleep(1) on every failed login, which held a whole worker
(the host has one CPU core and few Passenger processes) and let a handful of
bad-password requests per second starve real traffic.

Counters live in process memory: with N Passenger processes the effective
limit is up to N x the configured value, which is still a strong brake on
online guessing. Limits are configurable via environment variables.
"""

import os
import threading
import time
from collections import deque

WINDOW_SECONDS = int(os.getenv("LOGIN_WINDOW_SECONDS", "300"))
MAX_FAILS_PER_USERNAME = int(os.getenv("LOGIN_MAX_FAILS_PER_USERNAME", "5"))
# Higher because an office shares one public IP behind NAT.
MAX_FAILS_PER_IP = int(os.getenv("LOGIN_MAX_FAILS_PER_IP", "20"))
_MAX_TRACKED_KEYS = 10000

_lock = threading.Lock()
_failures = {}  # key -> deque[timestamps]


def _prune(dq, now):
    while dq and now - dq[0] > WINDOW_SECONDS:
        dq.popleft()


def _keys(ip, username):
    keys = []
    if ip:
        keys.append(("ip", ip, MAX_FAILS_PER_IP))
    if username:
        keys.append(("user", str(username).strip().lower(), MAX_FAILS_PER_USERNAME))
    return keys


def retry_after(ip, username, now=None):
    """Seconds until another attempt is allowed, or 0 if allowed now."""
    now = time.monotonic() if now is None else now
    wait = 0
    with _lock:
        for kind, value, limit in _keys(ip, username):
            dq = _failures.get((kind, value))
            if not dq:
                continue
            _prune(dq, now)
            if len(dq) >= limit:
                wait = max(wait, int(WINDOW_SECONDS - (now - dq[0])) + 1)
    return wait


def record_failure(ip, username, now=None):
    now = time.monotonic() if now is None else now
    with _lock:
        if len(_failures) > _MAX_TRACKED_KEYS:
            for k in [k for k, dq in _failures.items() if not dq or now - dq[-1] > WINDOW_SECONDS]:
                del _failures[k]
            if len(_failures) > _MAX_TRACKED_KEYS:
                _failures.clear()  # memory bound under a flood
        for kind, value, _limit in _keys(ip, username):
            dq = _failures.setdefault((kind, value), deque())
            _prune(dq, now)
            dq.append(now)


def record_success(username):
    """A correct password clears that account's counter (not the IP's)."""
    if not username:
        return
    with _lock:
        _failures.pop(("user", str(username).strip().lower()), None)


def reset():
    """Test helper."""
    with _lock:
        _failures.clear()
