#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODERNFASHION_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

BASE_URL="${1:-https://modernfashion.dungho.io.vn/api}"
MAX_CREATE_MS="${MAX_CREATE_MS:-5000}"
MAX_DONE_MS="${MAX_DONE_MS:-210000}"
POLL_MS="${POLL_MS:-1500}"
RATE_LIMIT_BURST="${RATE_LIMIT_BURST:-26}"
SELFTEST_IMAGE_PATH="${SELFTEST_IMAGE_PATH:-$MODERNFASHION_DIR/web/public/demo/tryon/models/mens-studio-front.jpg}"

node - "$BASE_URL" "$MAX_CREATE_MS" "$MAX_DONE_MS" "$POLL_MS" "$RATE_LIMIT_BURST" "$SELFTEST_IMAGE_PATH" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');

const base = process.argv[2];
const maxCreateMs = Number(process.argv[3] || 5000);
const maxDoneMs = Number(process.argv[4] || 210000);
const pollMs = Number(process.argv[5] || 1500);
const rateLimitBurst = Number(process.argv[6] || 26);
const imagePath = process.argv[7];
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==";

function resolveFixture() {
  if (imagePath && fs.existsSync(imagePath)) {
    const ext = path.extname(imagePath).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    return {
      bytes: fs.readFileSync(imagePath),
      mime,
      filename: path.basename(imagePath),
      source: imagePath,
    };
  }
  return {
    bytes: Buffer.from(PNG_BASE64, 'base64'),
    mime: 'image/png',
    filename: 'selftest.png',
    source: 'embedded_1x1_png',
  };
}

const fixture = resolveFixture();

async function request(pathname, { method = 'GET', body, headers = {} } = {}) {
  const started = Date.now();
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const elapsedMs = Date.now() - started;
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return {
    status: res.status,
    data,
    elapsedMs,
    headers: Object.fromEntries(res.headers.entries()),
  };
}

async function uploadTryOnImage(pathname, { headers = {} } = {}) {
  const form = new FormData();
  form.append('file', new Blob([fixture.bytes], { type: fixture.mime }), fixture.filename);
  const started = Date.now();
  const res = await fetch(`${base}${pathname}`, {
    method: 'POST',
    headers,
    body: form,
  });
  const elapsedMs = Date.now() - started;
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return {
    status: res.status,
    data,
    elapsedMs,
    headers: Object.fromEntries(res.headers.entries()),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function check(checks, name, pass, detail) {
  checks.push({ name, pass, detail });
}

function summaryAndExit(result) {
  const failed = result.checks.filter((c) => !c.pass);
  result.ok = failed.length === 0;
  result.stats.failed = failed.length;
  result.stats.passed = result.checks.length - failed.length;
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

(async () => {
  const result = {
    ok: false,
    base,
    standards: [
      'correctness',
      'security',
      'isolation',
      'reliability',
      'performance',
      'rate_limit',
      'observability',
    ],
    checks: [],
    metrics: {
      fixtureSource: fixture.source,
    },
    stats: { passed: 0, failed: 0 },
  };

  const products = await request('/products?limit=50');
  check(result.checks, 'catalog_products_200', products.status === 200, `status=${products.status}`);
  const garment = products.data?.data?.items?.find?.((item) => item?.tryOn?.supported) || products.data?.data?.items?.[0] || null;
  const garmentId = garment?.id;
  check(result.checks, 'catalog_has_supported_product', Boolean(garmentId), garmentId ? `garmentId=${garmentId}` : 'no garment');
  check(
    result.checks,
    'catalog_product_support_flag',
    Boolean(garment?.tryOn?.supported),
    garment?.tryOn?.supported ? garment.slug : garment?.tryOn?.reason || 'unsupported',
  );
  if (!garmentId) {
    summaryAndExit(result);
    return;
  }

  const providerStatus = await request('/tryon/provider-status');
  const providerData = providerStatus.data?.data || null;
  const providerName = String(providerData?.provider || 'unknown');
  const providerReady = providerStatus.status === 200 && providerData?.ready !== false;
  result.metrics.providerStatus = providerData;
  check(result.checks, 'provider_status_200', providerStatus.status === 200, `status=${providerStatus.status}`);
  check(
    result.checks,
    'provider_ready_or_degraded',
    providerReady || providerData?.ready === false,
    providerReady ? 'ready=true' : `degraded:${providerData?.reason || 'unknown_reason'}`,
  );

  const invalidPayload = await request('/tryon/jobs', {
    method: 'POST',
    body: {
      userImageAssetId: 'invalid-asset-id',
      garmentId,
      sizeHint: garment?.tryOn?.recommendedSizeHint || 'L',
      poseMode: garment?.tryOn?.recommendedPoseMode || 'front',
    },
  });
  const expectedInvalidPayloadStatus = providerReady ? 404 : 503;
  check(
    result.checks,
    'invalid_payload_expected_status',
    invalidPayload.status === expectedInvalidPayloadStatus,
    `status=${invalidPayload.status}, expected=${expectedInvalidPayloadStatus}`,
  );

  const uploadA = await uploadTryOnImage('/tryon/uploads');
  const guestTokenA = uploadA.data?.data?.guestToken;
  const assetIdA = uploadA.data?.data?.assetId;
  check(result.checks, 'guest_upload_status_201', uploadA.status === 201, `status=${uploadA.status}`);
  check(
    result.checks,
    'guest_upload_asset_issued',
    typeof assetIdA === 'string' && assetIdA.length > 10,
    assetIdA ? `assetId=${assetIdA}` : 'missing_asset_id',
  );

  const createA = await request('/tryon/jobs', {
    method: 'POST',
    headers: {
      'x-tryon-guest-token': guestTokenA,
    },
    body: {
      userImageAssetId: assetIdA,
      garmentId,
      sizeHint: garment?.tryOn?.recommendedSizeHint || 'L',
      poseMode: garment?.tryOn?.recommendedPoseMode || 'front',
    },
  });
  result.metrics.createMs = createA.elapsedMs;
  const jobIdA = createA.data?.data?.jobId;
  const expectedCreateStatus = providerReady ? 201 : 503;
  check(
    result.checks,
    'guest_create_expected_status',
    createA.status === expectedCreateStatus,
    `status=${createA.status}, expected=${expectedCreateStatus}`,
  );
  check(
    result.checks,
    'guest_token_issued',
    typeof guestTokenA === 'string' && guestTokenA.length > 12,
    guestTokenA ? 'token=present' : 'token=missing',
  );
  check(
    result.checks,
    'job_id_issued_or_degraded',
    providerReady ? typeof jobIdA === 'string' && jobIdA.length > 10 : !jobIdA,
    providerReady ? jobIdA || 'missing' : 'degraded_provider_unavailable',
  );
  check(
    result.checks,
    'create_latency_budget',
    createA.elapsedMs <= maxCreateMs,
    `elapsedMs=${createA.elapsedMs}, budgetMs=${maxCreateMs}`,
  );

  if (providerReady && jobIdA) {
    const unauthorizedRead = await request(`/tryon/jobs/${jobIdA}`);
    check(result.checks, 'unauthorized_read_blocked', unauthorizedRead.status === 401, `status=${unauthorizedRead.status}`);

    const readA = await request(`/tryon/jobs/${jobIdA}`, {
      headers: {
        'x-tryon-guest-token': guestTokenA,
      },
    });
    check(result.checks, 'authorized_read_200', readA.status === 200, `status=${readA.status}`);
    check(
      result.checks,
      'correlation_id_header_present',
      typeof readA.headers['x-correlation-id'] === 'string' && readA.headers['x-correlation-id'].length > 10,
      readA.headers['x-correlation-id'] ? 'present' : 'missing',
    );
  } else {
    check(result.checks, 'unauthorized_read_blocked', true, 'skipped_degraded_provider');
    check(result.checks, 'authorized_read_200', true, 'skipped_degraded_provider');
    check(result.checks, 'correlation_id_header_present', true, 'skipped_degraded_provider');
  }

  const uploadB = await uploadTryOnImage('/tryon/uploads');
  const guestTokenB = uploadB.data?.data?.guestToken;
  const assetIdB = uploadB.data?.data?.assetId;
  check(result.checks, 'guest_upload_b_status_201', uploadB.status === 201, `status=${uploadB.status}`);

  const createB = await request('/tryon/jobs', {
    method: 'POST',
    headers: {
      'x-tryon-guest-token': guestTokenB,
    },
    body: {
      userImageAssetId: assetIdB,
      garmentId,
      sizeHint: garment?.tryOn?.recommendedSizeHint || 'L',
      poseMode: garment?.tryOn?.recommendedPoseMode || 'front',
    },
  });
  check(
    result.checks,
    'guest_create_b_expected_status',
    createB.status === expectedCreateStatus,
    `status=${createB.status}, expected=${expectedCreateStatus}`,
  );
  if (providerReady && jobIdA) {
    const crossRead = await request(`/tryon/jobs/${jobIdA}`, {
      headers: {
        'x-tryon-guest-token': guestTokenB,
      },
    });
    check(result.checks, 'cross_user_isolation_403', crossRead.status === 403, `status=${crossRead.status}`);
  } else {
    check(result.checks, 'cross_user_isolation_403', true, 'skipped_degraded_provider');
  }

  const lifecycleStarted = Date.now();
  const seenStates = new Set();
  let finalJob = null;
  if (providerReady && jobIdA) {
    const maxPollCount = Math.max(8, Math.ceil(maxDoneMs / pollMs));
    for (let i = 0; i < maxPollCount; i += 1) {
      const polled = await request(`/tryon/jobs/${jobIdA}`, {
        headers: {
          'x-tryon-guest-token': guestTokenA,
        },
      });
      if (polled.status === 429) {
        const retryAfterSec = Number(polled.headers['retry-after'] || 0);
        await sleep(Math.max(pollMs, retryAfterSec * 1000 || 5000));
        continue;
      }
      if (polled.status !== 200) {
        finalJob = null;
        break;
      }
      finalJob = polled.data?.data || null;
      if (finalJob?.status) seenStates.add(finalJob.status);
      if (finalJob?.status === 'done' || finalJob?.status === 'failed') break;
      await sleep(pollMs);
    }
  }
  const lifecycleMs = Date.now() - lifecycleStarted;
  result.metrics.lifecycleMs = lifecycleMs;
  result.metrics.seenStates = Array.from(seenStates.values());
  result.metrics.provider = finalJob?.provider || null;
  check(
    result.checks,
    'lifecycle_reaches_done_or_degraded',
    providerReady ? finalJob?.status === 'done' : true,
    providerReady ? `finalStatus=${finalJob?.status || 'unknown'}` : 'skipped_degraded_provider',
  );
  check(
    result.checks,
    'lifecycle_latency_budget',
    lifecycleMs <= maxDoneMs,
    `lifecycleMs=${lifecycleMs}, budgetMs=${maxDoneMs}`,
  );

  const isBrowserDemo = providerName === 'browser_demo' || finalJob?.provider === 'browser_demo' || finalJob?.providerMeta?.browserDemo === true;
  if (isBrowserDemo) {
    check(
      result.checks,
      'preview_format_image_data_url',
      providerReady
        ? typeof finalJob?.previewUrl === 'string' && /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(finalJob.previewUrl)
        : true,
      providerReady ? (finalJob?.previewUrl ? 'image_data_url' : 'missing_preview') : 'skipped_degraded_provider',
    );
    check(
      result.checks,
      'browser_demo_prompt_present',
      providerReady ? typeof finalJob?.providerMeta?.prompt === 'string' && finalJob.providerMeta.prompt.length > 40 : true,
      providerReady ? (finalJob?.providerMeta?.prompt ? 'prompt=present' : 'prompt=missing') : 'skipped_degraded_provider',
    );
  } else {
    check(
      result.checks,
      'preview_format_svg_data_url',
      typeof finalJob?.previewUrl === 'string' && finalJob.previewUrl.startsWith('data:image/svg+xml'),
      finalJob?.previewUrl ? 'svg_data_url' : 'missing_preview',
    );
    check(
      result.checks,
      'preview_content_tag',
      typeof finalJob?.previewUrl === 'string' &&
        decodeURIComponent(finalJob.previewUrl).includes('VIRTUAL TRY-ON') &&
        decodeURIComponent(finalJob.previewUrl).includes('Placeholder v2'),
      'expected fashion placeholder markers present',
    );
  }

  const listA = await request('/tryon/me/tryon-jobs', {
    headers: {
      'x-tryon-guest-token': guestTokenA,
    },
  });
  const ids = Array.isArray(listA.data?.data) ? listA.data.data.map((x) => x.id) : [];
  check(result.checks, 'list_jobs_200', listA.status === 200, `status=${listA.status}`);
  check(
    result.checks,
    'list_contains_created_job_or_degraded',
    providerReady ? ids.includes(jobIdA) : true,
    providerReady ? `contains=${ids.includes(jobIdA)}` : 'skipped_degraded_provider',
  );

  let rateLimitHits = 0;
  for (let i = 0; i < rateLimitBurst; i += 1) {
    const rl = await request('/tryon/me/tryon-jobs', {
      headers: {
        'x-tryon-guest-token': guestTokenA,
      },
    });
    if (rl.status === 429) {
      rateLimitHits += 1;
    }
  }
  result.metrics.rateLimitHits = rateLimitHits;
  check(result.checks, 'rate_limit_enforced', rateLimitHits > 0, `rateLimitHits=${rateLimitHits}`);

  summaryAndExit(result);
})().catch((error) => {
  console.error('TRYON_SELFTEST_FAIL', error?.message || error);
  process.exit(1);
});
NODE

echo "PASS: modernfashion try-on self-test passed"
