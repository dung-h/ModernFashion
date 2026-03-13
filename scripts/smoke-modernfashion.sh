#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-http://127.0.0.1:8090}"

echo "[1/5] health"
curl -fsS "$BASE_URL/health" >/dev/null

echo "[2/5] categories"
curl -fsS "$BASE_URL/api/categories" >/dev/null

echo "[3/5] products"
curl -fsS "$BASE_URL/api/products?limit=1" >/dev/null

echo "[4/5] faqs"
curl -fsS "$BASE_URL/api/faqs" >/dev/null

echo "[5/5] bot bridge unauthorized check"
status="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE_URL/api/bot/catalogList" -H 'Content-Type: application/json' -d '{}')"
if [ "$status" != "401" ]; then
  echo "Expected 401 for bot bridge without key, got $status"
  exit 1
fi

echo "PASS: modernfashion smoke checks passed"
