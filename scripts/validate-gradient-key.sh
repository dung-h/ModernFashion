#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
API_DIR="$ROOT_DIR/api"

if [ ! -f "$API_DIR/.env" ]; then
  echo "Missing $API_DIR/.env"
  echo "Copy from .env.example and set GRADIENT_API_KEY (and optionally GRADIENT_MODEL_ID) first."
  exit 1
fi

cd "$API_DIR"
npm run validate:image-key
