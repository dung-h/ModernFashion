#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-http://127.0.0.1:8090/api}"

node - "$BASE_URL" <<'NODE'
const base = process.argv[2];

async function api(path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${base}${path}`, {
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
  const email = `smoke.auth.${Date.now()}@modernfashion.local`;
  const password = "StrongPass123!";

  const reg = await api("/auth/register", {
    method: "POST",
    body: {
      email,
      password,
      fullName: "Auth Smoke",
      phone: "0903000000",
    },
  });
  assert(reg.status === 201, `register failed: ${reg.status}`);
  const refreshToken = reg.data?.data?.refreshToken;
  const accessToken = reg.data?.data?.accessToken;
  assert(accessToken && refreshToken, "missing auth tokens from register");

  const badLogin = await api("/auth/login", {
    method: "POST",
    body: { email, password: "wrong-password" },
  });
  assert(badLogin.status === 401, `bad login should be 401, got ${badLogin.status}`);

  const me = await api("/auth/me", { token: accessToken });
  assert(me.status === 200, `auth me failed: ${me.status}`);

  const r1 = await api("/auth/refresh", {
    method: "POST",
    body: { refreshToken },
  });
  assert(r1.status === 200, `refresh failed: ${r1.status}`);
  const newRefresh = r1.data?.data?.refreshToken;
  const newAccess = r1.data?.data?.accessToken;
  assert(newRefresh && newAccess, "missing refreshed tokens");

  const adminDenied = await api("/admin/dashboard", { token: newAccess });
  assert(adminDenied.status === 403, `non-admin should get 403, got ${adminDenied.status}`);

  const logout = await api("/auth/logout", {
    method: "POST",
    body: { refreshToken: newRefresh },
  });
  assert(logout.status === 200, `logout failed: ${logout.status}`);

  const refreshAfterLogout = await api("/auth/refresh", {
    method: "POST",
    body: { refreshToken: newRefresh },
  });
  assert(refreshAfterLogout.status === 401, `refresh after logout should be 401, got ${refreshAfterLogout.status}`);

  console.log(
    JSON.stringify(
      {
        ok: true,
        register: reg.status,
        badLogin: badLogin.status,
        me: me.status,
        refresh: r1.status,
        adminDenied: adminDenied.status,
        logout: logout.status,
        refreshAfterLogout: refreshAfterLogout.status,
      },
      null,
      2,
    ),
  );
})().catch((error) => {
  console.error("AUTH_RBAC_SMOKE_FAIL", error.message);
  process.exit(1);
});
NODE

echo "PASS: modernfashion auth/rbac smoke passed"
