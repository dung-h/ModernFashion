#!/usr/bin/env bash
set -euo pipefail

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.modernfashion.yml}"
API_SERVICE="${API_SERVICE:-modernfashion_api}"

echo "[checkout-smoke] compose file: ${COMPOSE_FILE}"
echo "[checkout-smoke] api service: ${API_SERVICE}"

docker compose -f "${COMPOSE_FILE}" exec -T "${API_SERVICE}" node - <<'NODE'
const base = 'http://127.0.0.1:8090/api';

async function api(path, { method = 'GET', token, body, headers } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(headers || {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  let data;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  return { status: res.status, data };
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

(async () => {
  const email = `ci.checkout.${Date.now()}@modernfashion.local`;
  const password = 'StrongPass123!';

  const reg = await api('/auth/register', {
    method: 'POST',
    body: {
      email,
      password,
      fullName: 'Checkout Smoke',
      phone: '0900000000',
    },
  });
  assert(reg.status === 201, `register failed: ${reg.status} ${JSON.stringify(reg.data)}`);
  const token = reg.data?.data?.accessToken;
  assert(token, 'missing access token');

  const products = await api('/products?limit=1');
  assert(products.status === 200, `products failed: ${products.status}`);
  const first = products.data?.data?.items?.[0];
  assert(first?.slug, 'no product found for smoke');

  const detail = await api(`/products/${first.slug}`);
  assert(detail.status === 200, `product detail failed: ${detail.status}`);
  const variant = detail.data?.data?.variants?.[0];
  assert(variant?.id, 'no variant found for smoke');

  const add1 = await api('/cart/items', {
    method: 'POST',
    token,
    body: {
      productId: first.id,
      variantId: variant.id,
      quantity: 1,
    },
  });
  assert(add1.status === 201, `add cart #1 failed: ${add1.status} ${JSON.stringify(add1.data)}`);

  const checkoutBody = {
    customerName: 'Smoke User',
    customerPhone: '0900000000',
    customerAddress: '123 Nguyen Hue, District 1, HCM',
    note: 'idempotency-replay',
  };
  const key = `smoke-key-${Date.now()}`;

  const c1 = await api('/checkout', {
    method: 'POST',
    token,
    body: checkoutBody,
    headers: { 'x-idempotency-key': key },
  });
  assert(c1.status === 201, `checkout #1 failed: ${c1.status} ${JSON.stringify(c1.data)}`);
  const orderCode = c1.data?.data?.orderCode;
  assert(orderCode, 'checkout #1 missing orderCode');

  const c2 = await api('/checkout', {
    method: 'POST',
    token,
    body: checkoutBody,
    headers: { 'x-idempotency-key': key },
  });
  assert(c2.status === 200, `checkout #2 replay failed: ${c2.status} ${JSON.stringify(c2.data)}`);
  assert(c2.data?.meta?.replayed === true, `checkout #2 should be replayed: ${JSON.stringify(c2.data)}`);
  assert(c2.data?.data?.orderCode === orderCode, 'checkout #2 orderCode mismatch');

  const add2 = await api('/cart/items', {
    method: 'POST',
    token,
    body: {
      productId: first.id,
      variantId: variant.id,
      quantity: 2,
    },
  });
  assert(add2.status === 201, `add cart #2 failed: ${add2.status} ${JSON.stringify(add2.data)}`);

  const c3 = await api('/checkout', {
    method: 'POST',
    token,
    body: { ...checkoutBody, note: 'idempotency-conflict' },
    headers: { 'x-idempotency-key': key },
  });
  assert(c3.status === 409, `checkout #3 expected 409, got ${c3.status} ${JSON.stringify(c3.data)}`);
  assert(c3.data?.code === 'IDEMPOTENCY_CONFLICT', `checkout #3 code mismatch: ${JSON.stringify(c3.data)}`);

  const add3 = await api('/cart/items', {
    method: 'POST',
    token,
    body: {
      productId: first.id,
      variantId: variant.id,
      quantity: 99,
    },
  });

  let stockCode = '';
  if (add3.status === 409) {
    assert(add3.data?.code === 'OUT_OF_STOCK', `add cart #3 code mismatch: ${JSON.stringify(add3.data)}`);
    stockCode = add3.data?.code;
  } else {
    assert(add3.status === 201, `add cart #3 failed: ${add3.status} ${JSON.stringify(add3.data)}`);

    const c4 = await api('/checkout', {
      method: 'POST',
      token,
      body: { ...checkoutBody, note: 'oversell-check' },
      headers: { 'x-idempotency-key': `stock-key-${Date.now()}` },
    });
    assert(c4.status === 409, `checkout #4 expected 409, got ${c4.status} ${JSON.stringify(c4.data)}`);
    assert(c4.data?.code === 'OUT_OF_STOCK', `checkout #4 code mismatch: ${JSON.stringify(c4.data)}`);
    stockCode = c4.data?.code;
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        orderCode,
        replayStatus: c2.status,
        conflictCode: c3.data?.code,
        stockCode,
      },
      null,
      2,
    ),
  );
})().catch((error) => {
  console.error('CHECKOUT_SMOKE_FAIL', error.message);
  process.exit(1);
});
NODE

echo "PASS: modernfashion checkout idempotency smoke passed"
