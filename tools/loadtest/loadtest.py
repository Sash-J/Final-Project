"""Dependency-free load generator for the Vision Division API.

Usage:
    python tools/loadtest/loadtest.py --base http://127.0.0.1:5055 \
        --user-id 1 --project-id 17 --levels 1,5,10,25,50,100 --duration 20

Each "virtual user" is a thread that sends requests back-to-back (no think
time) over a weighted mix of read endpoints, so results show the maximum
sustainable throughput. Real users pause between clicks; see README.md for
how throughput converts into concurrent users.

Authentication: signs a Flask session cookie locally with LOADTEST_SECRET_KEY
(must match run_server.py). Only usable against a local test server. The API
authorises from the database, not the cookie, so --user-id must be an approved
account (an admin, for the full mix) and --session-version must equal that
user's users.session_version (it goes up by one each time they log out).
"""

import argparse
import http.client
import json
import os
import random
import statistics
import threading
import time
from urllib.parse import urlparse


def make_session_cookie(secret, user_id, role="admin", session_version=0):
    from flask import Flask

    app = Flask("loadtest")
    app.secret_key = secret
    data = {
        "user_id": user_id,
        "username": "loadtest",
        "user_role": role,
        "user_roles": [role],
        "user_permissions": [],
        "theme_mode": "dark",
        "sv": session_version,
    }
    return app.session_interface.get_signing_serializer(app).dumps(data)


def build_mix(project_id):
    p = project_id
    # (weight, path): roughly what dashboards/project pages fire on load.
    return [
        (10, "/api/me"),
        (10, "/api/notifications/unread-count"),
        (8, "/api/projects"),
        (6, f"/api/projects/{p}"),
        (5, "/api/notifications"),
        (5, "/api/schedule/tasks"),
        (4, f"/api/projects/{p}/budget-full"),
        (4, f"/api/projects/{p}/milestones"),
        (3, "/api/admin/finance/summary"),
        (3, "/api/finance/workspace-init"),
        (3, "/api/hierarchy"),
        (2, "/api/crew"),
        (2, f"/api/projects/{p}/payments"),
    ]


class Stats:
    def __init__(self):
        self.lock = threading.Lock()
        self.lat = []
        self.errors = {}
        self.bytes = 0

    def add(self, ms, status, nbytes):
        with self.lock:
            self.lat.append(ms)
            self.bytes += nbytes
            if status != 200:
                self.errors[status] = self.errors.get(status, 0) + 1


def one_request(target, path, cookie, timeout):
    scheme, host, port = target
    cls = http.client.HTTPSConnection if scheme == "https" else http.client.HTTPConnection
    conn = cls(host, port, timeout=timeout)
    headers = {"Accept-Encoding": "gzip", "Accept": "application/json", "User-Agent": "vd-loadtest/1.0"}
    if cookie:
        headers["Cookie"] = f"session={cookie}"
    t0 = time.perf_counter()
    try:
        conn.request("GET", path, headers=headers)
        resp = conn.getresponse()
        body = resp.read()
        return (time.perf_counter() - t0) * 1000, resp.status, len(body)
    except Exception as exc:  # timeouts / refused connections count as errors
        return (time.perf_counter() - t0) * 1000, type(exc).__name__, 0
    finally:
        conn.close()


def parse_target(base):
    u = urlparse(base)
    return u.scheme, u.hostname, u.port or (443 if u.scheme == "https" else 80)


def run_level(base, cookie, mix, users, duration, timeout):
    target = parse_target(base)
    weights = [w for w, _ in mix]
    paths = [p for _, p in mix]
    stats = Stats()
    stop_at = time.perf_counter() + duration

    def worker():
        rnd = random.Random()
        while time.perf_counter() < stop_at:
            path = rnd.choices(paths, weights)[0]
            stats.add(*one_request(target, path, cookie, timeout))

    threads = [threading.Thread(target=worker, daemon=True) for _ in range(users)]
    t0 = time.perf_counter()
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    elapsed = time.perf_counter() - t0

    lat = sorted(stats.lat) or [0]
    q = lambda f: lat[min(len(lat) - 1, int(len(lat) * f))]  # noqa: E731
    total = len(stats.lat)
    errs = sum(stats.errors.values())
    return {
        "users": users,
        "requests": total,
        "rps": round(total / elapsed, 1),
        "ok_rps": round((total - errs) / elapsed, 1),
        "p50_ms": round(q(0.50)),
        "p95_ms": round(q(0.95)),
        "p99_ms": round(q(0.99)),
        "max_ms": round(lat[-1]),
        "mean_ms": round(statistics.fmean(lat)),
        "error_pct": round(100 * errs / total, 2) if total else 0,
        "errors": stats.errors,
        "avg_kb": round(stats.bytes / max(1, total) / 1024, 1),
    }


def smoke(base, cookie, mix, timeout):
    target = parse_target(base)
    print("Smoke test (one request each):")
    bad = []
    for _, path in mix:
        ms, status, n = one_request(target, path, cookie, timeout)
        print(f"  {status!s:>4}  {ms:7.1f} ms  {n/1024:7.1f} KB  {path}")
        if status != 200:
            bad.append(path)
    return bad


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:5055")
    ap.add_argument("--user-id", type=int, default=0, help="sign a local session for this user id")
    ap.add_argument("--session-version", type=int, default=0,
                    help="that user's current users.session_version (bumped on each logout)")
    ap.add_argument("--project-id", type=int, default=0)
    ap.add_argument("--paths", default="", help="comma-separated public paths; disables auth mix")
    ap.add_argument("--levels", default="1,5,10,25,50,100")
    ap.add_argument("--duration", type=int, default=20)
    ap.add_argument("--timeout", type=float, default=30)
    ap.add_argument("--out", default="")
    args = ap.parse_args()

    if args.paths:
        cookie = None
        mix = [(1, p.strip()) for p in args.paths.split(",") if p.strip()]
    else:
        if not (args.user_id and args.project_id):
            ap.error("--user-id and --project-id are required unless --paths is given")
        cookie = make_session_cookie(os.environ.get("LOADTEST_SECRET_KEY", "local-loadtest-only"), args.user_id,
                                     session_version=args.session_version)
        mix = build_mix(args.project_id)
    bad = smoke(args.base, cookie, mix, args.timeout)
    if bad:
        print(f"Dropping non-200 endpoints from the mix: {bad}")
        mix = [(w, p) for w, p in mix if p not in bad]

    results = []
    print("\nusers   rps  ok_rps  p50  p95  p99   max  err%  avgKB")
    for n in [int(x) for x in args.levels.split(",")]:
        r = run_level(args.base, cookie, mix, n, args.duration, args.timeout)
        results.append(r)
        print(f"{r['users']:>5} {r['rps']:>5} {r['ok_rps']:>7} {r['p50_ms']:>4} {r['p95_ms']:>4} "
              f"{r['p99_ms']:>4} {r['max_ms']:>5} {r['error_pct']:>5} {r['avg_kb']:>6}  {r['errors'] or ''}",
              flush=True)
        time.sleep(2)

    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            json.dump({"mix": mix, "results": results}, fh, indent=2, default=str)


if __name__ == "__main__":
    main()
