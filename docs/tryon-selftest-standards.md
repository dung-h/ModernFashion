# ModernFashion Try-on Self-test Standards (v1 Placeholder Phase)

This checklist is used to validate Virtual Try-on quality before release.

## 1) Correctness
- `POST /api/tryon/jobs` returns `201` with `jobId`.
- Invalid payload returns `400`.
- `GET /api/tryon/jobs/:jobId` returns expected job data.
- `GET /api/tryon/me/tryon-jobs` returns current actor job list.

## 2) Security
- No-token access to job detail must return `401`.
- Guest token must be signed/validated and not bypassable.

## 3) Isolation
- Guest A cannot read Guest B jobs (`403` expected).
- Job list for one token must not leak other token jobs.

## 4) Reliability
- Lifecycle must reach terminal status (`done|failed`) in bounded time.
- Status path should not regress unexpectedly (`queued -> processing -> done` for placeholder).

## 5) Performance Budget (v1 placeholder)
- Job create latency under budget (default `<= 1800ms`).
- Queue-to-done latency under budget (default `<= 9000ms`).

## 6) Rate Limiting
- `/api/tryon/*` must enforce try-on-specific limit.
- Burst traffic should produce `429` once limit is exceeded.

## 7) Observability
- Responses include `x-correlation-id`.
- Self-test report captures:
  - pass/fail per check
  - create/lifecycle latency
  - observed states
  - rate-limit hit count

## Execution
- Script: `ModernFashion/scripts/selftest-tryon.sh`
- Example:
```bash
./ModernFashion/scripts/selftest-tryon.sh https://modernfashion.dungho.io.vn/api
```
- Optional budgets:
```bash
MAX_CREATE_MS=1800 MAX_DONE_MS=9000 RATE_LIMIT_BURST=26 ./ModernFashion/scripts/selftest-tryon.sh
```
