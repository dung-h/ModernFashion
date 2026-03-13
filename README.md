# ModernFashion

ModernFashion is an independent fashion e-commerce project (separate from Lowland Coffee runtime) with:
- React storefront + admin UI
- Node/Express API + Prisma/PostgreSQL
- OpenClaw chatbot bridge
- Virtual try-on job lifecycle (provider-ready architecture)

## Tech Stack
- Web: React 18, Vite, TypeScript
- API: Node.js, Express, Prisma, PostgreSQL
- Security/ops: Helmet, rate limit middleware, correlation-id, smoke scripts
- Chatbot: OpenClaw integration via bridge endpoints
- Deployment: Docker Compose + Nginx reverse proxy

## Live URLs
- Public site: `https://modernfashion.dungho.io.vn`
- API health: `https://modernfashion.dungho.io.vn/api/health`
- API ready: `https://modernfashion.dungho.io.vn/api/health/ready`

## Quick Start (Docker)
```bash
cp ModernFashion/api/.env.example ModernFashion/api/.env
cp ModernFashion/web/.env.example ModernFashion/web/.env

docker compose -f docker-compose.modernfashion.yml up -d --build

docker exec -it modernfashion_api npm run prisma:push
docker exec -it modernfashion_api npm run seed
```

## Local Dev (without Docker)
```bash
cd ModernFashion/api
npm install
npm run dev

cd ../web
npm install
npm run dev
```

## Required Environment (API)
Set at least:
- `DATABASE_URL`
- `JWT_SECRET`
- `OPENCLAW_URL`
- `MODERNFASHION_BRIDGE_API_KEY`

Optional groups:
- Image generation: `GRADIENT_*`, `IMAGE_GEN_*`
- Try-on browser demo: `TRYON_*`, `GEMINI_LOGIN_*`
- Payment mock: `PAYMENT_*`

## Test Commands
```bash
./ModernFashion/scripts/smoke-modernfashion.sh https://modernfashion.dungho.io.vn
./ModernFashion/scripts/smoke-tryon-guest.sh https://modernfashion.dungho.io.vn/api
./ModernFashion/scripts/selftest-tryon.sh https://modernfashion.dungho.io.vn/api
```

## Main Features
- Storefront: home, collection, PDP, cart, checkout, order tracking
- Admin: product/order/user/content/FAQ/contact management
- Chatbot: OpenClaw-powered fashion assistant
- Try-on: upload/import -> queued -> processing -> done/failed

## Key Docs
- `docs/deployment-notes.md`
- `docs/runbook.md`
- `docs/api-contract.md`
- `docs/tryon-selftest-standards.md`

## Security Notes
- Do not commit `.env` or runtime secrets.
- Rotate API keys/tokens immediately if leaked.
- Keep `MODERNFASHION_BRIDGE_API_KEY` private.

## Roadmap (next)
- Integrate real try-on provider API (replace browser demo path)
- Add production payment gateway
- Expand observability + alert dashboards
