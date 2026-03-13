# ModernFashion Runbook

## Health checks
```bash
curl http://127.0.0.1:8090/health
curl http://127.0.0.1:8090/api/health
curl http://127.0.0.1:8090/api/health/ready
curl http://127.0.0.1:8091/health
curl https://modernfashion.dungho.io.vn/api/health
curl https://modernfashion.dungho.io.vn/api/health/ready
```

## Common ops
- Rebuild API only:
```bash
docker compose -f docker-compose.modernfashion.yml up -d --build modernfashion_api
```
- Rebuild try-on worker:
```bash
docker compose -f docker-compose.modernfashion.yml up -d --build modernfashion_tryon_worker
```
- Rebuild web only:
```bash
docker compose -f docker-compose.modernfashion.yml up -d --build modernfashion_web
```
- Check logs:
```bash
docker logs -f modernfashion_api
docker logs -f modernfashion_web
docker logs -f modernfashion_image_worker
docker logs -f modernfashion_tryon_worker
docker logs -f modernfashion_gemini_browser
```

## Try-on operations
- Guest try-on smoke:
```bash
./ModernFashion/scripts/smoke-tryon-guest.sh https://modernfashion.dungho.io.vn/api
```
- Full try-on self-test:
```bash
./ModernFashion/scripts/selftest-tryon.sh https://modernfashion.dungho.io.vn/api
```
- Cleanup expired guest try-on data once:
```bash
cd ModernFashion/api && npm run tryon:cleanup
```
- Install cleanup cron:
```bash
./ModernFashion/scripts/install-tryon-cleanup-cron.sh install
./ModernFashion/scripts/install-tryon-cleanup-cron.sh status
```
- Browser-demo Gemini desktop:
```bash
docker compose -f docker-compose.modernfashion.yml up -d modernfashion_gemini_browser
curl http://127.0.0.1:9222/json/version
```
- Temporary remote login desktop URL:
  - `https://modernfashion.dungho.io.vn/__gemini-login/`
- Browser-demo worker mode env:
```bash
TRYON_PROVIDER=browser_demo
TRYON_BROWSER_CDP_URL=http://modernfashion_gemini_browser:9222
```
- Important:
  - keep browser-demo disabled until the Gemini desktop has an active logged-in session
  - once login is complete, worker can reuse the same Chromium profile over CDP

## Key validation for image-gen
```bash
./ModernFashion/scripts/validate-gradient-key.sh
```

Expected when invalid key/endpoint:
- non-zero exit
- JSON with `ok=false` and status like `401` / `404`

Expected when valid:
- `ok=true`
- includes `requestId` and `imageUrl`
- model follows `GRADIENT_MODEL_ID` (default `fal-ai/fast-sdxl`)

## Image queue operations
- Enqueue one job:
```bash
curl -sS -X POST http://127.0.0.1:8090/api/admin/image-gen/generate \\
  -H \"Authorization: Bearer <ADMIN_TOKEN>\" \\
  -H \"Content-Type: application/json\" \\
  -d '{\"productId\":\"<id>\",\"prompt\":\"High-end fashion product photo ...\"}'
```
- Check queue:
```bash
curl -sS -H \"Authorization: Bearer <ADMIN_TOKEN>\" \"http://127.0.0.1:8090/api/admin/image-gen/jobs?limit=20\"
```

## Security
- Do not commit `.env`.
- Rotate tokens if leaked.
- Keep bridge key private: `MODERNFASHION_BRIDGE_API_KEY`.
