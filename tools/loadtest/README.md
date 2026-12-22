# Load testing

Dependency-free tools (Python stdlib + the backend venv) to estimate API capacity
on the 1-core / 8 GB register.lk (CloudLinux + LiteSpeed) plan.

| File | Purpose |
|---|---|
| `run_local.ps1` | Starts the API pinned to **one CPU core**, ramps virtual users, reports RPS, latency, CPU and memory. |
| `run_server.py` | Runs the real Flask app for the test (local only; uses a throwaway `SECRET_KEY`). |
| `loadtest.py` | Load generator. Signed-session mix of dashboard endpoints, or `--paths` for public URLs. |

```powershell
# Local single-core capacity test (uses the DB in backend/.env)
powershell -ExecutionPolicy Bypass -File tools/loadtest/run_local.ps1 -UserId 1 -ProjectId 17

# Public endpoints only (e.g. a staging server). Keep concurrency low on shared hosting.
backend/.venv/Scripts/python.exe tools/loadtest/loadtest.py --base https://staging.example --paths /api/health --levels 1,2,3
```

**Do not load-test production on shared hosting.** On 2026-12-22, 5–10 concurrent
connections from one IP caused register.lk's web firewall to stop accepting HTTPS
connections from that IP for 10+ minutes (port 443 timed out; cPanel port 2083
still answered, so the server itself was up). This pattern is a per-IP block, not an
outage, but it locks the tester's office/IP out of the site until the host lifts it.

## Results (2026-12-22, local MySQL/MariaDB 10.4, API pinned to 1 core)

Virtual users send requests back-to-back with no pause, over a weighted read mix (`/api/me`,
notifications, budget, milestones, finance, hierarchy, crew, payments).

| Virtual users | Req/s | p50 ms | p95 ms | p99 ms | Errors |
|---:|---:|---:|---:|---:|---:|
| 1 | 144 | 5 | 14 | 27 | 0% |
| 5 | 186 | 26 | 36 | 40 | 0% |
| 10 | 185 | 52 | 67 | 87 | 0% |
| 25 | 200 | 124 | 145 | 156 | 0% |
| 50 | 197 | 257 | 290 | 304 | 0% |
| 100 | 162 ok | 452 | 620 | 982 | 49% (local socket limit) |

- The single core saturates at about **190–200 req/s**. After that, latency grows linearly with the queue.
- Server CPU: avg 70%, max 93% of the core. Memory: **72 MB peak** for one process.
- bcrypt (cost 12, used by all current hashes): **210 ms per login**, so **about 4–5 logins/s** per core.
- Before the connection-leak fix, the same endpoints took **~5,000 ms each**.

### After the full optimisation pass (same day)

| Virtual users | Req/s | p50 ms | p95 ms | p99 ms | Errors | Avg response |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 145 | 6 | 14 | 26 | 0% | 0.7 KB |
| 10 | 202 | 49 | 58 | 64 | 0% | 0.7 KB |
| 50 | 182 | 271 | 308 | 369 | 0% | 0.7 KB |

The average response fell from 17.4 KB to 0.7 KB because avatars and project images are now
served as cached URLs. The project endpoints are back in the mix; they previously returned 500
on MariaDB < 10.5. Use `audit_endpoints.py` to list every GET route's size and query count.

### Converting to real users

An active user triggers about 1 request every 5–10 s on average (a page load bursts 5–15 calls,
then they read or type). At about 190 req/s and ~70% target utilisation:

- **Concurrent active users: about 650–1,300** on the API alone (133 req/s × 5–10 s; local estimate).
- Production will be lower: TLS, LiteSpeed/Passenger overhead, ~150 ms network RTT
  (measured from this machine), a shared remote MySQL, and `max_user_connections`.
  Plan for **about 150–300 concurrently active users** until measured on staging.
