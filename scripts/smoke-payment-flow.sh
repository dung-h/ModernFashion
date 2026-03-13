#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-http://127.0.0.1:8090/api}"

node - "$BASE_URL" <<'NODE'
const base = process.argv[2];

async function api(path, { method = "GET", token, body, params } = {}) {
  const url = new URL(`${base}${path}`);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && String(v).length > 0) {
        url.searchParams.set(k, String(v));
      }
    }
  }

  const res = await fetch(url, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

(async () => {
  const email = `smoke.payment.${Date.now()}@modernfashion.local`;
  const password = "StrongPass123!";

  const reg = await api("/auth/register", {
    method: "POST",
    body: {
      email,
      password,
      fullName: "Payment Smoke",
      phone: "0904000000",
    },
  });
  assert(reg.status === 201, `register failed: ${reg.status}`);
  const token = reg.data?.data?.accessToken;
  assert(token, "missing access token");

  const products = await api("/products", { params: { limit: 1 } });
  assert(products.status === 200, `products failed: ${products.status}`);
  const first = products.data?.data?.items?.[0];
  assert(first?.slug, "missing product for payment smoke");

  const detail = await api(`/products/${first.slug}`);
  assert(detail.status === 200, `product detail failed: ${detail.status}`);
  const variant = detail.data?.data?.variants?.[0];
  assert(variant?.id, "missing variant");

  const add = await api("/cart/items", {
    method: "POST",
    token,
    body: {
      productId: first.id,
      variantId: variant.id,
      quantity: 1,
    },
  });
  assert(add.status === 201, `add cart failed: ${add.status} ${JSON.stringify(add.data)}`);

  const checkout = await api("/checkout", {
    method: "POST",
    token,
    body: {
      customerName: "Payment Smoke User",
      customerPhone: "0904000000",
      customerAddress: "123 Nguyen Hue, District 1, HCM",
      note: "payment-flow-smoke",
      paymentMethod: "mock_gateway",
    },
    params: {},
  });
  assert(checkout.status === 201, `checkout failed: ${checkout.status} ${JSON.stringify(checkout.data)}`);
  const orderCode = checkout.data?.data?.orderCode;
  assert(orderCode, "missing order code");

  const paymentSession = await api("/payments/create", {
    method: "POST",
    token,
    body: { orderCode },
  });
  assert(paymentSession.status === 201, `create payment session failed: ${paymentSession.status}`);
  const providerRef = paymentSession.data?.data?.providerRef;
  assert(providerRef, "missing providerRef");

  const confirm = await api("/payments/mock/confirm", {
    method: "POST",
    token,
    body: { providerRef, success: true },
  });
  assert(confirm.status === 200, `mock confirm failed: ${confirm.status}`);

  const tracked = await api(`/orders/${orderCode}`, {
    token,
  });
  assert(tracked.status === 200, `track order failed: ${tracked.status}`);
  const paymentStatus = tracked.data?.data?.paymentStatus;
  const orderStatus = tracked.data?.data?.status;
  assert(paymentStatus === "paid", `payment status should be paid, got ${paymentStatus}`);
  assert(orderStatus === "paid" || orderStatus === "shipping" || orderStatus === "completed", `unexpected order status after payment: ${orderStatus}`);

  console.log(
    JSON.stringify(
      {
        ok: true,
        orderCode,
        paymentStatus,
        orderStatus,
      },
      null,
      2,
    ),
  );
})().catch((error) => {
  console.error("PAYMENT_SMOKE_FAIL", error.message);
  process.exit(1);
});
NODE

echo "PASS: modernfashion payment smoke passed"
