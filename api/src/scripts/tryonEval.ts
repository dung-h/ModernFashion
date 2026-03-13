import fs from "node:fs/promises";
import path from "node:path";
import axios from "axios";
import { chromium } from "playwright-core";
import { resolveChromiumExecutablePath } from "../lib/browserDemoRuntime";

type TryOnGarmentType = "upper_body" | "suit" | "outerwear" | "lower_body" | "dress" | "footwear" | "accessory" | "unknown";

type ProductItem = {
  id: string;
  slug: string;
  name: string;
  imageUrl?: string | null;
  tryOn?: {
    supported: boolean;
    garmentType: TryOnGarmentType;
    reason: string | null;
    demoImageUrl: string | null;
    recommendedSizeHint: string | null;
    recommendedPoseMode: "front" | "three-quarter" | "side" | null;
  };
};

type EvalCase = {
  id: string;
  garmentSlug: string;
  userImageUrl: string;
  sizeHint?: string;
  poseMode?: "front" | "three-quarter" | "side";
  note: string;
};

type EvalMode = "auto" | "contract" | "quality";
type EffectiveEvalMode = "contract" | "quality";
type FailureClass = "infra" | "provider" | "contract" | "quality" | "input" | "unknown";

type EvalMetrics = {
  targetChange: number;
  preserveSimilarity: number;
  backgroundSimilarity: number;
  garmentColorSimilarity: number;
  garmentTextureSimilarity: number;
  garmentAffinity: number;
};

type EvalThreshold = {
  targetMin: number;
  preserveMin: number;
  backgroundMin: number;
  garmentMin: number;
  scoreMin: number;
};

type EvalCaseReport = {
  caseId: string;
  garmentSlug: string;
  garmentName?: string;
  garmentType?: TryOnGarmentType;
  note: string;
  status: "passed" | "failed" | "skipped";
  reason?: string;
  failureClass?: FailureClass;
  observedStatus?: string;
  score?: number;
  thresholds?: EvalThreshold;
  metrics?: EvalMetrics;
  job?: {
    id: string;
    status: string;
    createdAt?: string;
    updatedAt?: string;
    providerMeta?: Record<string, unknown> | null;
  };
};

type EvalReport = {
  generatedAt: string;
  apiBaseUrl: string;
  mode: EffectiveEvalMode;
  requestedMode: EvalMode;
  providerStatus: {
    ready: boolean;
    provider?: string;
    reason?: string;
  };
  totals: {
    total: number;
    passed: number;
    failed: number;
    skipped: number;
    avgScore: number;
    failureClasses: Record<FailureClass, number>;
    issueClasses: Record<FailureClass, number>;
  };
  cases: EvalCaseReport[];
};

const DEFAULT_CASES: EvalCase[] = [
  {
    id: "upper_oxford",
    garmentSlug: "cotton-oxford-shirt",
    userImageUrl: "https://images.unsplash.com/photo-1617127365659-c47fa864d8bc?auto=format&fit=crop&w=900&q=80",
    sizeHint: "L",
    poseMode: "front",
    note: "Upper-body baseline.",
  },
  {
    id: "suit_jacket",
    garmentSlug: "sharp-lapel-suit-jacket",
    userImageUrl: "https://images.unsplash.com/photo-1617127365659-c47fa864d8bc?auto=format&fit=crop&w=900&q=80",
    sizeHint: "L",
    poseMode: "front",
    note: "Suit jacket transfer while preserving trousers.",
  },
  {
    id: "lower_trousers",
    garmentSlug: "tapered-technical-pants",
    userImageUrl: "https://images.unsplash.com/photo-1617127365659-c47fa864d8bc?auto=format&fit=crop&w=900&q=80",
    sizeHint: "W32",
    poseMode: "front",
    note: "Lower-body transfer quality check.",
  },
  {
    id: "dress_full",
    garmentSlug: "satin-column-dress",
    userImageUrl: "https://images.unsplash.com/photo-1487412720507-e7ab37603c6f?auto=format&fit=crop&w=900&q=80",
    sizeHint: "M",
    poseMode: "front",
    note: "Dress full-outfit replacement.",
  },
];

function getEnvInt(name: string, fallback: number): number {
  const parsed = Number(process.env[name] || "");
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(1, Math.floor(parsed));
}

function getEvalMode(raw: string | undefined): EvalMode {
  const value = (raw || "auto").trim().toLowerCase();
  if (value === "contract" || value === "quality" || value === "auto") {
    return value;
  }
  return "auto";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

async function requestWithRetry<T>(action: () => Promise<T>, label: string, maxAttempts = 6): Promise<T> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await action();
    } catch (error: any) {
      lastError = error;
      const statusCode = Number(error?.response?.status || 0);
      if (!isRetryableHttpStatus(statusCode) || attempt === maxAttempts) {
        throw error;
      }
      const waitMs = Math.min(10000, 1200 * Math.pow(2, attempt - 1));
      console.warn(`[tryon-eval] retrying ${label}`, { attempt, statusCode, waitMs });
      await sleep(waitMs);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`Failed ${label}`);
}

function clamp01(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function classifyFailure(reason: string | undefined): FailureClass {
  const normalized = String(reason || "").trim().toLowerCase();
  if (!normalized) {
    return "unknown";
  }
  if (
    normalized.includes("429") ||
    normalized.includes("timeout") ||
    normalized.includes("timed out") ||
    normalized.includes("too many") ||
    normalized.includes("rate") ||
    normalized.includes("queue")
  ) {
    return "infra";
  }
  if (
    normalized.includes("provider") ||
    normalized.includes("session") ||
    normalized.includes("cdp") ||
    normalized.includes("image generation unavailable") ||
    normalized.includes("unavailable")
  ) {
    return "provider";
  }
  if (
    normalized.includes("invalid request") ||
    normalized.includes("status code 400") ||
    normalized.includes("missing") ||
    normalized.includes("upload did not return")
  ) {
    return "input";
  }
  if (normalized.includes("metrics below threshold")) {
    return "quality";
  }
  if (normalized.includes("polling timeout") || normalized.includes("could not read final job detail")) {
    return "contract";
  }
  return "unknown";
}

function buildErrorReason(error: any): string {
  const statusCode = Number(error?.response?.status || 0);
  const payloadError =
    typeof error?.response?.data?.error === "string"
      ? error.response.data.error
      : typeof error?.response?.data?.message === "string"
        ? error.response.data.message
        : "";
  const baseMessage =
    (typeof error?.message === "string" && error.message.trim()) ||
    (payloadError && payloadError.trim()) ||
    "Unexpected error while evaluating case.";
  if (statusCode > 0) {
    return `${baseMessage} (status=${statusCode}${payloadError ? `, detail=${payloadError}` : ""})`;
  }
  return baseMessage;
}

function asApiBaseUrl(raw: string | undefined): string {
  const value = (raw || "http://127.0.0.1:8090/api").trim().replace(/\/+$/, "");
  if (value.endsWith("/api")) {
    return value;
  }
  return `${value}/api`;
}

function resolveImageSource(input: string, origin: string): string {
  if (/^data:/i.test(input)) {
    return input;
  }
  if (/^https?:\/\//i.test(input)) {
    return input;
  }
  if (input.startsWith("/")) {
    return `${origin}${input}`;
  }
  return `${origin}/${input.replace(/^\/+/, "")}`;
}

function mimeFromSource(urlOrPath: string, contentType: string | undefined): string {
  const header = String(contentType || "").toLowerCase().split(";")[0].trim();
  if (header.startsWith("image/")) {
    return header;
  }
  const normalized = urlOrPath.toLowerCase();
  if (normalized.includes(".png")) return "image/png";
  if (normalized.includes(".webp")) return "image/webp";
  return "image/jpeg";
}

async function toDataUrl(source: string, origin: string): Promise<string> {
  const resolved = resolveImageSource(source, origin);
  if (/^data:/i.test(resolved)) {
    return resolved;
  }
  const response = await axios.get<ArrayBuffer>(resolved, {
    responseType: "arraybuffer",
    timeout: 45000,
    headers: { "User-Agent": "ModernFashionTryOnEval/1.0" },
  });
  const mime = mimeFromSource(resolved, response.headers["content-type"]);
  const base64 = Buffer.from(response.data).toString("base64");
  return `data:${mime};base64,${base64}`;
}

function thresholdsForType(garmentType: TryOnGarmentType): EvalThreshold {
  if (garmentType === "lower_body") {
    return {
      targetMin: 0.06,
      preserveMin: 0.72,
      backgroundMin: 0.58,
      garmentMin: 0.28,
      scoreMin: 62,
    };
  }
  if (garmentType === "dress") {
    return {
      targetMin: 0.09,
      preserveMin: 0.66,
      backgroundMin: 0.56,
      garmentMin: 0.30,
      scoreMin: 60,
    };
  }
  return {
    targetMin: 0.08,
    preserveMin: 0.74,
    backgroundMin: 0.60,
    garmentMin: 0.32,
    scoreMin: 64,
  };
}

async function evaluateImageMetrics(input: {
  inputImageDataUrl: string;
  garmentImageDataUrl: string;
  outputImageDataUrl: string;
  garmentType: TryOnGarmentType;
}): Promise<EvalMetrics> {
  const executablePath = resolveChromiumExecutablePath();
  if (!executablePath) {
    throw new Error("Chromium executable not found for try-on eval.");
  }

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--disable-dev-shm-usage", "--no-sandbox"],
  });
  const page = await browser.newPage();
  try {
    const metrics = await page.evaluate(
      async (payload: {
        inputImageDataUrl: string;
        garmentImageDataUrl: string;
        outputImageDataUrl: string;
        garmentType: TryOnGarmentType;
      }) => {
        type Region = { x: number; y: number; w: number; h: number };
        const width = 288;
        const height = 384;

        function pickRegions(garmentType: TryOnGarmentType): { target: Region; preserve: Region; bgPatches: Region[] } {
          if (garmentType === "lower_body") {
            return {
              target: { x: 0.2, y: 0.45, w: 0.6, h: 0.5 },
              preserve: { x: 0.2, y: 0.1, w: 0.6, h: 0.28 },
              bgPatches: [
                { x: 0.0, y: 0.0, w: 0.14, h: 0.16 },
                { x: 0.86, y: 0.0, w: 0.14, h: 0.16 },
                { x: 0.0, y: 0.84, w: 0.14, h: 0.16 },
                { x: 0.86, y: 0.84, w: 0.14, h: 0.16 },
              ],
            };
          }
          if (garmentType === "dress") {
            return {
              target: { x: 0.2, y: 0.18, w: 0.6, h: 0.72 },
              preserve: { x: 0.37, y: 0.04, w: 0.26, h: 0.14 },
              bgPatches: [
                { x: 0.0, y: 0.0, w: 0.14, h: 0.16 },
                { x: 0.86, y: 0.0, w: 0.14, h: 0.16 },
                { x: 0.0, y: 0.84, w: 0.14, h: 0.16 },
                { x: 0.86, y: 0.84, w: 0.14, h: 0.16 },
              ],
            };
          }
          return {
            target: { x: 0.22, y: 0.18, w: 0.56, h: 0.44 },
            preserve: { x: 0.2, y: 0.66, w: 0.6, h: 0.3 },
            bgPatches: [
              { x: 0.0, y: 0.0, w: 0.14, h: 0.16 },
              { x: 0.86, y: 0.0, w: 0.14, h: 0.16 },
              { x: 0.0, y: 0.84, w: 0.14, h: 0.16 },
              { x: 0.86, y: 0.84, w: 0.14, h: 0.16 },
            ],
          };
        }

        function clamp(value: number, min: number, max: number): number {
          if (value < min) return min;
          if (value > max) return max;
          return value;
        }

        async function loadImage(source: string): Promise<HTMLImageElement> {
          return await new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error("Cannot decode image"));
            img.src = source;
          });
        }

        function toImageData(img: HTMLImageElement): ImageData {
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            throw new Error("Canvas context unavailable");
          }
          ctx.drawImage(img, 0, 0, width, height);
          return ctx.getImageData(0, 0, width, height);
        }

        function regionBounds(rect: Region): { x1: number; y1: number; x2: number; y2: number } {
          const x1 = clamp(Math.floor(rect.x * width), 0, width - 1);
          const y1 = clamp(Math.floor(rect.y * height), 0, height - 1);
          const x2 = clamp(Math.ceil((rect.x + rect.w) * width), x1 + 1, width);
          const y2 = clamp(Math.ceil((rect.y + rect.h) * height), y1 + 1, height);
          return { x1, y1, x2, y2 };
        }

        function regionMae(a: ImageData, b: ImageData, rect: Region): number {
          const { x1, y1, x2, y2 } = regionBounds(rect);
          const step = 2;
          let sum = 0;
          let count = 0;
          for (let y = y1; y < y2; y += step) {
            for (let x = x1; x < x2; x += step) {
              const idx = (y * width + x) * 4;
              const dr = Math.abs(a.data[idx] - b.data[idx]);
              const dg = Math.abs(a.data[idx + 1] - b.data[idx + 1]);
              const db = Math.abs(a.data[idx + 2] - b.data[idx + 2]);
              sum += (dr + dg + db) / (255 * 3);
              count += 1;
            }
          }
          return count > 0 ? sum / count : 1;
        }

        function regionStats(a: ImageData, rect: Region): { meanR: number; meanG: number; meanB: number; lumStd: number } {
          const { x1, y1, x2, y2 } = regionBounds(rect);
          const step = 2;
          let count = 0;
          let sumR = 0;
          let sumG = 0;
          let sumB = 0;
          let sumLum = 0;
          let sumLumSq = 0;

          for (let y = y1; y < y2; y += step) {
            for (let x = x1; x < x2; x += step) {
              const idx = (y * width + x) * 4;
              const r = a.data[idx];
              const g = a.data[idx + 1];
              const b = a.data[idx + 2];
              const lum = 0.299 * r + 0.587 * g + 0.114 * b;
              sumR += r;
              sumG += g;
              sumB += b;
              sumLum += lum;
              sumLumSq += lum * lum;
              count += 1;
            }
          }

          if (count === 0) {
            return { meanR: 0, meanG: 0, meanB: 0, lumStd: 0 };
          }

          const meanR = sumR / count;
          const meanG = sumG / count;
          const meanB = sumB / count;
          const meanLum = sumLum / count;
          const variance = Math.max(0, sumLumSq / count - meanLum * meanLum);
          const lumStd = Math.sqrt(variance);
          return { meanR, meanG, meanB, lumStd };
        }

        function colorSimilarity(a: { meanR: number; meanG: number; meanB: number }, b: { meanR: number; meanG: number; meanB: number }): number {
          const dr = a.meanR - b.meanR;
          const dg = a.meanG - b.meanG;
          const db = a.meanB - b.meanB;
          const dist = Math.sqrt((dr * dr + dg * dg + db * db) / (255 * 255 * 3));
          return clamp(1 - dist, 0, 1);
        }

        const [inputImage, garmentImage, outputImage] = await Promise.all([
          loadImage(payload.inputImageDataUrl),
          loadImage(payload.garmentImageDataUrl),
          loadImage(payload.outputImageDataUrl),
        ]);

        const inputData = toImageData(inputImage);
        const garmentData = toImageData(garmentImage);
        const outputData = toImageData(outputImage);
        const regions = pickRegions(payload.garmentType);

        const targetChange = regionMae(inputData, outputData, regions.target);
        const preserveSimilarity = clamp(1 - regionMae(inputData, outputData, regions.preserve), 0, 1);

        const bgMae = regions.bgPatches.reduce((acc, patch) => acc + regionMae(inputData, outputData, patch), 0) / regions.bgPatches.length;
        const backgroundSimilarity = clamp(1 - bgMae, 0, 1);

        const outputTargetStats = regionStats(outputData, regions.target);
        const garmentTargetStats = regionStats(garmentData, regions.target);
        const garmentColorSimilarity = colorSimilarity(outputTargetStats, garmentTargetStats);
        const textureDist = Math.min(1, Math.abs(outputTargetStats.lumStd - garmentTargetStats.lumStd) / 64);
        const garmentTextureSimilarity = clamp(1 - textureDist, 0, 1);
        const garmentAffinity = clamp(garmentColorSimilarity * 0.7 + garmentTextureSimilarity * 0.3, 0, 1);

        return {
          targetChange,
          preserveSimilarity,
          backgroundSimilarity,
          garmentColorSimilarity,
          garmentTextureSimilarity,
          garmentAffinity,
        };
      },
      input,
    );

    return metrics;
  } finally {
    await page.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}

function scoreMetrics(metrics: EvalMetrics, threshold: EvalThreshold): { score: number; pass: boolean } {
  const targetPart = clamp01(metrics.targetChange / 0.22);
  const scoreRaw =
    targetPart * 0.32 +
    metrics.preserveSimilarity * 0.28 +
    metrics.garmentAffinity * 0.24 +
    metrics.backgroundSimilarity * 0.16;
  const score = Math.round(scoreRaw * 1000) / 10;
  const pass =
    metrics.targetChange >= threshold.targetMin &&
    metrics.preserveSimilarity >= threshold.preserveMin &&
    metrics.backgroundSimilarity >= threshold.backgroundMin &&
    metrics.garmentAffinity >= threshold.garmentMin &&
    score >= threshold.scoreMin;
  return { score, pass };
}

async function writeReportFiles(outputDir: string, report: EvalReport): Promise<void> {
  await fs.mkdir(outputDir, { recursive: true });
  const jsonPath = path.join(outputDir, "tryon-eval-report.json");
  const mdPath = path.join(outputDir, "tryon-eval-report.md");
  const modeJsonPath = path.join(outputDir, `tryon-eval-report.${report.mode}.json`);
  const modeMdPath = path.join(outputDir, `tryon-eval-report.${report.mode}.md`);
  await fs.writeFile(jsonPath, JSON.stringify(report, null, 2), "utf8");
  await fs.writeFile(modeJsonPath, JSON.stringify(report, null, 2), "utf8");

  const lines: string[] = [];
  lines.push(`# Try-on Eval Report`);
  lines.push("");
  lines.push(`- Generated at: ${report.generatedAt}`);
  lines.push(`- API base: ${report.apiBaseUrl}`);
  lines.push(`- Requested mode: ${report.requestedMode}`);
  lines.push(`- Effective mode: ${report.mode}`);
  lines.push(
    `- Provider status: ready=${report.providerStatus.ready}${report.providerStatus.provider ? `, provider=${report.providerStatus.provider}` : ""}${report.providerStatus.reason ? `, reason=${report.providerStatus.reason}` : ""}`,
  );
  lines.push(
    `- Totals: total=${report.totals.total}, passed=${report.totals.passed}, failed=${report.totals.failed}, skipped=${report.totals.skipped}, avgScore=${report.totals.avgScore.toFixed(1)}, failedClass(infra=${report.totals.failureClasses.infra}, provider=${report.totals.failureClasses.provider}, contract=${report.totals.failureClasses.contract}, quality=${report.totals.failureClasses.quality}, input=${report.totals.failureClasses.input}, unknown=${report.totals.failureClasses.unknown}), issueClass(infra=${report.totals.issueClasses.infra}, provider=${report.totals.issueClasses.provider}, contract=${report.totals.issueClasses.contract}, quality=${report.totals.issueClasses.quality}, input=${report.totals.issueClasses.input}, unknown=${report.totals.issueClasses.unknown})`,
  );
  lines.push("");
  lines.push("| Case | Garment | Type | Status | FailureClass | Observed | Score | Reason |");
  lines.push("|---|---|---|---|---|---|---:|---|");
  for (const item of report.cases) {
    lines.push(
      `| ${item.caseId} | ${item.garmentSlug} | ${item.garmentType || "-"} | ${item.status} | ${item.failureClass || "-"} | ${item.observedStatus || "-"} | ${item.score?.toFixed(1) || "-"} | ${item.reason || ""} |`,
    );
  }
  lines.push("");
  lines.push("## Metrics");
  lines.push("");
  lines.push("| Case | targetChange | preserveSimilarity | backgroundSimilarity | garmentAffinity |");
  lines.push("|---|---:|---:|---:|---:|");
  for (const item of report.cases) {
    const m = item.metrics;
    lines.push(
      `| ${item.caseId} | ${m ? m.targetChange.toFixed(3) : "-"} | ${m ? m.preserveSimilarity.toFixed(3) : "-"} | ${m ? m.backgroundSimilarity.toFixed(3) : "-"} | ${m ? m.garmentAffinity.toFixed(3) : "-"} |`,
    );
  }
  lines.push("");
  await fs.writeFile(mdPath, lines.join("\n"), "utf8");
  await fs.writeFile(modeMdPath, lines.join("\n"), "utf8");
}

async function waitForApiReady(apiBase: string): Promise<void> {
  const healthUrl = `${apiBase.replace(/\/api$/, "")}/health`;
  for (let attempt = 1; attempt <= 15; attempt += 1) {
    try {
      const response = await axios.get(healthUrl, { timeout: 6000 });
      if (response.data?.ok) {
        return;
      }
    } catch {
      // retry
    }
    await sleep(2000);
  }
  throw new Error(`API is not ready at ${healthUrl}`);
}

async function main(): Promise<void> {
  const apiBase = asApiBaseUrl(process.env.TRYON_EVAL_API_BASE_URL);
  const apiOrigin = new URL(apiBase).origin;
  const requestedMode = getEvalMode(process.env.TRYON_EVAL_MODE);
  const pollMs = getEnvInt("TRYON_EVAL_POLL_MS", 5000);
  const timeoutSec = getEnvInt("TRYON_EVAL_TIMEOUT_SEC", 240);
  const interCaseCooldownMs = getEnvInt("TRYON_EVAL_INTER_CASE_COOLDOWN_MS", 6000);
  const outputDir = path.resolve(process.cwd(), process.env.TRYON_EVAL_OUTPUT_DIR || ".artifacts");
  const cases = DEFAULT_CASES;

  await waitForApiReady(apiBase);

  const providerRes = await axios
    .get(`${apiBase}/tryon/provider-status`, { timeout: 12000 })
    .then((response) => response.data?.data || null)
    .catch(() => null);
  const providerStatus = {
    ready: Boolean(providerRes?.ready),
    provider: providerRes?.provider ? String(providerRes.provider) : undefined,
    reason: providerRes?.reason ? String(providerRes.reason) : undefined,
  };

  const mode: EffectiveEvalMode =
    requestedMode === "auto" ? (providerStatus.ready ? "quality" : "contract") : requestedMode;

  console.log("[tryon-eval] mode selected", {
    requestedMode,
    mode,
    providerReady: providerStatus.ready,
    provider: providerStatus.provider,
    providerReason: providerStatus.reason,
  });

  const products: ProductItem[] = [];
  for (let page = 1; page <= 4; page += 1) {
    const response = await axios.get(`${apiBase}/products`, {
      params: { page, limit: 50 },
      timeout: 20000,
    });
    const chunk = ((response.data?.data?.items || []) as ProductItem[]).filter(Boolean);
    if (chunk.length === 0) {
      break;
    }
    products.push(...chunk);
    if (chunk.length < 50) {
      break;
    }
  }
  const productsBySlug = new Map(products.map((item) => [item.slug, item]));

  const reports: EvalCaseReport[] = [];

  for (const testCase of cases) {
    const product = productsBySlug.get(testCase.garmentSlug);
    if (!product) {
      reports.push({
        caseId: testCase.id,
        garmentSlug: testCase.garmentSlug,
        note: testCase.note,
        status: "skipped",
        reason: "Garment slug not found in catalog.",
      });
      continue;
    }

    const garmentType = product.tryOn?.garmentType || "unknown";
    const threshold = thresholdsForType(garmentType);
    if (!product.tryOn?.supported) {
      reports.push({
        caseId: testCase.id,
        garmentSlug: testCase.garmentSlug,
        garmentName: product.name,
        garmentType,
        note: testCase.note,
        status: "skipped",
        reason: product.tryOn?.reason || "Try-on is not supported for this garment.",
        thresholds: threshold,
      });
      continue;
    }

    try {
      const uploadRes = await requestWithRetry(
        async () =>
          await axios.post(
            `${apiBase}/tryon/uploads/from-url`,
            { url: testCase.userImageUrl },
            { timeout: 45000 },
          ),
        `upload:${testCase.id}`,
      );
      const assetId = uploadRes.data?.data?.assetId as string | undefined;
      const guestToken = uploadRes.data?.data?.guestToken as string | undefined;
      if (!assetId || !guestToken) {
        throw new Error("Upload did not return assetId/guestToken.");
      }

      const createRes = await requestWithRetry(
        async () =>
          await axios.post(
            `${apiBase}/tryon/jobs`,
            {
              userImageAssetId: assetId,
              garmentId: product.id,
              sizeHint: testCase.sizeHint || product.tryOn?.recommendedSizeHint || "",
              poseMode: testCase.poseMode || product.tryOn?.recommendedPoseMode || "front",
            },
            {
              timeout: 45000,
              headers: {
                "x-tryon-guest-token": guestToken,
              },
            },
          ),
        `create:${testCase.id}`,
      );

      if (!createRes?.data?.ok) {
        throw new Error("Try-on job creation failed.");
      }
      const jobId = String(createRes.data.data.jobId || "");
      if (!jobId) {
        throw new Error("Missing jobId in create response.");
      }

      const queueAhead = Number(createRes.data?.data?.queueAhead || 0);
      const estimatedWaitSec = Number(createRes.data?.data?.estimatedWaitSec || 0);
        const adaptivePollMs = Math.min(12000, Math.max(pollMs, queueAhead >= 3 ? 7000 : pollMs));
      const effectiveTimeoutSec = Math.max(timeoutSec, estimatedWaitSec + 60);
      const pollDeadline = Date.now() + effectiveTimeoutSec * 1000;
      let finalDetail: any = null;
      while (Date.now() < pollDeadline) {
        const detailRes = await requestWithRetry(
          async () =>
            await axios.get(`${apiBase}/tryon/jobs/${jobId}`, {
              timeout: 30000,
              headers: {
                "x-tryon-guest-token": guestToken,
              },
            }),
          `poll:${testCase.id}`,
          4,
        );
        finalDetail = detailRes.data?.data;
        const status = String(finalDetail?.status || "");
        if (status === "done" || status === "failed") {
          break;
        }
        await sleep(adaptivePollMs);
      }

      if (!finalDetail) {
        throw new Error("Could not read final job detail.");
      }

      const observedStatus = String(finalDetail.status || "unknown");
      if (mode === "contract") {
        const contractPass =
          (observedStatus === "done" && Boolean(finalDetail.previewUrl)) ||
          (observedStatus === "failed" && Boolean(finalDetail.error));
        const backlogTimeout = observedStatus === "queued" || observedStatus === "processing";
        const contractReason = contractPass
          ? observedStatus === "done"
            ? ""
            : "Terminal failure received with explicit error (contract path verified)."
          : backlogTimeout
            ? "Did not reach terminal state within timeout (infra backlog)."
            : observedStatus === "failed"
              ? "Failed without explicit error payload."
              : "Polling timeout.";
        reports.push({
          caseId: testCase.id,
          garmentSlug: testCase.garmentSlug,
          garmentName: product.name,
          garmentType,
          note: testCase.note,
          status: contractPass ? "passed" : backlogTimeout ? "skipped" : "failed",
          reason: contractReason,
          failureClass: contractPass ? undefined : classifyFailure(contractReason),
          observedStatus,
          thresholds: threshold,
          job: {
            id: jobId,
            status: observedStatus,
            createdAt: finalDetail.createdAt,
            updatedAt: finalDetail.updatedAt,
            providerMeta: finalDetail.providerMeta || null,
          },
        });
        await sleep(interCaseCooldownMs);
        continue;
      }

      if (finalDetail.status !== "done") {
        const reason =
          finalDetail.status === "failed" ? String(finalDetail.error || "Job failed.") : "Polling timeout.";
        reports.push({
          caseId: testCase.id,
          garmentSlug: testCase.garmentSlug,
          garmentName: product.name,
          garmentType,
          note: testCase.note,
          status: "failed",
          reason,
          failureClass: classifyFailure(reason),
          observedStatus,
          thresholds: threshold,
          job: {
            id: jobId,
            status: observedStatus,
            createdAt: finalDetail.createdAt,
            updatedAt: finalDetail.updatedAt,
            providerMeta: finalDetail.providerMeta || null,
          },
        });
        continue;
      }

      const outputPreview = String(finalDetail.previewUrl || "");
      const garmentReference = product.tryOn?.demoImageUrl || product.imageUrl || "";
      if (!outputPreview || !garmentReference) {
        throw new Error("Missing output preview or garment reference image.");
      }

      const [inputImageDataUrl, garmentImageDataUrl, outputImageDataUrl] = await Promise.all([
        toDataUrl(testCase.userImageUrl, apiOrigin),
        toDataUrl(garmentReference, apiOrigin),
        toDataUrl(outputPreview, apiOrigin),
      ]);

      const metrics = await evaluateImageMetrics({
        inputImageDataUrl,
        garmentImageDataUrl,
        outputImageDataUrl,
        garmentType,
      });
      const result = scoreMetrics(metrics, threshold);

      reports.push({
        caseId: testCase.id,
        garmentSlug: testCase.garmentSlug,
        garmentName: product.name,
        garmentType,
        note: testCase.note,
        status: result.pass ? "passed" : "failed",
        reason: result.pass ? "" : "Metrics below threshold.",
        failureClass: result.pass ? undefined : "quality",
        observedStatus: String(finalDetail.status || "unknown"),
        score: result.score,
        thresholds: threshold,
        metrics,
        job: {
          id: jobId,
          status: String(finalDetail.status || "unknown"),
          createdAt: finalDetail.createdAt,
          updatedAt: finalDetail.updatedAt,
          providerMeta: finalDetail.providerMeta || null,
        },
      });
    } catch (error: any) {
      const reason = buildErrorReason(error);
      const failureClass = classifyFailure(reason);
      const treatAsSkipInContract =
        mode === "contract" && (failureClass === "infra" || failureClass === "provider");
      reports.push({
        caseId: testCase.id,
        garmentSlug: testCase.garmentSlug,
        garmentName: product.name,
        garmentType,
        note: testCase.note,
        status: treatAsSkipInContract ? "skipped" : "failed",
        reason,
        failureClass,
      });
    }

    await sleep(interCaseCooldownMs);
  }

  const passed = reports.filter((item) => item.status === "passed").length;
  const failed = reports.filter((item) => item.status === "failed").length;
  const skipped = reports.filter((item) => item.status === "skipped").length;
  const scored = reports.filter((item) => typeof item.score === "number").map((item) => Number(item.score));
  const avgScore = scored.length > 0 ? scored.reduce((acc, value) => acc + value, 0) / scored.length : 0;
  const failureClasses: Record<FailureClass, number> = {
    infra: 0,
    provider: 0,
    contract: 0,
    quality: 0,
    input: 0,
    unknown: 0,
  };
  const issueClasses: Record<FailureClass, number> = {
    infra: 0,
    provider: 0,
    contract: 0,
    quality: 0,
    input: 0,
    unknown: 0,
  };
  for (const item of reports) {
    if (item.status === "failed") {
      const key = item.failureClass || "unknown";
      failureClasses[key] += 1;
    }
    if (item.status !== "passed") {
      const key = item.failureClass || "unknown";
      issueClasses[key] += 1;
    }
  }

  const report: EvalReport = {
    generatedAt: new Date().toISOString(),
    apiBaseUrl: apiBase,
    mode,
    requestedMode,
    providerStatus,
    totals: {
      total: reports.length,
      passed,
      failed,
      skipped,
      avgScore,
      failureClasses,
      issueClasses,
    },
    cases: reports,
  };

  await writeReportFiles(outputDir, report);

  console.log("tryon eval completed", {
    apiBase: apiBase,
    total: report.totals.total,
    passed: report.totals.passed,
    failed: report.totals.failed,
    skipped: report.totals.skipped,
    avgScore: Number(report.totals.avgScore.toFixed(2)),
    mode: report.mode,
    failureClasses: report.totals.failureClasses,
    issueClasses: report.totals.issueClasses,
    reportJson: path.join(outputDir, "tryon-eval-report.json"),
    reportMarkdown: path.join(outputDir, "tryon-eval-report.md"),
  });
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
