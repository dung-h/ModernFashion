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

async function createUser(label) {
  const email = `smoke.resv.${label}.${Date.now()}@modernfashion.local`;
  const password = "StrongPass123!";
  const reg = await api("/auth/register", {
    method: "POST",
    body: {
      email,
      password,
      fullName: `Reservation ${label}`,
      phone: `0909${Math.floor(100000 + Math.random() * 899999)}`,
    },
  });
  assert(reg.status === 201, `register ${label} failed: ${reg.status}`);
  return reg.data?.data?.accessToken;
}

async function findReservableVariant() {
  const list = await api("/products", { params: { limit: 20, sort: "featured" } });
  assert(list.status === 200, `products list failed: ${list.status}`);
  const items = list.data?.data?.items || [];

  for (const item of items) {
    const detail = await api(`/products/${item.slug}`);
    if (detail.status !== 200) continue;
    const variants = detail.data?.data?.variants || [];
    const match = variants.find((v) => (v?.inventory?.stockQty || 0) >= 3);
    if (match) {
      return { productId: detail.data.data.id, variantId: match.id, stockQty: match.inventory.stockQty };
    }
  }
  return null;
}

(async () => {
  const tokenA = await createUser("a");
  const tokenB = await createUser("b");
  assert(tokenA && tokenB, "missing auth tokens");

  const target = await findReservableVariant();
  assert(target, "no variant with enough stock found for reservation smoke");

  const qtyA = Math.max(1, target.stockQty - 1);
  const addA = await api("/cart/items", {
    method: "POST",
    token: tokenA,
    body: {
      productId: target.productId,
      variantId: target.variantId,
      quantity: qtyA,
    },
  });
  assert(addA.status === 201, `user A add cart failed: ${addA.status} ${JSON.stringify(addA.data)}`);

  const addB = await api("/cart/items", {
    method: "POST",
    token: tokenB,
    body: {
      productId: target.productId,
      variantId: target.variantId,
      quantity: 2,
    },
  });

  assert(addB.status === 409, `user B should be blocked by hold, got ${addB.status} ${JSON.stringify(addB.data)}`);
  assert(addB.data?.code === "OUT_OF_STOCK", `unexpected code for user B: ${JSON.stringify(addB.data)}`);

  console.log(
    JSON.stringify(
      {
        ok: true,
        stockQty: target.stockQty,
        userAReserved: qtyA,
        userBStatus: addB.status,
        userBCode: addB.data?.code,
      },
      null,
      2,
    ),
  );
})().catch((error) => {
  console.error("RESERVATION_SMOKE_FAIL", error.message);
  process.exit(1);
});
NODE

echo "PASS: modernfashion reservation hold smoke passed"
