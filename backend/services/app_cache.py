"""Small in-process TTL cache for expensive, read-mostly API results.

Used by route handlers (not service functions) for aggregate finance data such
as reports, KPI summaries and the account taxonomy. Keys must contain every
input that changes the result, including permission flags such as
can_view_personal, so cached data is never shown to a user who could not
otherwise see it.

Invalidation: app.py clears the whole cache after any successful write request
handled by this process. Other Passenger processes keep their entries until
the TTL expires, so TTLs stay short (matching the 30 s HTTP max-age already
sent on finance responses). Set APP_CACHE_ENABLED=0 to disable.
"""

import copy
import os
import threading
import time

DEFAULT_TTL = 30
MAX_ENTRIES = 256

_lock = threading.Lock()
_store = {}  # key -> (expires_at, value)


def is_enabled():
    return os.getenv("APP_CACHE_ENABLED", "1").strip().lower() not in ("0", "false", "no", "off")


def get_or_set(key, producer, ttl=DEFAULT_TTL, now=None):
    """Return a cached copy of producer() for key, computing it when missing or expired.

    Exceptions from producer propagate and nothing is cached. Values are
    deep-copied in and out so callers can never mutate a shared cached object.
    """
    if not is_enabled():
        return producer()

    now = time.monotonic() if now is None else now
    with _lock:
        hit = _store.get(key)
        if hit and hit[0] > now:
            return copy.deepcopy(hit[1])

    # Compute outside the lock: a slow DB query must not block other keys.
    value = producer()

    with _lock:
        if len(_store) >= MAX_ENTRIES:
            for k in [k for k, (exp, _v) in _store.items() if exp <= now]:
                del _store[k]
            if len(_store) >= MAX_ENTRIES:
                _store.clear()
        _store[key] = (now + ttl, copy.deepcopy(value))
    return value


def clear():
    with _lock:
        _store.clear()


def size():
    with _lock:
        return len(_store)
