"""Audit every GET endpoint: status, payload size, DB query count, time.

Runs the app in-process with Flask's test client (no network, read-only GETs)
as an admin session. Flags N+1 patterns (many queries) and heavy payloads.

    backend/.venv/Scripts/python.exe tools/loadtest/audit_endpoints.py --user-id 1 --project-id 17
"""

import argparse
import os
import sys
import time

BACKEND = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "backend"))
sys.path.insert(0, BACKEND)
os.chdir(BACKEND)
os.environ.setdefault("SECRET_KEY", "local-audit-only")

from app import app  # noqa: E402

SKIP = {"/api/logout", "/api/audit/database-performance", "/getTable"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--user-id", type=int, required=True)
    ap.add_argument("--project-id", type=int, required=True)
    ap.add_argument("--repeat", type=int, default=3)
    args = ap.parse_args()

    values = {"project_id": args.project_id, "user_id": args.user_id}
    paths = []
    for rule in app.url_map.iter_rules():
        if "GET" not in rule.methods or rule.rule.startswith("/static") or rule.rule in SKIP:
            continue
        if set(rule.arguments) - set(values):
            continue  # needs an id we don't have
        paths.append(rule.rule.replace("<int:project_id>", str(values["project_id"]))
                     .replace("<int:user_id>", str(values["user_id"])))

    client = app.test_client()
    with client.session_transaction() as s:
        s.update({"user_id": args.user_id, "username": "audit", "user_role": "admin",
                  "user_roles": ["admin"], "user_permissions": []})

    rows = []
    for path in sorted(set(paths)):
        times = []
        for _ in range(args.repeat):
            t0 = time.perf_counter()
            resp = client.get(path, headers={"Accept-Encoding": "identity"})
            times.append((time.perf_counter() - t0) * 1000)
            body = resp.get_data()
        rows.append((path, resp.status_code, len(body), int(resp.headers.get("X-DB-Queries", 0)), min(times)))

    print(f"{'status':>6} {'KB':>8} {'queries':>7} {'ms':>7}  path")
    for path, status, size, q, ms in sorted(rows, key=lambda r: (-r[3], -r[2])):
        flag = []
        if q >= 10:
            flag.append("N+1?")
        if size > 100 * 1024:
            flag.append("HEAVY")
        if status >= 500:
            flag.append("ERROR")
        print(f"{status:>6} {size / 1024:>8.1f} {q:>7} {ms:>7.1f}  {path}  {' '.join(flag)}")


if __name__ == "__main__":
    main()
