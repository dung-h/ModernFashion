#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODERNFASHION_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

BASE_URL="${1:-http://127.0.0.1:8090/api}"
MAX_DONE_MS="${MAX_DONE_MS:-360000}"
POLL_MS="${POLL_MS:-1500}"
SELFTEST_IMAGE_PATH="${SELFTEST_IMAGE_PATH:-$MODERNFASHION_DIR/web/public/demo/tryon/models/mens-studio-front.jpg}"

node - "$BASE_URL" "$MAX_DONE_MS" "$POLL_MS" "$SELFTEST_IMAGE_PATH" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');

const base = process.argv[2];
const maxDoneMs = Number(process.argv[3] || 360000);
const pollMs = Number(process.argv[4] || 1500);
const imagePath = process.argv[5];
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==';

function loadFixture() {
  if (imagePath && fs.existsSync(imagePath)) {
    const ext = path.extname(imagePath).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    return {
      bytes: fs.readFileSync(imagePath),
      mime,
      filename: path.basename(imagePath),
    };
  }
  return {
    bytes: Buffer.from(PNG_BASE64, 'base64'),
    mime: 'image/png',
    filename: 'smoke.png',
  };
}

const fixture = loadFixture();

async function api(pathname, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data, headers: Object.fromEntries(res.headers.entries()) };
}

async function upload(pathname, { headers = {} } = {}) {
  const form = new FormData();
  form.append('file', new Blob([fixture.bytes], { type: fixture.mime }), fixture.filename);
  const res = await fetch(`${base}${pathname}`, {
    method: 'POST',
    headers,
    body: form,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data, headers: Object.fromEntries(res.headers.entries()) };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

(async () => {
  const providerStatus = await api('/tryon/provider-status');
  const providerData = providerStatus.data?.data || null;
  const providerReady = providerStatus.status === 200 && providerData?.ready !== false;
  if (!providerReady) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          degraded: true,
          reason: providerData?.reason || 'try-on provider unavailable',
          provider: providerData?.provider || null,
        },
        null,
        2,
      ),
    );
    return;
  }

  const products = await api('/products?limit=50');
  assert(products.status === 200, `products fetch failed: ${products.status}`);
  const garment = products.data?.data?.items?.find?.((item) => item?.tryOn?.supported) || null;
  assert(garment?.id, 'no supported product found for try-on smoke');

  const uploaded = await upload('/tryon/uploads');
  assert(uploaded.status === 201, `guest upload failed: ${uploaded.status}`);
  const guestToken = uploaded.data?.data?.guestToken;
  const assetId = uploaded.data?.data?.assetId;
  assert(typeof guestToken === 'string' && guestToken.length > 10, 'missing guest token');
  assert(typeof assetId === 'string' && assetId.length > 10, 'missing asset id');

  const create = await api('/tryon/jobs', {
    method: 'POST',
    headers: {
      'x-tryon-guest-token': guestToken,
    },
    body: {
      userImageAssetId: assetId,
      garmentId: garment.id,
      sizeHint: garment.tryOn?.recommendedSizeHint || 'L',
      poseMode: garment.tryOn?.recommendedPoseMode || 'front',
    },
  });
  assert(create.status === 201, `guest create try-on failed: ${create.status}`);

  const jobId = create.data?.data?.jobId;
  assert(jobId, 'missing job id');

  const started = Date.now();
  let finalJob = null;
  const maxPollCount = Math.max(8, Math.ceil(maxDoneMs / pollMs));
  for (let i = 0; i < maxPollCount; i += 1) {
    const nextRead = await api(`/tryon/jobs/${jobId}`, {
      headers: {
        'x-tryon-guest-token': guestToken,
      },
    });
    if (nextRead.status === 429) {
      const retryAfterSec = Number(nextRead.headers['retry-after'] || 0);
      await new Promise((resolve) => setTimeout(resolve, Math.max(pollMs, retryAfterSec * 1000 || 5000)));
      continue;
    }
    assert(nextRead.status === 200, `guest polling failed: ${nextRead.status}`);
    finalJob = nextRead.data?.data;
    if (finalJob?.status === 'done' || finalJob?.status === 'failed') break;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }

  assert(finalJob?.status === 'done', `try-on job not done, got: ${finalJob?.status || 'unknown'}`);
  const isBrowserDemo = finalJob?.provider === 'browser_demo' || finalJob?.providerMeta?.browserDemo === true;
  if (isBrowserDemo) {
    assert(
      typeof finalJob?.previewUrl === 'string' && /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(finalJob.previewUrl),
      'preview format is not a raster image data URL',
    );
  } else {
    assert(
      typeof finalJob?.previewUrl === 'string' && finalJob.previewUrl.startsWith('data:image/svg+xml'),
      'preview format is not svg placeholder',
    );
  }

  const list = await api('/tryon/me/tryon-jobs', {
    headers: {
      'x-tryon-guest-token': guestToken,
    },
  });
  assert(list.status === 200, `guest list try-on failed: ${list.status}`);
  assert(Array.isArray(list.data?.data), 'guest list response is not array');

  console.log(
    JSON.stringify(
      {
        ok: true,
        provider: finalJob?.provider || null,
        createStatus: create.status,
        finalStatus: finalJob.status,
        lifecycleMs: Date.now() - started,
        jobId,
      },
      null,
      2,
    ),
  );
})().catch((error) => {
  console.error('TRYON_GUEST_SMOKE_FAIL', error.message);
  process.exit(1);
});
NODE

echo "PASS: modernfashion try-on guest smoke passed"
