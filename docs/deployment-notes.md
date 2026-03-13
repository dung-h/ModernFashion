# ModernFashion Deployment Notes

## 1) Prepare env
1. Copy API env:
```bash
cp ModernFashion/api/.env.example ModernFashion/api/.env
```
2. Fill at least:
- `JWT_SECRET`
- `OPENCLAW_URL`
- `MODERNFASHION_BRIDGE_API_KEY`
- (optional) `GRADIENT_API_KEY` if enabling image generation

## 2) Build and run
```bash
docker compose -f docker-compose.modernfashion.yml up -d --build
```
Services expected:
- `modernfashion_db`
- `modernfashion_api`
- `modernfashion_image_worker`
- `modernfashion_web`

## 3) Init DB + seed
```bash
docker exec -it modernfashion_api npm run prisma:push
docker exec -it modernfashion_api npm run seed
```

## 4) Reverse proxy
Domain target:
- `modernfashion.dungho.io.vn` -> `http://127.0.0.1:8091`

If API is proxied by web Nginx container, `/api/*` already forwards to `modernfashion_api`.

## 5) Smoke
```bash
./ModernFashion/scripts/smoke-modernfashion.sh http://127.0.0.1:8090
```
