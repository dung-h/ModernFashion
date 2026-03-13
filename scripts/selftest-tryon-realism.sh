#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-https://modernfashion.dungho.io.vn/api}"
DATASET_PATH="${2:-ModernFashion/docs/tryon-realism-dataset.sample.json}"
REPORT_PATH="${REPORT_PATH:-ModernFashion/.artifacts/tryon-realism-report.json}"
STRICT_MODE="${STRICT_MODE:-0}"
MAX_POLL_SEC="${MAX_POLL_SEC:-45}"
POLL_MS="${POLL_MS:-1200}"

JUDGE_BASE_URL="${TRYON_JUDGE_BASE_URL:-https://api.openai.com/v1}"
JUDGE_MODEL="${TRYON_JUDGE_MODEL:-gpt-4.1-mini}"
JUDGE_API_KEY="${TRYON_JUDGE_API_KEY:-}"
MIN_OVERALL_SCORE="${MIN_OVERALL_SCORE:-70}"
MIN_IDENTITY_SCORE="${MIN_IDENTITY_SCORE:-65}"
MIN_GARMENT_SCORE="${MIN_GARMENT_SCORE:-70}"
MIN_FIT_SCORE="${MIN_FIT_SCORE:-60}"
MIN_ARTIFACT_SCORE="${MIN_ARTIFACT_SCORE:-65}"

mkdir -p "$(dirname "$REPORT_PATH")"

node - "$BASE_URL" "$DATASET_PATH" "$REPORT_PATH" "$STRICT_MODE" "$MAX_POLL_SEC" "$POLL_MS" "$JUDGE_BASE_URL" "$JUDGE_MODEL" "$JUDGE_API_KEY" "$MIN_OVERALL_SCORE" "$MIN_IDENTITY_SCORE" "$MIN_GARMENT_SCORE" "$MIN_FIT_SCORE" "$MIN_ARTIFACT_SCORE" <<'NODE'
const fs = require("fs");

const [
  base,
  datasetPath,
  reportPath,
  strictModeRaw,
  maxPollSecRaw,
  pollMsRaw,
  judgeBaseUrl,
  judgeModel,
  judgeApiKey,
  minOverallRaw,
  minIdentityRaw,
  minGarmentRaw,
  minFitRaw,
  minArtifactRaw,
] = process.argv.slice(2);

const strictMode = strictModeRaw === "1";
const maxPollMs = Math.max(5000, Number(maxPollSecRaw || 45) * 1000);
const pollMs = Math.max(400, Number(pollMsRaw || 1200));
const thresholds = {
  overall: Number(minOverallRaw || 70),
  identity: Number(minIdentityRaw || 65),
  garment: Number(minGarmentRaw || 70),
  fit: Number(minFitRaw || 60),
  artifact: Number(minArtifactRaw || 65),
};

function nowIso() {
  return new Date().toISOString();
}

function clampScore(input) {
  const value = Number(input);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

async function api(path, { method = "GET", headers = {}, body } = {}) {
  const started = Date.now();
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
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

async function uploadRemoteImageToTryOn(imageUrl, headers = {}) {
  const source = await fetch(imageUrl);
  if (!source.ok) {
    throw new Error(`source image fetch failed: ${source.status}`);
  }
  const contentType = source.headers.get("content-type") || "image/jpeg";
  const arrayBuffer = await source.arrayBuffer();
  const ext = contentType.includes("png") ? "png" : contentType.includes("webp") ? "webp" : "jpg";
  const form = new FormData();
  form.append("file", new Blob([arrayBuffer], { type: contentType }), `realism.${ext}`);
  const res = await fetch(`${base}/tryon/uploads`, {
    method: "POST",
    headers,
    body: form,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

function isPlaceholderPreview(previewUrl) {
  if (typeof previewUrl !== "string") return false;
  return previewUrl.startsWith("data:image/svg+xml");
}

function normalizeJudgeResult(raw, fallbackNote) {
  const identity = clampScore(raw?.identityScore);
  const garment = clampScore(raw?.garmentScore);
  const fit = clampScore(raw?.fitScore);
  const artifact = clampScore(raw?.artifactScore);
  const overall = clampScore(
    raw?.overallScore ??
      Math.round(identity * 0.3 + garment * 0.3 + fit * 0.2 + artifact * 0.2),
  );
  return {
    identityScore: identity,
    garmentScore: garment,
    fitScore: fit,
    artifactScore: artifact,
    overallScore: overall,
    isPhotorealistic: Boolean(raw?.isPhotorealistic),
    notes: typeof raw?.notes === "string" ? raw.notes : fallbackNote,
  };
}

async function judgeRealism({
  caseId,
  userImageUrl,
  garmentImageUrl,
  outputImageUrl,
  groundTruthImageUrl,
  expectations,
}) {
  if (!judgeApiKey) {
    return normalizeJudgeResult(
      {
        identityScore: 0,
        garmentScore: 0,
        fitScore: 0,
        artifactScore: 0,
        overallScore: 0,
        isPhotorealistic: false,
        notes: "Judge API key is missing.",
      },
      "Judge API key is missing.",
    );
  }

  const prompt = [
    "You are a strict QA evaluator for virtual try-on realism.",
    "Score output image against references from 0..100 for each criterion:",
    "1) identityScore: person identity/body consistency with user image",
    "2) garmentScore: selected garment similarity (shape/material/color/details)",
    "3) fitScore: fit & placement realism on body/pose",
    "4) artifactScore: visual cleanliness (hands, edges, distortions, ghosting)",
    "5) overallScore: weighted overall realism",
    "Return JSON only with keys:",
    "{identityScore, garmentScore, fitScore, artifactScore, overallScore, isPhotorealistic, notes}",
    `Case ID: ${caseId}`,
    expectations ? `Expected notes: ${expectations}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const content = [
    { type: "text", text: prompt },
    { type: "image_url", image_url: { url: userImageUrl } },
    { type: "image_url", image_url: { url: garmentImageUrl } },
    { type: "image_url", image_url: { url: outputImageUrl } },
  ];
  if (groundTruthImageUrl) {
    content.push({ type: "image_url", image_url: { url: groundTruthImageUrl } });
  }

  const resp = await fetch(`${judgeBaseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${judgeApiKey}`,
    },
    body: JSON.stringify({
      model: judgeModel,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: "You only return strict JSON. Do not include markdown.",
        },
        {
          role: "user",
          content,
        },
      ],
    }),
  });

  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    return normalizeJudgeResult(
      {
        identityScore: 0,
        garmentScore: 0,
        fitScore: 0,
        artifactScore: 0,
        overallScore: 0,
        isPhotorealistic: false,
        notes: `Judge request failed: ${resp.status} ${txt.slice(0, 220)}`,
      },
      `Judge request failed: ${resp.status}`,
    );
  }

  const body = await resp.json();
  const rawText = body?.choices?.[0]?.message?.content || "{}";
  let parsed = {};
  try {
    parsed = JSON.parse(rawText);
  } catch {
    parsed = {};
  }
  return normalizeJudgeResult(parsed, "Judge returned unparsable JSON.");
}

function checkThresholds(score) {
  return (
    score.overallScore >= thresholds.overall &&
    score.identityScore >= thresholds.identity &&
    score.garmentScore >= thresholds.garment &&
    score.fitScore >= thresholds.fit &&
    score.artifactScore >= thresholds.artifact
  );
}

async function pollJob(jobId, guestToken) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started <= maxPollMs) {
    const res = await api(`/tryon/jobs/${jobId}`, {
      headers: {
        "x-tryon-guest-token": guestToken,
      },
    });
    if (res.status !== 200) {
      return { done: false, error: `poll_status_${res.status}`, elapsedMs: Date.now() - started, payload: res.data };
    }
    const job = res.data?.data;
    last = job;
    if (job?.status === "done" || job?.status === "failed") {
      return { done: true, elapsedMs: Date.now() - started, payload: job };
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return { done: false, error: "poll_timeout", elapsedMs: Date.now() - started, payload: last };
}

async function main() {
  const report = {
    generatedAt: nowIso(),
    baseUrl: base,
    datasetPath,
    strictMode,
    judge: {
      enabled: Boolean(judgeApiKey),
      baseUrl: judgeBaseUrl,
      model: judgeModel,
    },
    thresholds,
    cases: [],
    summary: {
      total: 0,
      passed: 0,
      failed: 0,
      blocked: 0,
      avgOverall: 0,
      avgIdentity: 0,
      avgGarment: 0,
      avgFit: 0,
      avgArtifact: 0,
      placeholderCount: 0,
    },
    ok: false,
  };

  const datasetRaw = fs.readFileSync(datasetPath, "utf8");
  const dataset = JSON.parse(datasetRaw);
  if (!Array.isArray(dataset) || dataset.length === 0) {
    throw new Error("Dataset must be a non-empty array.");
  }

  for (const row of dataset) {
    const caseStart = Date.now();
    const caseId = row.id || `case-${report.cases.length + 1}`;
    const userImage = row.userImage;
    const garmentSlug = row.garmentSlug;
    const sizeHint = row.sizeHint || "M";
    const poseMode = row.poseMode || "front";

    const caseReport = {
      id: caseId,
      garmentSlug,
      status: "failed",
      reason: "",
      metrics: {},
      scores: null,
      job: null,
    };

    if (!userImage || !garmentSlug) {
      caseReport.reason = "missing userImage or garmentSlug";
      report.cases.push(caseReport);
      continue;
    }

    const productRes = await api(`/products/${encodeURIComponent(garmentSlug)}`);
    if (productRes.status !== 200) {
      caseReport.reason = `garment lookup failed: ${productRes.status}`;
      report.cases.push(caseReport);
      continue;
    }
    const product = productRes.data?.data;
    const garmentId = product?.id;
    const garmentImageUrl = product?.tryOn?.demoImageUrl || product?.media?.[0]?.url;
    if (!garmentId || !garmentImageUrl) {
      caseReport.reason = "garment id/image missing";
      report.cases.push(caseReport);
      continue;
    }

    const uploaded = await uploadRemoteImageToTryOn(userImage);
    if (uploaded.status !== 201) {
      caseReport.reason = `upload failed: ${uploaded.status}`;
      report.cases.push(caseReport);
      continue;
    }

    const guestToken = uploaded.data?.data?.guestToken;
    const assetId = uploaded.data?.data?.assetId;
    if (!guestToken || !assetId) {
      caseReport.reason = "upload did not return guestToken/assetId";
      report.cases.push(caseReport);
      continue;
    }

    const createRes = await api("/tryon/jobs", {
      method: "POST",
      headers: {
        "x-tryon-guest-token": guestToken,
      },
      body: {
        userImageAssetId: assetId,
        garmentId,
        sizeHint,
        poseMode,
      },
    });
    caseReport.metrics.createMs = createRes.elapsedMs;
    if (createRes.status !== 201) {
      caseReport.reason = `create failed: ${createRes.status}`;
      report.cases.push(caseReport);
      continue;
    }

    const jobId = createRes.data?.data?.jobId;
    if (!guestToken || !jobId) {
      caseReport.reason = "missing guestToken/jobId from create";
      report.cases.push(caseReport);
      continue;
    }

    const polled = await pollJob(jobId, guestToken);
    caseReport.metrics.lifecycleMs = polled.elapsedMs;
    caseReport.job = { id: jobId, finalStatus: polled.payload?.status || "unknown" };
    if (!polled.done) {
      caseReport.reason = polled.error || "poll failed";
      report.cases.push(caseReport);
      continue;
    }
    if (polled.payload?.status !== "done") {
      caseReport.reason = `job ended with status ${polled.payload?.status}`;
      report.cases.push(caseReport);
      continue;
    }

    const previewUrl = polled.payload?.previewUrl;
    const placeholder = isPlaceholderPreview(previewUrl);
    caseReport.metrics.isPlaceholder = placeholder;

    if (placeholder) {
      caseReport.status = "blocked";
      caseReport.reason = "placeholder_output_detected";
      caseReport.scores = normalizeJudgeResult(
        {
          identityScore: 10,
          garmentScore: 25,
          fitScore: 10,
          artifactScore: 70,
          overallScore: 20,
          isPhotorealistic: false,
          notes: "Output is placeholder SVG, not real try-on inference.",
        },
        "Output is placeholder SVG, not real try-on inference.",
      );
      report.cases.push(caseReport);
      continue;
    }

    const score = await judgeRealism({
      caseId,
      userImageUrl: userImage,
      garmentImageUrl,
      outputImageUrl: previewUrl,
      groundTruthImageUrl: row.groundTruthImage || "",
      expectations: row.expectations || "",
    });
    caseReport.scores = score;
    const pass = checkThresholds(score);
    caseReport.status = pass ? "passed" : "failed";
    caseReport.reason = pass ? "" : "score_below_threshold";
    caseReport.metrics.caseElapsedMs = Date.now() - caseStart;
    report.cases.push(caseReport);
  }

  report.summary.total = report.cases.length;
  report.summary.passed = report.cases.filter((c) => c.status === "passed").length;
  report.summary.failed = report.cases.filter((c) => c.status === "failed").length;
  report.summary.blocked = report.cases.filter((c) => c.status === "blocked").length;
  report.summary.placeholderCount = report.cases.filter((c) => c.metrics?.isPlaceholder).length;

  const scored = report.cases.filter((c) => c.scores).map((c) => c.scores);
  if (scored.length > 0) {
    const avg = (pick) => Math.round(scored.reduce((sum, item) => sum + Number(item[pick] || 0), 0) / scored.length);
    report.summary.avgOverall = avg("overallScore");
    report.summary.avgIdentity = avg("identityScore");
    report.summary.avgGarment = avg("garmentScore");
    report.summary.avgFit = avg("fitScore");
    report.summary.avgArtifact = avg("artifactScore");
  }

  const hasHardFail = report.summary.failed > 0;
  const hasBlocked = report.summary.blocked > 0;
  report.ok = !hasHardFail && (!strictMode || !hasBlocked);

  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));

  if (!report.ok) {
    process.exit(1);
  }
}

main().catch((error) => {
  const body = {
    ok: false,
    error: error?.message || String(error),
    generatedAt: nowIso(),
  };
  try {
    fs.writeFileSync(reportPath, JSON.stringify(body, null, 2));
  } catch {}
  console.error(JSON.stringify(body, null, 2));
  process.exit(1);
});
NODE

echo "PASS: modernfashion try-on realism self-test passed"
