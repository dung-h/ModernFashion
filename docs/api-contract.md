# ModernFashion API Contract (v1)

## Base
- Public origin: `https://modernfashion.dungho.io.vn`
- API base: `https://modernfashion.dungho.io.vn/api`
- Every response includes: `x-correlation-id`
- Health endpoints:
  - `GET /health`
  - `GET /health/ready`
  - `GET /api/health`
  - `GET /api/health/ready`

## Auth
- `POST /auth/register`
- `POST /auth/login`
- `POST /auth/refresh`
- `POST /auth/logout`
- `GET /auth/me`

## Catalog
- `GET /products`
- `GET /products/:slug`
- `GET /categories`
- `GET /posts`
- `GET /posts/:slug`
- `GET /faqs`
- `GET /theme`

## Cart + Checkout
- `GET /cart`
- `POST /cart/items`
- `PATCH /cart/items/:id`
- `DELETE /cart/items/:id`
- `POST /checkout`
  - body includes `paymentMethod`: `cod|bank_transfer|mock_gateway` (default `cod`)
  - optional header: `x-idempotency-key: <client-generated-key>`
  - behavior:
    - first success: `201`, `meta.replayed=false`
    - same key + same payload: `200`, `meta.replayed=true` (order replay)
    - same key + different payload/cart: `409`, `code=IDEMPOTENCY_CONFLICT`
    - insufficient stock at commit time: `409`, `code=OUT_OF_STOCK`
  - active inventory reservations from other users are respected during checkout.

## Inventory reservation policy
- Variant stock is protected with TTL reservations per user/cart variant.
- Reservation TTL controlled by env: `INVENTORY_RESERVATION_TTL_SEC`.
- Reservation behavior:
  - add/update cart may return `409 OUT_OF_STOCK` when stock is currently held by others.
  - successful checkout consumes active reservations for the checked-out variants.
  - admin cancel transition restocks variant inventory.

## Auth/session security notes
- Refresh tokens are stored hashed (`sha256`) in DB.
- Legacy plain-token session rows are still accepted during transition and rotated on next refresh/logout.

## Orders
- `GET /orders/:code`
  - if no auth, requires `?phone=<customerPhone>`
- `GET /me/orders`

## Payments
- `POST /payments/create` (auth required)
  - body: `{ orderCode }`
  - response: `{ provider, providerRef, checkoutUrl }`
- `POST /payments/mock/confirm` (auth required, dev/staging mock flow)
  - body: `{ providerRef, success }`
- `POST /payments/webhook/mock` (mock webhook style)
  - body: `{ providerRef, success, signature }`

## Contact
- `POST /contact`

## Chatbot bridge to OpenClaw
- `POST /chatbot`
  - forwards to OpenClaw channel `modernfashion_web`

## OpenClaw compatibility bridge (protected)
Header required:
- `x-api-key: MODERNFASHION_BRIDGE_API_KEY`

Endpoints:
- `POST /bot/catalogList`
- `POST /bot/catalogGet`
- `POST /bot/orderCreate`
- `POST /bot/orderGet`
- `POST /bot/faqAnswer`

## Try-on placeholder
- `POST /tryon/uploads`
- `POST /tryon/jobs`
- `GET /tryon/jobs/:jobId`
- `GET /tryon/me/tryon-jobs`
- `POST /tryon/uploads`
  - Content type: `multipart/form-data`
  - Field: `file`
  - Accepts only `image/jpeg`, `image/png`, `image/webp`
  - Returns:
    - `assetId`
    - `mimeType`
    - `sizeBytes`
    - `guestToken?`
- `POST /tryon/jobs`
  - Preferred input:
    - `userImageAssetId`
    - `garmentId`
    - `sizeHint`
    - `poseMode`
  - Guest mode rejects raw `userImage` URL and requires upload-first flow.
- Auth policy:
  - signed-in users: use normal `Authorization: Bearer ...`
  - guest users: allowed (no login required)
    - API issues `data.guestToken` on first successful `POST /tryon/uploads` or `POST /tryon/jobs`
    - client must send `x-tryon-guest-token` for subsequent `POST /tryon/jobs`, `GET /tryon/jobs/:jobId`, and `GET /tryon/me/tryon-jobs`
  - ownership:
    - uploaded asset must belong to the current signed-in user or guest token holder
    - job detail/list is isolated per actor; cross-token reads return `403`

Status lifecycle:
- `queued -> processing -> done|failed`

Try-on job payload includes:
- `providerMeta` (parsed metadata from runtime renderer/inference pipeline)
- `inputAssetId`
- `provider`
- `providerJobId`
- `attemptCount`

Guest protections:
- cooldown enforced between guest job creates
- max active guest jobs enforced (`queued|processing`)
- queue guard enforced:
  - per-user active job cap (`TRYON_USER_MAX_ACTIVE_JOBS`)
  - global active + queued caps (`TRYON_GLOBAL_MAX_ACTIVE_JOBS`, `TRYON_GLOBAL_MAX_QUEUE_JOBS`)
- expired guest try-on assets/jobs can be cleaned with:
  - `npm run tryon:cleanup` in `ModernFashion/api`

Input quality guards (browser demo provider):
- user photo dimension/aspect checks:
  - rejects too-small or unsupported aspect-ratio portraits
- garment reference checks (custom garment asset):
  - rejects too-small garment references
  - dress-oriented shape checks for better fitting stability

Execution model:
- try-on jobs are processed by `modernfashion_tryon_worker`
- worker claims `queued` jobs from DB, not by in-process timer inside API request lifecycle

## Admin
- `GET /admin/dashboard`
- Products:
  - `GET /admin/products`
  - `POST /admin/products`
  - `PATCH /admin/products/:id`
  - `DELETE /admin/products/:id`
- Categories:
  - `GET /admin/categories`
  - `POST /admin/categories`
- Orders:
  - `GET /admin/orders`
  - `PATCH /admin/orders/:id/status`
- Users:
  - `GET /admin/users`
  - `PATCH /admin/users/:id/role`
- Posts:
  - `GET /admin/posts`
  - `POST /admin/posts`
  - `PATCH /admin/posts/:id`
  - `DELETE /admin/posts/:id`
- FAQs:
  - `GET /admin/faqs`
  - `POST /admin/faqs`
  - `PATCH /admin/faqs/:id`
  - `DELETE /admin/faqs/:id`
- Contacts:
  - `GET /admin/contacts`
  - `POST /admin/contacts/:id/reply`
- Knowledge:
  - `GET /admin/knowledge`
  - `POST /admin/knowledge`
  - `PATCH /admin/knowledge/:id`
  - `DELETE /admin/knowledge/:id`
- Theme settings:
  - `GET /admin/theme-presets`
  - `GET /admin/settings/theme`
  - `PUT /admin/settings/theme`
- Image generation admin helper:
  - `GET /admin/image-gen/validate`
  - `POST /admin/image-gen/generate` (enqueue single)
  - `POST /admin/image-gen/generate-batch` (enqueue batch)
  - `GET /admin/image-gen/jobs`
  - `GET /admin/image-gen/jobs/:id`
  - `POST /admin/image-gen/jobs/:id/requeue`

## Image generation queue lifecycle
- Job status: `queued -> processing -> done|failed`
- Dedupe key prevents duplicated same prompt/options per product.
- Retry policy handled by background worker (configurable backoff and max attempts).

## Rate limiting (fixed-window, in-memory)
- `POST /auth/*`: `RATE_LIMIT_AUTH_MAX` per `RATE_LIMIT_AUTH_WINDOW_SEC`
- `POST /checkout`: `RATE_LIMIT_CHECKOUT_MAX` per `RATE_LIMIT_CHECKOUT_WINDOW_SEC`
- `POST /contact`: `RATE_LIMIT_CONTACT_MAX` per `RATE_LIMIT_CONTACT_WINDOW_SEC`
- `POST /chatbot`: `RATE_LIMIT_CHATBOT_MAX` per `RATE_LIMIT_CHATBOT_WINDOW_SEC`
- `POST|PUT|PATCH|DELETE /tryon/*`: `RATE_LIMIT_TRYON_MAX` per `RATE_LIMIT_TRYON_WINDOW_SEC`
- `GET /tryon/*`: `RATE_LIMIT_TRYON_READ_MAX` per `RATE_LIMIT_TRYON_READ_WINDOW_SEC`
- Exceeded limit response:
  - `429`, `code=RATE_LIMIT_EXCEEDED`
  - headers: `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`

## Production config guard
- API will refuse startup in `NODE_ENV=production` if these are left on insecure defaults:
  - `JWT_SECRET`
  - `PAYMENT_WEBHOOK_SECRET`
  - `MODERNFASHION_BRIDGE_API_KEY`
